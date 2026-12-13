import type { BusDirection } from '../buses/bus.interface.js';
import { haversineMeters, PathPoint } from '../common/utils/geo.util.js';
import type { BusRoute, Stop } from '../routes/route.interface.js';

export interface DirectionalPath {
  points: PathPoint[];
  cumulative: number[]; // meters from the start to each vertex
  total: number;
  segmentBearings: number[];
  cosLatRef: number;
  stops: Array<Stop & { offsetM: number }>;
}

const K_LAT = 111_195;

export function bearingDeg(a: PathPoint, b: PathPoint): number {
  const cosLat = Math.cos(((a.lat + b.lat) * 0.5 * Math.PI) / 180);
  const dx = (b.lng - a.lng) * K_LAT * cosLat;
  const dy = (b.lat - a.lat) * K_LAT;
  if (dx === 0 && dy === 0) return 0;
  return (Math.atan2(dx, dy) * 180) / Math.PI < 0
    ? (Math.atan2(dx, dy) * 180) / Math.PI + 360
    : (Math.atan2(dx, dy) * 180) / Math.PI;
}

function perpendicularDistanceMeters(p: PathPoint, a: PathPoint, b: PathPoint, cosLat: number): number {
  const kLng = K_LAT * cosLat;
  const abx = (b.lng - a.lng) * kLng;
  const aby = (b.lat - a.lat) * K_LAT;
  const apx = (p.lng - a.lng) * kLng;
  const apy = (p.lat - a.lat) * K_LAT;
  const lenSq = abx * abx + aby * aby;
  if (lenSq === 0) return Math.hypot(apx, apy);
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / lenSq));
  return Math.hypot(apx - t * abx, apy - t * aby);
}

/** Ramer-Douglas-Peucker simplification preserving road curves within epsilonMeters. */
export function simplifyPolyline(points: PathPoint[], epsilonMeters = 8): PathPoint[] {
  if (points.length <= 2) return points;
  const cosLat = Math.cos(((points[0].lat + points[points.length - 1].lat) * 0.5 * Math.PI) / 180);

  let maxDist = 0;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const dist = perpendicularDistanceMeters(points[i], first, last, cosLat);
    if (dist > maxDist) {
      maxDist = dist;
      splitIdx = i;
    }
  }

  if (maxDist > epsilonMeters) {
    const left = simplifyPolyline(points.slice(0, splitIdx + 1), epsilonMeters);
    const right = simplifyPolyline(points.slice(splitIdx), epsilonMeters);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function projectStopOffsetM(
  stop: PathPoint,
  points: PathPoint[],
  cumulative: number[],
  cosLatRef: number,
  minOffsetM: number,
): number {
  if (points.length < 2) return 0;
  const kLng = K_LAT * cosLatRef;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestOffset = minOffsetM;
  let fallbackDist = Number.POSITIVE_INFINITY;
  let fallbackOffset = minOffsetM;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const abx = (b.lng - a.lng) * kLng;
    const aby = (b.lat - a.lat) * K_LAT;
    const apx = (stop.lng - a.lng) * kLng;
    const apy = (stop.lat - a.lat) * K_LAT;
    const lenSq = abx * abx + aby * aby;
    const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, (apx * abx + apy * aby) / lenSq));
    const dist = Math.hypot(apx - t * abx, apy - t * aby);
    const offset = cumulative[i] + t * (cumulative[i + 1] - cumulative[i]);

    if (dist < fallbackDist) {
      fallbackDist = dist;
      fallbackOffset = offset;
    }
    if (offset >= minOffsetM - 40 && dist < bestDist) {
      bestDist = dist;
      bestOffset = Math.max(minOffsetM, offset);
    }
  }

  return bestDist < Number.POSITIVE_INFINITY ? bestOffset : Math.max(minOffsetM, fallbackOffset);
}

function isBusRoute(value: BusRoute | Stop[]): value is BusRoute {
  return !Array.isArray(value);
}

/**
 * Builds a precomputed directional polyline from road-following shape vertices
 * (for a full BusRoute) or from ordered stops (backward-compatible signature).
 */
export function buildDirectionalPath(
  routeOrStops: BusRoute | Stop[],
  direction: BusDirection,
): DirectionalPath {
  let orderedStops: Stop[];
  let rawPoints: PathPoint[];

  if (isBusRoute(routeOrStops)) {
    const dir = routeOrStops.directions[direction];
    orderedStops = [...dir.stops].sort((a, b) => a.order - b.order);
    if (dir.shape && dir.shape.length >= 2) {
      const shapePoints = dir.shape.map(([lat, lng]) => ({ lat, lng }));
      rawPoints = shapePoints.length > 150 ? simplifyPolyline(shapePoints, 8) : shapePoints;
    } else {
      rawPoints = orderedStops.map((s) => ({ lat: s.lat, lng: s.lng }));
    }
  } else {
    orderedStops = [...routeOrStops].sort((a, b) => a.order - b.order);
    if (direction === 'inbound') orderedStops.reverse();
    rawPoints = orderedStops.map((s) => ({ lat: s.lat, lng: s.lng }));
  }

  if (rawPoints.length === 1) {
    rawPoints = [rawPoints[0], rawPoints[0]];
  }

  const cumulative: number[] = [0];
  const segmentBearings: number[] = [];
  for (let i = 1; i < rawPoints.length; i++) {
    cumulative.push(cumulative[i - 1] + haversineMeters(rawPoints[i - 1], rawPoints[i]));
    segmentBearings.push(bearingDeg(rawPoints[i - 1], rawPoints[i]));
  }

  const cosLatRef =
    rawPoints.length > 0 ? Math.cos((rawPoints[0].lat * Math.PI) / 180) : Math.cos((9.01 * Math.PI) / 180);

  let prevOffsetM = 0;
  const stopsWithOffset = orderedStops.map((s) => {
    const offsetM = isBusRoute(routeOrStops)
      ? projectStopOffsetM(s, rawPoints, cumulative, cosLatRef, prevOffsetM)
      : prevOffsetM === 0 && s === orderedStops[0]
        ? 0
        : projectStopOffsetM(s, rawPoints, cumulative, cosLatRef, prevOffsetM);
    prevOffsetM = offsetM;
    return { ...s, offsetM };
  });

  return {
    points: rawPoints,
    cumulative,
    total: cumulative[cumulative.length - 1] ?? 0,
    segmentBearings,
    cosLatRef,
    stops: stopsWithOffset,
  };
}

/** GPS point that is `distanceM` meters along the directional path. */
export function pointAt(path: DirectionalPath, distanceM: number): PathPoint {
  if (path.points.length === 0) return { lat: 9.0105, lng: 38.7615 };
  if (path.points.length === 1 || path.total === 0) return path.points[0];

  const d = Math.min(Math.max(distanceM, 0), path.total);
  let i = 1;
  while (i < path.cumulative.length - 1 && path.cumulative[i] < d) i++;

  const segStart = path.cumulative[i - 1];
  const segLen = path.cumulative[i] - segStart;
  const t = segLen === 0 ? 0 : (d - segStart) / segLen;
  const a = path.points[i - 1];
  const b = path.points[i];
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

/** Segment heading (degrees 0..360) at `distanceM` meters along the path. */
export function headingAt(path: DirectionalPath, distanceM: number): number | null {
  if (path.segmentBearings.length === 0) return null;
  const d = Math.min(Math.max(distanceM, 0), path.total);
  let i = 1;
  while (i < path.cumulative.length - 1 && path.cumulative[i] < d) i++;
  return path.segmentBearings[Math.max(0, Math.min(path.segmentBearings.length - 1, i - 1))] ?? null;
}

/** Extracts `[lat, lng][]` polyline slice between two offsets along a directional path. */
export function slicePathShape(
  path: DirectionalPath,
  fromOffsetM: number,
  toOffsetM: number,
): [number, number][] {
  if (path.points.length === 0) return [];
  const startM = Math.max(0, Math.min(fromOffsetM, toOffsetM));
  const endM = Math.min(path.total, Math.max(fromOffsetM, toOffsetM));
  const startPt = pointAt(path, startM);
  const endPt = pointAt(path, endM);
  const result: [number, number][] = [[startPt.lat, startPt.lng]];

  for (let i = 0; i < path.points.length; i++) {
    const c = path.cumulative[i];
    if (c > startM + 1 && c < endM - 1) {
      result.push([path.points[i].lat, path.points[i].lng]);
    }
  }
  result.push([endPt.lat, endPt.lng]);
  return result;
}
