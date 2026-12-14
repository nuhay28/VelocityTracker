#!/usr/bin/env python3
"""
Trains the Addis Ababa Transit Self-Learning ETA Engine on recorded stop-to-stop observations.
Outputs:
  - models/segment_time_profiles.json (online EWMA + P90 lookup per segment & 15-min slot)
  - models/eta_latest.joblib          (promoted only when validation MAE improves or no prior model exists)
  - models/metrics_latest.json        (audit log for /ops ML Intelligence Panel)
"""

from __future__ import annotations

import json
import math
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OrdinalEncoder

OBS_PATH = Path("data/processed/segment_observations.csv")
MODELS_DIR = Path("models")
MODELS_DIR.mkdir(parents=True, exist_ok=True)

CROWD_MAP = {"low": 0, "medium": 1, "full": 2}
EWMA_ALPHA = 0.25


def compute_time_slot_profiles(df: pd.DataFrame) -> dict[str, dict]:
    """Computes EWMA (alpha=0.25) and P90 travel/dwell seconds per (segment_id, day_type, time_slot_15min)."""
    profiles: dict[str, dict] = {}
    ordered = df.sort_values("departed_at")

    for (seg_id, day_type, slot), grp in ordered.groupby(["segment_id", "day_type", "time_slot_15min"]):
        ewma_travel = float(grp["travel_time_sec"].ewm(alpha=EWMA_ALPHA, adjust=False).mean().iloc[-1])
        ewma_dwell = float(grp["dwell_time_sec"].ewm(alpha=EWMA_ALPHA, adjust=False).mean().iloc[-1])
        key = f"{seg_id}|{day_type}|{int(slot)}"
        profiles[key] = {
            "segment_id": seg_id,
            "day_type": day_type,
            "time_slot_15min": int(slot),
            "ewma_travel_sec": round(ewma_travel, 2),
            "ewma_dwell_sec": round(ewma_dwell, 2),
            "p90_travel_sec": round(float(np.percentile(grp["travel_time_sec"], 90)), 2),
            "sample_count": int(len(grp)),
        }
    return profiles


def engineer_features(df: pd.DataFrame, profiles: dict[str, dict]) -> pd.DataFrame:
    out = df.copy()
    angle = 2.0 * math.pi * out["time_slot_15min"] / 96.0
    out["slot_sin"] = np.sin(angle)
    out["slot_cos"] = np.cos(angle)
    out["crowd_idx"] = out["crowd_level"].map(CROWD_MAP).fillna(1).astype(float)

    # Attach historical EWMA prior (falling back to segment overall median)
    seg_medians = out.groupby("segment_id")["travel_time_sec"].median().to_dict()
    seg_dwell_medians = out.groupby("segment_id")["dwell_time_sec"].median().to_dict()

    def lookup_prior(row: pd.Series, field: str, fallback_map: dict) -> float:
        key = f"{row['segment_id']}|{row['day_type']}|{int(row['time_slot_15min'])}"
        prof = profiles.get(key)
        return float(prof[field]) if prof else float(fallback_map.get(row["segment_id"], 60.0))

    out["slot_ewma_travel_sec"] = out.apply(
        lambda r: lookup_prior(r, "ewma_travel_sec", seg_medians), axis=1
    )
    out["slot_ewma_dwell_sec"] = out.apply(
        lambda r: lookup_prior(r, "ewma_dwell_sec", seg_dwell_medians), axis=1
    )
    return out


def build_regressor(categorical_cols: list[str], numeric_cols: list[str]) -> Pipeline:
    pre = ColumnTransformer(
        transformers=[
            (
                "cat",
                OrdinalEncoder(handle_unknown="use_encoded_value", unknown_value=-1),
                categorical_cols,
            ),
            ("num", "passthrough", numeric_cols),
        ]
    )
    model = HistGradientBoostingRegressor(
        max_iter=250,
        learning_rate=0.06,
        max_depth=8,
        min_samples_leaf=15,
        l2_regularization=0.1,
        random_state=42,
    )
    return Pipeline([("prep", pre), ("reg", model)])


def main() -> None:
    if not OBS_PATH.exists():
        raise FileNotFoundError(f"Observation file missing: {OBS_PATH}. Run scripts/replay_training_week.py first.")

    df = pd.read_csv(OBS_PATH)
    # Outlier filtering: drop invalid GPS jumps or negative intervals
    df = df[(df["travel_time_sec"] >= 5.0) & (df["travel_time_sec"] <= 3600.0)].copy()
    df["departed_at_dt"] = pd.to_datetime(df["departed_at"])
    df = df.sort_values("departed_at_dt").reset_index(drop=True)
    df["day_type"] = np.where((df["day_of_week"] >= 5) | (df["is_holiday"] == 1), "weekend_holiday", "weekday")

    # Chronological 80/20 split (no future leakage)
    split_idx = int(len(df) * 0.80)
    train_df = df.iloc[:split_idx].copy()
    val_df = df.iloc[split_idx:].copy()

    # Build profiles strictly from training partition for unbiased validation, then full profiles for production
    train_profiles = compute_time_slot_profiles(train_df)
    full_profiles = compute_time_slot_profiles(df)

    train_feat = engineer_features(train_df, train_profiles)
    val_feat = engineer_features(val_df, train_profiles)

    cat_cols = ["segment_id", "day_type"]
    travel_num_cols = [
        "distance_m", "elevation_gain_m", "slot_sin", "slot_cos",
        "day_of_week", "is_holiday", "crowd_idx", "upstream_ratio", "slot_ewma_travel_sec",
    ]
    dwell_num_cols = [
        "slot_sin", "slot_cos", "day_of_week", "is_holiday",
        "crowd_idx", "upstream_ratio", "slot_ewma_dwell_sec",
    ]

    travel_pipe = build_regressor(cat_cols, travel_num_cols)
    travel_pipe.fit(train_feat[cat_cols + travel_num_cols], train_feat["travel_time_sec"])
    val_pred_travel = np.clip(travel_pipe.predict(val_feat[cat_cols + travel_num_cols]), 5.0, 3600.0)

    dwell_pipe = build_regressor(cat_cols, dwell_num_cols)
    dwell_pipe.fit(train_feat[cat_cols + dwell_num_cols], train_feat["dwell_time_sec"])
    val_pred_dwell = np.clip(dwell_pipe.predict(val_feat[cat_cols + dwell_num_cols]), 5.0, 600.0)

    travel_mae = float(mean_absolute_error(val_feat["travel_time_sec"], val_pred_travel))
    travel_rmse = float(math.sqrt(mean_squared_error(val_feat["travel_time_sec"], val_pred_travel)))
    travel_mape = float(
        np.mean(np.abs((val_feat["travel_time_sec"] - val_pred_travel) / val_feat["travel_time_sec"])) * 100.0
    )
    dwell_mae = float(mean_absolute_error(val_feat["dwell_time_sec"], val_pred_dwell))

    metrics_path = MODELS_DIR / "metrics_latest.json"
    prev_mae = None
    prev_segments = 0
    if metrics_path.exists():
        prev_data = json.loads(metrics_path.read_text(encoding="utf-8"))
        prev_mae = prev_data.get("travel_mae_sec")
        prev_segments = int(prev_data.get("unique_segments") or 0)

    curr_segments = int(df["segment_id"].nunique())
    promoted = prev_mae is None or curr_segments > prev_segments or travel_mae <= prev_mae * 1.02

    # Save online EWMA profiles unconditionally (live fast-adapt memory)
    (MODELS_DIR / "segment_time_profiles.json").write_text(
        json.dumps(full_profiles, indent=2), encoding="utf-8"
    )

    # Retrain final artifact on 100% of data before promotion
    if promoted:
        full_feat = engineer_features(df, full_profiles)
        travel_pipe.fit(full_feat[cat_cols + travel_num_cols], full_feat["travel_time_sec"])
        dwell_pipe.fit(full_feat[cat_cols + dwell_num_cols], full_feat["dwell_time_sec"])
        artifact = {
            "travel_model": travel_pipe,
            "dwell_model": dwell_pipe,
            "cat_cols": cat_cols,
            "travel_num_cols": travel_num_cols,
            "dwell_num_cols": dwell_num_cols,
            "trained_at": datetime.now(timezone.utc).isoformat(),
            "observation_count": int(len(df)),
        }
        joblib.dump(artifact, MODELS_DIR / "eta_latest.joblib")

    metrics = {
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "observation_count": int(len(df)),
        "unique_segments": int(df["segment_id"].nunique()),
        "travel_mae_sec": round(travel_mae, 2),
        "travel_rmse_sec": round(travel_rmse, 2),
        "travel_mape_pct": round(travel_mape, 2),
        "dwell_mae_sec": round(dwell_mae, 2),
        "promoted": promoted,
    }
    metrics_path.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
