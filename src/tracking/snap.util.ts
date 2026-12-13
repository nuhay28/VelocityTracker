import { haversineMeters, PathPoint } from '../common/utils/geo.util.js';
import type { DirectionalPath } from './path.util.js';
import type { GeofenceStatus, NextStopInfo } from './telemetry.interface.js';

const K_LAT = 111_195;

export interface SnapOptions {
  headingDeg?: number | null;
  lastSegIdx?: number;
  expectedProgressM?: number;
}

export interface SnapResult {
  segIdx: number;
  progressM: number;
  offRouteMeters: number;
  snappedPoint: PathPoint;
  segmentBearingDeg: number;
  headingDeltaDeg: number | null;
}

export function headingDeltaDeg(aDeg: number, bDeg: number): number {
  return Math.abs(((aDeg - bDeg + 540) % 360) - 180);
}

function scanRange(
  path: DirectionalPath,
  point: PathPoint,
  startIdx: number,
  endIdx: number,
  options: SnapOptions,
): SnapResult {
  let bestScore = Number.POSITIVE_INFINITY;
  let bestResult: SnapResult | null = null;

  for (let i = startIdx; i <= endIdx; i++) {
    const a = path.points[i];
    const b = path.points[i + 1];
    const kLng = K_LAT * Math.cos((a.lat * Math.PI) / 180);
    const abx = (b.lng - a.lng) * kLng;
    const aby = (b.lat - a.lat) * K_LAT;
    const apx = (point.lng - a.lng) * kLng;
    const apy = (point.lat - a.lat) * K_LAT;
    const lenSq = abx * abx + aby * aby;
    const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, (apx * abx + apy * aby) / lenSq));
    const offRouteMeters = Math.hypot(apx - t * abx, apy - t * aby);
    const segLen = path.cumulative[i + 1] - path.cumulative[i];
    const progressM = path.cumulative[i] + t * segLen;
    const segBearing = path.segmentBearings[i] ?? 0;
    const deltaTheta =
      options.headingDeg !== undefined && options.headingDeg !== null
        ? headingDeltaDeg(options.headingDeg, segBearing)
        : null;

    const score =
      offRouteMeters +
      (deltaTheta !== null ? 0.8 * Math.max(0, deltaTheta - 45) : 0) +
      (options.expectedProgressM !== undefined
        ? 0.15 * Math.abs(progressM - options.expectedProgressM)
        : 0);

    if (score < bestScore) {
      bestScore = score;
      bestResult = {
        segIdx: i,
        progressM,
        offRouteMeters,
        snappedPoint: {
          lat: a.lat + (b.lat - a.lat) * t,
          lng: a.lng + (b.lng - a.lng) * t,
        },
        segmentBearingDeg: segBearing,
        headingDeltaDeg: deltaTheta,
      };
    }
  }

  return (
    bestResult ?? {
      segIdx: 0,
      progressM: 0,
      offRouteMeters: 0,
      snappedPoint: path.points[0] ?? point,
      segmentBearingDeg: 0,
      headingDeltaDeg: null,
    }
  );
}

/**
 * Projects a raw GPS coordinate onto the precomputed DirectionalPath using
 * O(1) amortized window search and heading-disambiguated scoring.
 */
export function snapToPath(
  path: DirectionalPath,
  point: PathPoint,
  options: SnapOptions = {},
): SnapResult {
  const maxSegIdx = path.points.length - 2;
  if (maxSegIdx < 0) {
    return {
      segIdx: 0,
      progressM: 0,
      offRouteMeters: 0,
      snappedPoint: point,
      segmentBearingDeg: 0,
      headingDeltaDeg: null,
    };
  }

  if (options.lastSegIdx !== undefined) {
    const lo = Math.max(0, options.lastSegIdx - 3);
    const hi = Math.min(maxSegIdx, options.lastSegIdx + 8);
    const windowed = scanRange(path, point, lo, hi, options);
    if (windowed.offRouteMeters <= 80) {
      return windowed;
    }
  }

  return scanRange(path, point, 0, maxSegIdx, options);
}

/** Computes ETA seconds including intermediate stop dwell penalties. */
export function computeEtaSeconds(
  path: DirectionalPath,
  progressM: number,
  targetOffsetM: number,
  effectiveSpeedMps: number,
  stopDwellSeconds = 20,
): number {
  const distanceM = Math.max(0, targetOffsetM - progressM);
  const speed = Math.max(effectiveSpeedMps, 2.5);
  let intermediateStops = 0;
  for (const s of path.stops) {
    if (s.offsetM > progressM + 60 && s.offsetM < targetOffsetM - 30) {
      intermediateStops++;
    }
  }
  return Math.round(distanceM / speed + intermediateStops * stopDwellSeconds);
}

export interface GeofenceClassification {
  geofenceStatus: GeofenceStatus;
  nextStop: NextStopInfo | null;
}

/** Classifies upcoming stop and geofence status (`AT_STOP`, `APPROACHING`, `EN_ROUTE`). */
export function classifyNextStop(
  path: DirectionalPath,
  progressM: number,
  busPoint: PathPoint,
  effectiveSpeedMps: number,
): GeofenceClassification {
  if (path.stops.length === 0) {
    return { geofenceStatus: 'EN_ROUTE', nextStop: null };
  }

  const upcoming =
    path.stops.find((s) => s.offsetM >= progressM - 40) ??
    path.stops[path.stops.length - 1];

  const straightM = haversineMeters(busPoint, upcoming);
  const pathDistM = Math.max(0, upcoming.offsetM - progressM);
  const distanceMeters = Math.round(pathDistM);

  const atStop = straightM <= 60 || Math.abs(upcoming.offsetM - progressM) <= 60;
  if (atStop) {
    return {
      geofenceStatus: 'AT_STOP',
      nextStop: {
        id: upcoming.id,
        name: upcoming.name,
        distanceMeters: Math.round(Math.min(straightM, pathDistM)),
        etaSeconds: 0,
      },
    };
  }

  const etaSeconds = Math.round(pathDistM / Math.max(effectiveSpeedMps, 2.5));
  const geofenceStatus: GeofenceStatus =
    pathDistM <= 350 || etaSeconds <= 90 ? 'APPROACHING' : 'EN_ROUTE';

  return {
    geofenceStatus,
    nextStop: {
      id: upcoming.id,
      name: upcoming.name,
      distanceMeters,
      etaSeconds,
    },
  };
}
