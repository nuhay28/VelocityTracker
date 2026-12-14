#!/usr/bin/env python3
"""
Simulates 7 days of bus arrivals/departures across priority Addis Ababa demo corridors
plus top shared corridor segments.
Writes `data/processed/segment_observations.csv` matching the live geofence recorder schema.
"""

from __future__ import annotations

import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

SEGMENTS_PATH = Path("data/processed/corridor_segments.json")
TRANSIT_DATASET_PATH = Path("data/addis_transit_data.json")
OBS_OUT_PATH = Path("data/processed/segment_observations.csv")
EAT_TZ = timezone(timedelta(hours=3))

PRIORITY_ROUTE_CODES = {
    "56", "AB056",
    "1", "AB001",
    "31", "AB031",
    "53", "AB053",
    "SH004", "4",
    "SH016", "16",
    "V-01", "V-02",
}
MATCH_RADIUS_M = 160.0
EARTH_RADIUS_M = 6_371_000.0


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def collect_priority_segment_ids(segments: list[dict]) -> set[str]:
    priority_ids: set[str] = set()
    for seg in segments:
        routes = {str(r).strip().upper() for r in seg.get("shared_by_routes", [])}
        if routes & {c.upper() for c in PRIORITY_ROUTE_CODES}:
            priority_ids.add(seg["segment_id"])

    if not TRANSIT_DATASET_PATH.exists():
        return priority_ids

    dataset = json.loads(TRANSIT_DATASET_PATH.read_text(encoding="utf-8"))
    indexed: list[tuple[str, float, float, float, float]] = []
    for seg in segments:
        coords = (seg.get("geometry") or {}).get("coordinates") or []
        if len(coords) < 2:
            continue
        indexed.append((
            seg["segment_id"],
            float(coords[0][1]),
            float(coords[0][0]),
            float(coords[-1][1]),
            float(coords[-1][0]),
        ))

    upper_targets = {c.upper() for c in PRIORITY_ROUTE_CODES}
    for route in dataset.get("routes", []):
        code = str(route.get("route_number") or route.get("code") or "").strip().upper()
        if code not in upper_targets:
            continue
        stops = sorted(route.get("stops", []), key=lambda s: int(s.get("order", 0)))
        for idx in range(len(stops) - 1):
            a, b = stops[idx], stops[idx + 1]
            alat, alng = float(a["lat"]), float(a["lng"])
            blat, blng = float(b["lat"]), float(b["lng"])
            best_id = None
            best_score = float("inf")
            for seg_id, f_lat, f_lng, t_lat, t_lng in indexed:
                df = haversine_m(alat, alng, f_lat, f_lng)
                if df > MATCH_RADIUS_M:
                    continue
                dt = haversine_m(blat, blng, t_lat, t_lng)
                if dt > MATCH_RADIUS_M:
                    continue
                if df + dt < best_score:
                    best_score = df + dt
                    best_id = seg_id
            if best_id:
                priority_ids.add(best_id)
            best_rev_id = None
            best_rev_score = float("inf")
            for seg_id, f_lat, f_lng, t_lat, t_lng in indexed:
                df = haversine_m(blat, blng, f_lat, f_lng)
                if df > MATCH_RADIUS_M:
                    continue
                dt = haversine_m(alat, alng, t_lat, t_lng)
                if dt > MATCH_RADIUS_M:
                    continue
                if df + dt < best_rev_score:
                    best_rev_score = df + dt
                    best_rev_id = seg_id
            if best_rev_id:
                priority_ids.add(best_rev_id)

    return priority_ids


def congestion_multiplier(hour_float: float, day_of_week: int) -> float:
    is_weekend = day_of_week >= 5
    base = 1.0 if not is_weekend else 0.88
    morning = (0.85 if not is_weekend else 0.20) * math.exp(-0.5 * ((hour_float - 8.25) / 1.1) ** 2)
    evening = (1.05 if not is_weekend else 0.30) * math.exp(-0.5 * ((hour_float - 17.75) / 1.25) ** 2)
    return base + morning + evening


def main() -> None:
    if not SEGMENTS_PATH.exists():
        raise FileNotFoundError(f"Run scripts/harvest_all_addis_stations.py first to create {SEGMENTS_PATH}")

    segments = json.loads(SEGMENTS_PATH.read_text(encoding="utf-8"))
    priority_ids = collect_priority_segment_ids(segments)

    priority_segments = [s for s in segments if s["segment_id"] in priority_ids]
    priority_segments.sort(key=lambda s: len(s.get("shared_by_routes", [])), reverse=True)

    other_segments = [s for s in segments if s["segment_id"] not in priority_ids]
    other_segments.sort(key=lambda s: len(s.get("shared_by_routes", [])), reverse=True)

    max_segments = max(160, len(priority_segments))
    target_segments = (priority_segments + other_segments)[:max_segments]

    rng = np.random.default_rng(42)
    start_day = datetime(2026, 12, 6, 5, 30, tzinfo=EAT_TZ)
    rows: list[dict] = []

    for day_offset in range(7):
        day_start = start_day + timedelta(days=day_offset)
        dow = day_start.weekday()
        is_holiday = 1 if day_offset == 6 else 0

        for minute_offset in range(0, 16 * 60, 20):
            ts = day_start + timedelta(minutes=minute_offset)
            hour_f = ts.hour + ts.minute / 60.0
            slot_15 = (ts.hour * 60 + ts.minute) // 15
            mult = congestion_multiplier(hour_f, dow)
            upstream_ratio = float(np.clip(mult + rng.normal(0.0, 0.08), 0.75, 2.8))

            for seg in target_segments:
                bus_choices = seg.get("shared_by_routes") or ["V-01"]
                bus_number = str(rng.choice(bus_choices))
                dist_m = float(seg["distance_m"])
                elev_m = float(seg.get("elevation_gain_m", 0.0))

                base_sec = dist_m / 8.89
                crowd_idx = int(np.clip(round((mult - 0.8) * 1.4 + rng.normal(0, 0.3)), 0, 2))
                crowd_label = ("low", "medium", "full")[crowd_idx]

                travel_sec = max(12.0, base_sec * mult * (1.0 + 0.04 * crowd_idx) + rng.normal(0, base_sec * 0.08))
                dwell_sec = max(8.0, (14.0 + 16.0 * crowd_idx) * (0.9 + 0.25 * mult) + rng.normal(0, 4.0))

                arrived_at = ts + timedelta(seconds=travel_sec)
                rows.append({
                    "segment_id": seg["segment_id"],
                    "from_stop_id": seg["from_stop_id"],
                    "to_stop_id": seg["to_stop_id"],
                    "bus_number": bus_number,
                    "distance_m": dist_m,
                    "elevation_gain_m": elev_m,
                    "departed_at": ts.isoformat(),
                    "arrived_at": arrived_at.isoformat(),
                    "travel_time_sec": round(travel_sec, 2),
                    "dwell_time_sec": round(dwell_sec, 2),
                    "time_slot_15min": slot_15,
                    "day_of_week": dow,
                    "is_holiday": is_holiday,
                    "crowd_level": crowd_label,
                    "upstream_ratio": round(upstream_ratio, 3),
                })

    df = pd.DataFrame(rows)
    df.to_csv(OBS_OUT_PATH, index=False)
    print(
        f"[Replay] Generated {len(df):,} observations across {len(target_segments)} segments "
        f"({len(priority_segments)} priority corridor links) -> {OBS_OUT_PATH}"
    )


if __name__ == "__main__":
    main()
