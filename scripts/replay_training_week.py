#!/usr/bin/env python3
"""
Simulates 7 days of bus arrivals/departures across shared Addis Ababa corridor segments.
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
OBS_OUT_PATH = Path("data/processed/segment_observations.csv")
EAT_TZ = timezone(timedelta(hours=3))


def congestion_multiplier(hour_float: float, day_of_week: int) -> float:
    is_weekend = day_of_week >= 5
    base = 1.0 if not is_weekend else 0.88
    # Morning peak around 08:15 EAT
    morning = (0.85 if not is_weekend else 0.20) * math.exp(-0.5 * ((hour_float - 8.25) / 1.1) ** 2)
    # Evening peak around 17:45 EAT
    evening = (1.05 if not is_weekend else 0.30) * math.exp(-0.5 * ((hour_float - 17.75) / 1.25) ** 2)
    return base + morning + evening


def main() -> None:
    if not SEGMENTS_PATH.exists():
        raise FileNotFoundError(f"Run scripts/harvest_all_addis_stations.py first to create {SEGMENTS_PATH}")

    segments = json.loads(SEGMENTS_PATH.read_text(encoding="utf-8"))
    # Select the top 30 most-shared segments so overlapping bus lines train shared links
    segments.sort(key=lambda s: len(s.get("shared_by_routes", [])), reverse=True)
    target_segments = segments[:30]

    rng = np.random.default_rng(42)
    start_day = datetime(2026, 12, 6, 5, 30, tzinfo=EAT_TZ)
    rows: list[dict] = []

    for day_offset in range(7):
        day_start = start_day + timedelta(days=day_offset)
        dow = day_start.weekday()
        is_holiday = 1 if day_offset == 6 else 0

        # Emit trips every 20 minutes from 05:30 to 21:30 EAT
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

                # Free-flow urban bus speed ~32 km/h (8.89 m/s), slowed by Addis congestion + noise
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
    print(f"[Replay] Generated {len(df):,} stop-to-stop training observations across {len(target_segments)} shared segments -> {OBS_OUT_PATH}")


if __name__ == "__main__":
    main()
