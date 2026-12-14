#!/usr/bin/env python3
"""
FastAPI ML Inference & Online Observation Service for Addis Ababa Transit.
Run with: uvicorn backend.ml.eta_predictor:app --host 127.0.0.1 --port 8001
"""

from __future__ import annotations

import csv
import hmac
import json
import math
import os
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

import joblib
import pandas as pd
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

MODELS_DIR = Path("models")
SEGMENTS_PATH = Path("data/processed/corridor_segments.json")
OBS_PATH = Path("data/processed/segment_observations.csv")
EAT_TZ = timezone(timedelta(hours=3))
CROWD_MAP = {"low": 0, "medium": 1, "full": 2}
EWMA_ALPHA = 0.25

_STATE_LOCK = threading.RLock()

app = FastAPI(title="AddisTransit Self-Learning ML ETA Engine", version="1.0.0")


class State:
    artifact: dict | None = None
    profiles: dict[str, dict] = {}
    segments: dict[str, dict] = {}
    metrics: dict = {}


state = State()


def verify_internal_token(
    x_internal_ml_token: str | None = Header(default=None, alias="X-Internal-ML-Token"),
) -> None:
    expected = os.environ.get("ML_SIDECAR_TOKEN", "").strip()
    if not expected:
        return
    if not x_internal_ml_token or not hmac.compare_digest(x_internal_ml_token.strip(), expected):
        raise HTTPException(status_code=403, detail="Invalid or missing X-Internal-ML-Token")


def load_artifacts() -> None:
    with _STATE_LOCK:
        if SEGMENTS_PATH.exists():
            segs = json.loads(SEGMENTS_PATH.read_text(encoding="utf-8"))
            state.segments = {s["segment_id"]: s for s in segs}
        prof_path = MODELS_DIR / "segment_time_profiles.json"
        if prof_path.exists():
            state.profiles = json.loads(prof_path.read_text(encoding="utf-8"))
        model_path = MODELS_DIR / "eta_latest.joblib"
        if model_path.exists():
            state.artifact = joblib.load(model_path)
        metrics_path = MODELS_DIR / "metrics_latest.json"
        if metrics_path.exists():
            state.metrics = json.loads(metrics_path.read_text(encoding="utf-8"))


load_artifacts()


class RouteEtaRequest(BaseModel):
    remaining_segment_ids: list[str] = Field(..., min_length=1)
    current_segment_progress: float = Field(0.0, ge=0.0, le=1.0)
    departure_iso: str | None = None
    crowd_level: Literal["low", "medium", "full"] = "medium"
    upstream_ratio: float = Field(1.0, ge=0.5, le=3.5)
    is_holiday: bool = False


class ObservationInput(BaseModel):
    segment_id: str
    bus_number: str
    departed_at: str
    arrived_at: str
    travel_time_sec: float = Field(..., ge=5.0, le=3600.0)
    dwell_time_sec: float = Field(15.0, ge=0.0, le=600.0)
    crowd_level: Literal["low", "medium", "full"] = "medium"
    upstream_ratio: float = Field(1.0, ge=0.5, le=3.5)
    is_holiday: bool = False


def _find_best_profile(seg_id: str, day_type: str, slot_15: int) -> tuple[dict | None, int]:
    exact = state.profiles.get(f"{seg_id}|{day_type}|{slot_15}")
    prefix = f"{seg_id}|{day_type}|"
    seg_prefix = f"{seg_id}|"
    total_seg_samples = sum(
        v.get("sample_count", 0) for k, v in state.profiles.items() if k.startswith(seg_prefix)
    )
    if exact:
        return exact, total_seg_samples

    for delta in (-1, 1, -2, 2):
        cand_slot = (slot_15 + delta) % 96
        cand = state.profiles.get(f"{prefix}{cand_slot}")
        if cand:
            return cand, total_seg_samples

    return None, total_seg_samples


def predict_single_segment(
    seg_id: str,
    dt_eat: datetime,
    crowd_level: str,
    upstream_ratio: float,
    is_holiday: bool,
) -> tuple[float, float, str]:
    with _STATE_LOCK:
        seg = state.segments.get(seg_id, {"distance_m": 650.0, "elevation_gain_m": 0.0})
        dow = dt_eat.weekday()
        day_type = "weekend_holiday" if (dow >= 5 or is_holiday) else "weekday"
        slot_15 = (dt_eat.hour * 60 + dt_eat.minute) // 15
        prof, total_seg_samples = _find_best_profile(seg_id, day_type, slot_15)

        fallback_travel = float(seg["distance_m"]) / 5.5  # ~20 km/h Addis baseline
        ewma_travel = float(prof["ewma_travel_sec"]) if prof else fallback_travel
        ewma_dwell = float(prof["ewma_dwell_sec"]) if prof else 22.0

        if state.artifact and prof and total_seg_samples >= 5:
            angle = 2.0 * math.pi * slot_15 / 96.0
            row = pd.DataFrame([{
                "segment_id": seg_id,
                "day_type": day_type,
                "distance_m": float(seg["distance_m"]),
                "elevation_gain_m": float(seg.get("elevation_gain_m", 0.0)),
                "slot_sin": math.sin(angle),
                "slot_cos": math.cos(angle),
                "day_of_week": dow,
                "is_holiday": int(is_holiday),
                "crowd_idx": float(CROWD_MAP.get(crowd_level, 1)),
                "upstream_ratio": float(upstream_ratio),
                "slot_ewma_travel_sec": ewma_travel,
                "slot_ewma_dwell_sec": ewma_dwell,
            }])
            t_cols = state.artifact["cat_cols"] + state.artifact["travel_num_cols"]
            d_cols = state.artifact["cat_cols"] + state.artifact["dwell_num_cols"]
            pred_t = float(max(5.0, state.artifact["travel_model"].predict(row[t_cols])[0]))
            pred_d = float(max(5.0, state.artifact["dwell_model"].predict(row[d_cols])[0]))
            return pred_t, pred_d, "ml_hgbr"

        return ewma_travel, ewma_dwell, ("ewma_profile" if prof else "distance_fallback")


@app.get("/api/ml/metrics")
def get_metrics() -> dict:
    with _STATE_LOCK:
        return {
            "model_loaded": state.artifact is not None,
            "profile_slots": len(state.profiles),
            "known_segments": len(state.segments),
            "metrics": state.metrics,
        }


@app.post("/api/ml/reload", dependencies=[Depends(verify_internal_token)])
def reload_models() -> dict:
    load_artifacts()
    with _STATE_LOCK:
        return {
            "reloaded": True,
            "model_loaded": state.artifact is not None,
            "profile_slots": len(state.profiles),
            "known_segments": len(state.segments),
        }


@app.post("/api/ml/predict-route-eta", dependencies=[Depends(verify_internal_token)])
def predict_route_eta(req: RouteEtaRequest) -> dict:
    dt = (
        datetime.fromisoformat(req.departure_iso).astimezone(EAT_TZ)
        if req.departure_iso
        else datetime.now(EAT_TZ)
    )
    cumulative_sec = 0.0
    stops_eta: list[dict] = []

    with _STATE_LOCK:
        for idx, seg_id in enumerate(req.remaining_segment_ids):
            if seg_id not in state.segments:
                raise HTTPException(status_code=404, detail=f"Unknown segment_id: {seg_id}")
            seg = state.segments[seg_id]
            travel_sec, dwell_sec, source = predict_single_segment(
                seg_id, dt, req.crowd_level, req.upstream_ratio, req.is_holiday
            )
            if idx == 0:
                travel_sec *= max(0.0, 1.0 - req.current_segment_progress)

            cumulative_sec += travel_sec
            arrival_dt = dt + timedelta(seconds=travel_sec)
            stops_eta.append({
                "segment_id": seg_id,
                "to_stop_id": seg["to_stop_id"],
                "to_stop_name": seg["to_name"],
                "segment_travel_sec": round(travel_sec, 1),
                "predicted_dwell_sec": round(dwell_sec, 1),
                "eta_sec_from_now": round(cumulative_sec, 1),
                "eta_iso": arrival_dt.isoformat(),
                "time_slot_15min": (dt.hour * 60 + dt.minute) // 15,
                "prediction_source": source,
            })
            cumulative_sec += dwell_sec
            dt = arrival_dt + timedelta(seconds=dwell_sec)

    return {
        "total_eta_sec": round(cumulative_sec, 1),
        "stops": stops_eta,
    }


@app.post("/api/ml/record-observation", dependencies=[Depends(verify_internal_token)])
def record_observation(obs: ObservationInput) -> dict:
    dt = datetime.fromisoformat(obs.departed_at).astimezone(EAT_TZ)
    dow = dt.weekday()
    day_type = "weekend_holiday" if (dow >= 5 or obs.is_holiday) else "weekday"
    slot_15 = (dt.hour * 60 + dt.minute) // 15
    key = f"{obs.segment_id}|{day_type}|{slot_15}"

    with _STATE_LOCK:
        seg = state.segments.get(obs.segment_id)
        if not seg:
            raise HTTPException(status_code=404, detail=f"Unknown segment_id: {obs.segment_id}")

        prev = state.profiles.get(key)
        if prev:
            new_travel = EWMA_ALPHA * obs.travel_time_sec + (1.0 - EWMA_ALPHA) * prev["ewma_travel_sec"]
            new_dwell = EWMA_ALPHA * obs.dwell_time_sec + (1.0 - EWMA_ALPHA) * prev["ewma_dwell_sec"]
            prev["ewma_travel_sec"] = round(new_travel, 2)
            prev["ewma_dwell_sec"] = round(new_dwell, 2)
            prev["sample_count"] += 1
        else:
            state.profiles[key] = {
                "segment_id": obs.segment_id,
                "day_type": day_type,
                "time_slot_15min": slot_15,
                "ewma_travel_sec": round(obs.travel_time_sec, 2),
                "ewma_dwell_sec": round(obs.dwell_time_sec, 2),
                "p90_travel_sec": round(obs.travel_time_sec, 2),
                "sample_count": 1,
            }

        file_exists = OBS_PATH.exists()
        with OBS_PATH.open("a", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(
                f,
                fieldnames=[
                    "segment_id", "from_stop_id", "to_stop_id", "bus_number", "distance_m",
                    "elevation_gain_m", "departed_at", "arrived_at", "travel_time_sec",
                    "dwell_time_sec", "time_slot_15min", "day_of_week", "is_holiday",
                    "crowd_level", "upstream_ratio",
                ],
            )
            if not file_exists:
                writer.writeheader()
            writer.writerow({
                "segment_id": obs.segment_id,
                "from_stop_id": seg["from_stop_id"],
                "to_stop_id": seg["to_stop_id"],
                "bus_number": obs.bus_number,
                "distance_m": seg["distance_m"],
                "elevation_gain_m": seg.get("elevation_gain_m", 0.0),
                "departed_at": obs.departed_at,
                "arrived_at": obs.arrived_at,
                "travel_time_sec": obs.travel_time_sec,
                "dwell_time_sec": obs.dwell_time_sec,
                "time_slot_15min": slot_15,
                "day_of_week": dow,
                "is_holiday": int(obs.is_holiday),
                "crowd_level": obs.crowd_level,
                "upstream_ratio": obs.upstream_ratio,
            })

        return {"recorded": True, "profile_key": key, "updated_profile": dict(state.profiles[key])}
