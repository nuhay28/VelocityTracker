#!/usr/bin/env python3
"""
Harvests all Addis Ababa bus stations and stops from:
  1. Google Places API (New) Nearby Search via recursive quad-tree circles (if GOOGLE_MAPS_API_KEY is set)
  2. Official Mobility Database tld-6782 / DT4A Addis Ababa GTFS feed
  3. OpenStreetMap Overpass API

Deduplicates raw pins within 35 meters using BallTree (Haversine) into shared `canonical_stops`,
and compiles reusable directed `corridor_segments` + `route_segment_map` so all buses share stops & links.
"""

from __future__ import annotations

import csv
import io
import json
import math
import os
import time
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
import requests
from sklearn.neighbors import BallTree

# Addis Ababa bounding box
BBOX = {"min_lat": 8.855, "max_lat": 9.085, "min_lon": 38.671, "max_lon": 38.895}
EARTH_RADIUS_M = 6_371_000.0
DEDUP_RADIUS_M = 35.0

GTFS_PRODUCER_URL = (
    "https://gitlab.com/digitaltransport/data/africa/addis-ababa/-/raw/master/"
    "Addis%20Ababa%20GTFS_2023/et-addisababa.zip"
)
OVERPASS_MIRRORS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
)
OVERPASS_HEADERS = {"User-Agent": "VelocityTrack-AddisHarvester/1.0"}
GOOGLE_NEARBY_URL = "https://places.googleapis.com/v1/places:searchNearby"

RAW_DIR = Path("data/raw")
OUT_DIR = Path("data/processed")
RAW_DIR.mkdir(parents=True, exist_ok=True)
OUT_DIR.mkdir(parents=True, exist_ok=True)


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def in_addis_bbox(lat: float, lon: float) -> bool:
    return BBOX["min_lat"] <= lat <= BBOX["max_lat"] and BBOX["min_lon"] <= lon <= BBOX["max_lon"]


# ---------------------------------------------------------------------------
# Source 1: Google Places API (New) Recursive Subdivision Harvester
# ---------------------------------------------------------------------------
def _query_google_circle(api_key: str, lat: float, lon: float, radius_m: float) -> list[dict[str, Any]]:
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": api_key,
        "X-Goog-FieldMask": (
            "places.id,places.displayName,places.location,places.types,"
            "places.formattedAddress,places.plusCode"
        ),
    }
    body = {
        "includedTypes": ["bus_station", "bus_stop", "transit_station"],
        "maxResultCount": 20,
        "rankPreference": "DISTANCE",
        "languageCode": "en",
        "regionCode": "ET",
        "locationRestriction": {
            "circle": {
                "center": {"latitude": lat, "longitude": lon},
                "radius": float(radius_m),
            }
        },
    }
    for attempt in range(3):
        resp = requests.post(GOOGLE_NEARBY_URL, headers=headers, json=body, timeout=20)
        if resp.status_code == 200:
            return resp.json().get("places", [])
        if resp.status_code in (429, 500, 503):
            time.sleep(1.5 * (attempt + 1))
            continue
        print(f"[Google Places] HTTP {resp.status_code}: {resp.text[:200]}")
        return []
    return []


def harvest_google_places(api_key: str | None) -> list[dict[str, Any]]:
    if not api_key:
        print("[Google Places] GOOGLE_MAPS_API_KEY not set — skipping Google Places grid pass.")
        return []

    print("[Google Places] Starting adaptive grid sweep across Addis Ababa...")
    seen_ids: dict[str, dict[str, Any]] = {}
    initial_radius_m = 1500.0
    min_radius_m = 350.0
    step_deg_lat = (initial_radius_m * 1.45) / 111_320.0
    step_deg_lon = (initial_radius_m * 1.45) / (111_320.0 * math.cos(math.radians(9.0)))

    queue: list[tuple[float, float, float]] = []
    lat = BBOX["min_lat"]
    while lat <= BBOX["max_lat"]:
        lon = BBOX["min_lon"]
        while lon <= BBOX["max_lon"]:
            queue.append((lat, lon, initial_radius_m))
            lon += step_deg_lon
        lat += step_deg_lat

    calls = 0
    while queue:
        clat, clon, radius_m = queue.pop(0)
        places = _query_google_circle(api_key, clat, clon, radius_m)
        calls += 1

        for p in places:
            pid = p.get("id")
            loc = p.get("location", {})
            plat, plon = loc.get("latitude"), loc.get("longitude")
            if not pid or plat is None or plon is None or not in_addis_bbox(plat, plon):
                continue
            types = p.get("types", [])
            seen_ids[pid] = {
                "source": "google_places",
                "source_id": pid,
                "google_place_id": pid,
                "name": (p.get("displayName") or {}).get("text", "Unnamed Station"),
                "name_am": None,
                "lat": float(plat),
                "lon": float(plon),
                "address": p.get("formattedAddress"),
                "plus_code": (p.get("plusCode") or {}).get("compoundCode"),
                "station_type": "terminal" if "bus_station" in types else "stop",
                "priority": 3,
            }

        # Nearby Search caps at 20 results with no pagination -> subdivide dense tiles
        if len(places) >= 20 and radius_m > min_radius_m:
            sub_r = radius_m * 0.55
            dlat = (sub_r * 0.85) / 111_320.0
            dlon = (sub_r * 0.85) / (111_320.0 * math.cos(math.radians(clat)))
            for s_lat in (-dlat, dlat):
                for s_lon in (-dlon, dlon):
                    queue.append((clat + s_lat, clon + s_lon, sub_r))

        if calls % 25 == 0:
            print(f"[Google Places] {calls} calls completed, {len(seen_ids)} unique places found...")
        time.sleep(0.08)

    raw_out = RAW_DIR / "google_places_stations.json"
    raw_out.write_text(json.dumps(list(seen_ids.values()), indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[Google Places] Saved {len(seen_ids)} unique stations after {calls} API calls.")
    return list(seen_ids.values())


# ---------------------------------------------------------------------------
# Source 2: Mobility Database tld-6782 / DT4A Official Addis Ababa GTFS
# ---------------------------------------------------------------------------
def fetch_gtfs_zip() -> Path | None:
    zip_path = RAW_DIR / "et-addisababa.zip"
    if zip_path.exists() and zip_path.stat().st_size > 50_000:
        print(f"[GTFS] Using cached {zip_path}")
        return zip_path

    print(f"[GTFS] Downloading official Addis Ababa GTFS from {GTFS_PRODUCER_URL} ...")
    try:
        resp = requests.get(GTFS_PRODUCER_URL, timeout=45)
        resp.raise_for_status()
        zip_path.write_bytes(resp.content)
        print(f"[GTFS] Downloaded {len(resp.content) / 1_048_576:.2f} MB -> {zip_path}")
        return zip_path
    except Exception as exc:
        print(f"[GTFS] Warning: could not download GTFS automatically ({exc}). Place zip at {zip_path}.")
        return None


def parse_gtfs_stops_and_routes(zip_path: Path | None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    if not zip_path or not zip_path.exists():
        return [], {"routes": {}, "trip_stops": {}}

    stops_out: list[dict[str, Any]] = []
    routes_meta: dict[str, dict[str, str]] = {}
    trips_to_route: dict[str, str] = {}
    trip_stops: dict[str, list[tuple[int, str]]] = defaultdict(list)

    with zipfile.ZipFile(zip_path, "r") as zf:
        def read_csv(filename: str) -> list[dict[str, str]]:
            if filename not in zf.namelist():
                return []
            with zf.open(filename) as f:
                return list(csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")))

        for row in read_csv("stops.txt"):
            try:
                lat, lon = float(row["stop_lat"]), float(row["stop_lon"])
            except (KeyError, ValueError):
                continue
            if not in_addis_bbox(lat, lon):
                continue
            name = (row.get("stop_name") or "").strip() or f"Stop {row.get('stop_id')}"
            is_term = any(k in name.lower() for k in ("terminal", "station", "menaharia", "square", "tera"))
            stops_out.append({
                "source": "gtfs_tld_6782",
                "source_id": row["stop_id"],
                "google_place_id": None,
                "name": name,
                "name_am": None,
                "lat": lat,
                "lon": lon,
                "address": None,
                "plus_code": None,
                "station_type": "terminal" if is_term else "stop",
                "priority": 2,
            })

        agencies = {a["agency_id"]: a.get("agency_name", "Addis Transit") for a in read_csv("agency.txt")}
        for r in read_csv("routes.txt"):
            routes_meta[r["route_id"]] = {
                "route_id": r["route_id"],
                "bus_number": (r.get("route_short_name") or r["route_id"]).strip(),
                "route_name": (r.get("route_long_name") or r.get("route_short_name") or r["route_id"]).strip(),
                "operator": agencies.get(r.get("agency_id", ""), "Addis Transit"),
            }

        for t in read_csv("trips.txt"):
            trips_to_route[t["trip_id"]] = t["route_id"]

        for st in read_csv("stop_times.txt"):
            tid = st.get("trip_id")
            sid = st.get("stop_id")
            if tid in trips_to_route and sid:
                try:
                    seq = int(st.get("stop_sequence", 0))
                except ValueError:
                    seq = 0
                trip_stops[tid].append((seq, sid))

    # Pick the longest representative trip per route_id
    representative_route_stops: dict[str, list[str]] = {}
    for tid, seq_list in trip_stops.items():
        rid = trips_to_route[tid]
        ordered = [sid for _, sid in sorted(seq_list, key=lambda x: x[0])]
        if len(ordered) > len(representative_route_stops.get(rid, [])):
            representative_route_stops[rid] = ordered

    print(f"[GTFS] Parsed {len(stops_out)} stops and {len(representative_route_stops)} route stop-sequences.")
    return stops_out, {"routes": routes_meta, "route_stops": representative_route_stops}


# ---------------------------------------------------------------------------
# Source 3: OpenStreetMap Overpass Bus Terminals & Stops (with Amharic names)
# ---------------------------------------------------------------------------
def harvest_osm_stops() -> list[dict[str, Any]]:
    bbox_str = f"{BBOX['min_lat']},{BBOX['min_lon']},{BBOX['max_lat']},{BBOX['max_lon']}"
    query = f"""
    [out:json][timeout:60];
    (
      node["amenity"="bus_station"]({bbox_str});
      way["amenity"="bus_station"]({bbox_str});
      node["public_transport"="station"]({bbox_str});
      node["highway"="bus_stop"]({bbox_str});
    );
    out center;
    """
    print("[OSM Overpass] Querying Addis Ababa bbox stations and bus stops...")
    elements: list[dict[str, Any]] = []
    for mirror in OVERPASS_MIRRORS:
        try:
            resp = requests.post(
                mirror,
                data={"data": query},
                headers=OVERPASS_HEADERS,
                timeout=45,
            )
            resp.raise_for_status()
            elements = resp.json().get("elements", [])
            if elements:
                print(f"[OSM Overpass] Retrieved {len(elements)} raw elements from {mirror}")
                break
        except Exception as exc:
            print(f"[OSM Overpass] Mirror {mirror} failed ({exc})")
    if not elements:
        print("[OSM Overpass] Warning: all Overpass mirrors failed — continuing with other sources.")
        return []

    out: list[dict[str, Any]] = []
    for el in elements:
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        if lat is None or lon is None or not in_addis_bbox(float(lat), float(lon)):
            continue
        tags = el.get("tags", {})
        name = tags.get("name:en") or tags.get("name") or f"OSM Stop {el['id']}"
        is_term = tags.get("amenity") == "bus_station" or tags.get("public_transport") == "station"
        out.append({
            "source": "osm_overpass",
            "source_id": f"{el['type']}_{el['id']}",
            "google_place_id": None,
            "name": name,
            "name_am": tags.get("name:am"),
            "lat": float(lat),
            "lon": float(lon),
            "address": None,
            "plus_code": None,
            "station_type": "terminal" if is_term else "stop",
            "priority": 2 if is_term else 1,
        })
    print(f"[OSM Overpass] Fetched {len(out)} stations/stops.")
    return out


# ---------------------------------------------------------------------------
# Spatial Deduplication (35m BallTree Haversine Connected Components)
# ---------------------------------------------------------------------------
def deduplicate_canonical_stops(
    raw_stops: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    if not raw_stops:
        return [], {}

    coords_rad = np.radians([[s["lat"], s["lon"]] for s in raw_stops])
    tree = BallTree(coords_rad, metric="haversine")
    neighbors_list = tree.query_radius(coords_rad, r=DEDUP_RADIUS_M / EARTH_RADIUS_M)

    parent = list(range(len(raw_stops)))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    for idx, nbrs in enumerate(neighbors_list):
        for n in nbrs:
            union(idx, int(n))

    clusters: dict[int, list[int]] = defaultdict(list)
    for idx in range(len(raw_stops)):
        clusters[find(idx)].append(idx)

    canonical_stops: list[dict[str, Any]] = []
    source_to_canonical: dict[str, str] = {}

    for c_num, member_indices in enumerate(clusters.values(), start=1):
        members = [raw_stops[i] for i in member_indices]
        # Prefer Google Places > GTFS > OSM for canonical naming
        members.sort(key=lambda m: (m["priority"], m["station_type"] == "terminal", len(m["name"])), reverse=True)
        lead = members[0]

        stop_id = f"ADD_STOP_{c_num:05d}"
        lat_centroid = float(np.mean([m["lat"] for m in members]))
        lon_centroid = float(np.mean([m["lon"] for m in members]))
        name_am = next((m["name_am"] for m in members if m.get("name_am")), None)
        google_pid = next((m["google_place_id"] for m in members if m.get("google_place_id")), None)
        plus_code = next((m["plus_code"] for m in members if m.get("plus_code")), None)
        is_terminal = any(m["station_type"] == "terminal" for m in members)

        for m in members:
            source_to_canonical[f"{m['source']}:{m['source_id']}"] = stop_id

        canonical_stops.append({
            "stop_id": stop_id,
            "name": lead["name"],
            "name_am": name_am,
            "station_type": "terminal" if is_terminal else "stop",
            "lat": round(lat_centroid, 6),
            "lon": round(lon_centroid, 6),
            "google_place_id": google_pid,
            "plus_code": plus_code,
            "geofence_radius_m": 30,
            "sources": sorted({m["source"] for m in members}),
        })

    print(f"[Dedup] Collapsed {len(raw_stops)} raw pins -> {len(canonical_stops)} canonical shared stops (35m radius).")
    return canonical_stops, source_to_canonical


# ---------------------------------------------------------------------------
# Shared Directed Corridor Segments & Route-Segment Map
# ---------------------------------------------------------------------------
def build_shared_graph(
    canonical_stops: list[dict[str, Any]],
    source_to_canonical: dict[str, str],
    gtfs_graph: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    stop_lookup = {s["stop_id"]: s for s in canonical_stops}
    segment_index: dict[tuple[str, str], dict[str, Any]] = {}
    route_segment_map: list[dict[str, Any]] = []

    routes_meta = gtfs_graph.get("routes", {})
    route_stops = gtfs_graph.get("route_stops", {})

    for rid, raw_stop_ids in route_stops.items():
        meta = routes_meta.get(rid, {"bus_number": rid, "route_name": rid, "operator": "Addis Transit"})
        # Map raw GTFS stop_ids -> canonical_stop_ids and remove consecutive duplicates
        canon_seq: list[str] = []
        for raw_sid in raw_stop_ids:
            csid = source_to_canonical.get(f"gtfs_tld_6782:{raw_sid}")
            if csid and (not canon_seq or canon_seq[-1] != csid):
                canon_seq.append(csid)

        if len(canon_seq) < 2:
            continue

        for seq_order, (u, v) in enumerate(zip(canon_seq[:-1], canon_seq[1:]), start=1):
            pair = (u, v)
            if pair not in segment_index:
                su, sv = stop_lookup[u], stop_lookup[v]
                dist_m = round(haversine_m(su["lat"], su["lon"], sv["lat"], sv["lon"]) * 1.18, 1)  # road circuity factor
                seg_id = f"SEG_{u.split('_')[-1]}_{v.split('_')[-1]}"
                segment_index[pair] = {
                    "segment_id": seg_id,
                    "from_stop_id": u,
                    "to_stop_id": v,
                    "from_name": su["name"],
                    "to_name": sv["name"],
                    "distance_m": max(dist_m, 50.0),
                    "elevation_gain_m": 0.0,  # Enrich via DEM/Open-Elevation if needed
                    "shared_by_routes": [],
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [[su["lon"], su["lat"]], [sv["lon"], sv["lat"]]],
                    },
                }

            seg_obj = segment_index[pair]
            if meta["bus_number"] not in seg_obj["shared_by_routes"]:
                seg_obj["shared_by_routes"].append(meta["bus_number"])

            route_segment_map.append({
                "route_id": rid,
                "bus_number": meta["bus_number"],
                "operator": meta["operator"],
                "route_name": meta["route_name"],
                "seq_order": seq_order,
                "segment_id": seg_obj["segment_id"],
            })

    segments = list(segment_index.values())
    segments.sort(key=lambda s: (len(s["shared_by_routes"]), -s["distance_m"]), reverse=True)
    shared_multi = sum(1 for s in segments if len(s["shared_by_routes"]) > 1)
    print(
        f"[Shared Graph] Built {len(segments)} unique directed segments "
        f"({shared_multi} shared by 2+ bus lines) across {len(route_stops)} routes."
    )
    return segments, route_segment_map


def main() -> None:
    google_stops = harvest_google_places(os.getenv("GOOGLE_MAPS_API_KEY"))
    gtfs_zip = fetch_gtfs_zip()
    gtfs_stops, gtfs_graph = parse_gtfs_stops_and_routes(gtfs_zip)
    osm_stops = harvest_osm_stops()

    all_raw = google_stops + gtfs_stops + osm_stops
    if not all_raw:
        raise RuntimeError("No stops harvested from any source. Check network connectivity or place GTFS zip in data/raw/.")

    canonical_stops, source_to_canonical = deduplicate_canonical_stops(all_raw)
    segments, route_segment_map = build_shared_graph(canonical_stops, source_to_canonical, gtfs_graph)

    (OUT_DIR / "canonical_stops.json").write_text(
        json.dumps(canonical_stops, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    with (OUT_DIR / "canonical_stops.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=[
                "stop_id", "name", "name_am", "station_type", "lat", "lon",
                "google_place_id", "plus_code", "geofence_radius_m",
            ],
        )
        writer.writeheader()
        for row in canonical_stops:
            writer.writerow({k: row.get(k) for k in writer.fieldnames})

    (OUT_DIR / "corridor_segments.json").write_text(
        json.dumps(segments, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (OUT_DIR / "route_segment_map.json").write_text(
        json.dumps(route_segment_map, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print("[Done] Wrote canonical_stops.(json|csv), corridor_segments.json, and route_segment_map.json.")


if __name__ == "__main__":
    main()
