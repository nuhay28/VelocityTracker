export type LngLat = [number, number]; // [lon, lat]

export interface RawGpsFix {
  lat: number;
  lon: number;
  speedKmh?: number;
  headingDeg?: number;
  timestampMs: number;
}

export interface MatchedSample {
  timestampMs: number;
  distAlongRouteM: number;
  speedMps: number;
  lateralErrorM: number;
  offRoute: boolean;
  rawLat: number;
  rawLon: number;
}

export interface InterpolatedPose {
  lon: number;
  lat: number;
  bearingDeg: number;
  distAlongRouteM: number;
  progress: number; // 0.0 -> 1.0
  speedKmh: number;
  offRoute: boolean;
  mode: 'buffered' | 'dead_reckoning' | 'stopped';
  lateralErrorM: number;
}

const EARTH_RADIUS_M = 6_371_000;

export function haversineM(a: LngLat, b: LngLat): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function computeBearingDeg(from: LngLat, to: LngLat): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const lat1 = toRad(from[1]);
  const lat2 = toRad(to[1]);
  const dLon = toRad(to[0] - from[0]);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function lerpBearingDeg(fromDeg: number, toDeg: number, alpha: number): number {
  const delta = ((toDeg - fromDeg + 540) % 360) - 180;
  return (fromDeg + delta * alpha + 360) % 360;
}

/**
 * Precomputed road polyline supporting O(log N) distance sampling and
 * corridor-constrained GPS projection.
 */
export class RoutePolylineIndex {
  public readonly coords: LngLat[];
  public readonly cumDistM: number[];
  public readonly totalLengthM: number;

  constructor(coordinates: LngLat[]) {
    if (coordinates.length < 2) {
      throw new Error('RoutePolylineIndex requires at least 2 coordinates');
    }
    this.coords = coordinates;
    this.cumDistM = [0];
    let acc = 0;
    for (let i = 1; i < coordinates.length; i++) {
      acc += haversineM(coordinates[i - 1], coordinates[i]);
      this.cumDistM.push(acc);
    }
    this.totalLengthM = acc;
  }

  /**
   * Projects a raw GPS point onto the closest road segment within [minDistM, maxDistM].
   * Constraining the window prevents snapping onto parallel lanes or opposite loops.
   */
  public projectOntoWindow(
    lon: number,
    lat: number,
    minDistM = 0,
    maxDistM = this.totalLengthM,
  ): { distAlongRouteM: number; lateralErrorM: number; snapped: LngLat } {
    const cosLat = Math.cos((lat * Math.PI) / 180);
    const kx = 111_320 * cosLat;
    const ky = 111_320;

    let bestErrSq = Infinity;
    let bestDistM = Math.max(0, minDistM);
    let bestSnapped: LngLat = this.coords[0];

    for (let i = 0; i < this.coords.length - 1; i++) {
      const segStartM = this.cumDistM[i];
      const segEndM = this.cumDistM[i + 1];
      if (segEndM < minDistM || segStartM > maxDistM) continue;

      const a = this.coords[i];
      const b = this.coords[i + 1];
      const ax = (a[0] - lon) * kx;
      const ay = (a[1] - lat) * ky;
      const bx = (b[0] - lon) * kx;
      const by = (b[1] - lat) * ky;

      const abx = bx - ax;
      const aby = by - ay;
      const abLenSq = abx * abx + aby * aby;
      let t = abLenSq > 1e-6 ? -(ax * abx + ay * aby) / abLenSq : 0;
      t = Math.max(0, Math.min(1, t));

      const px = ax + t * abx;
      const py = ay + t * aby;
      const errSq = px * px + py * py;

      if (errSq < bestErrSq) {
        bestErrSq = errSq;
        bestDistM = segStartM + t * (segEndM - segStartM);
        bestSnapped = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      }
    }

    return {
      distAlongRouteM: Math.max(0, Math.min(this.totalLengthM, bestDistM)),
      lateralErrorM: Number.isFinite(bestErrSq) ? Math.sqrt(bestErrSq) : 0,
      snapped: bestSnapped,
    };
  }

  /**
   * Samples exact [lon, lat] and smooth look-ahead road bearing at distance `distM`.
   */
  public sampleAtDistance(distM: number, lookAheadM = 15): { coord: LngLat; bearingDeg: number } {
    const clamped = Math.max(0, Math.min(this.totalLengthM, distM));
    const coord = this.pointAt(clamped);
    const ahead = this.pointAt(Math.min(this.totalLengthM, clamped + lookAheadM));
    const behind = this.pointAt(Math.max(0, clamped - lookAheadM));

    const bearingDeg =
      haversineM(coord, ahead) > 1.0
        ? computeBearingDeg(coord, ahead)
        : computeBearingDeg(behind, coord);

    return { coord, bearingDeg };
  }

  /**
   * Splits the route polyline at `distM` into completed and remaining GeoJSON coordinates.
   */
  public sliceAtDistance(distM: number): { completed: LngLat[]; remaining: LngLat[] } {
    const clamped = Math.max(0, Math.min(this.totalLengthM, distM));
    const splitPt = this.pointAt(clamped);
    const completed: LngLat[] = [];
    const remaining: LngLat[] = [splitPt];

    for (let i = 0; i < this.coords.length; i++) {
      if (this.cumDistM[i] < clamped) {
        completed.push(this.coords[i]);
      } else if (this.cumDistM[i] > clamped) {
        remaining.push(this.coords[i]);
      }
    }
    completed.push(splitPt);
    return {
      completed: completed.length >= 2 ? completed : [this.coords[0], splitPt],
      remaining:
        remaining.length >= 2 ? remaining : [splitPt, this.coords[this.coords.length - 1]],
    };
  }

  public pointAt(distM: number): LngLat {
    if (distM <= 0) return this.coords[0];
    if (distM >= this.totalLengthM) return this.coords[this.coords.length - 1];

    let lo = 0;
    let hi = this.cumDistM.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cumDistM[mid] <= distM) lo = mid;
      else hi = mid;
    }

    const segLen = this.cumDistM[hi] - this.cumDistM[lo];
    const frac = segLen > 1e-6 ? (distM - this.cumDistM[lo]) / segLen : 0;
    const a = this.coords[lo];
    const b = this.coords[hi];
    return [a[0] + frac * (b[0] - a[0]), a[1] + frac * (b[1] - a[1])];
  }
}

/**
 * Yango-style vehicle motion tracker for a single bus on a route polyline.
 */
export class YangoVehicleTracker {
  public readonly polyline: RoutePolylineIndex;
  private readonly options: {
    playbackDelayMs?: number;
    offRouteThresholdM?: number;
    maxBackwardToleranceM?: number;
    maxDeadReckonSec?: number;
    maxPlausibleSpeedMps?: number;
  };
  private readonly buffer: MatchedSample[] = [];
  private smoothedBearingDeg: number | null = null;
  private filteredSpeedMps = 0;

  constructor(
    polyline: RoutePolylineIndex,
    options: {
      playbackDelayMs?: number;
      offRouteThresholdM?: number;
      maxBackwardToleranceM?: number;
      maxDeadReckonSec?: number;
      maxPlausibleSpeedMps?: number;
    } = {},
  ) {
    this.polyline = polyline;
    this.options = options;
  }

  public pushGpsFix(fix: RawGpsFix): MatchedSample {
    const offRouteLimit = this.options.offRouteThresholdM ?? 85;
    const backwardTol = this.options.maxBackwardToleranceM ?? 25;
    const prev = this.buffer[this.buffer.length - 1];

    let minDist = 0;
    let maxDist = this.polyline.totalLengthM;

    const speedCap = this.options.maxPlausibleSpeedMps ?? 28;
    if (prev) {
      const dtSec = Math.max(0.5, (fix.timestampMs - prev.timestampMs) / 1000);
      const maxAdvance = Math.max(120, dtSec * speedCap);
      minDist = Math.max(0, prev.distAlongRouteM - backwardTol);
      maxDist = Math.min(this.polyline.totalLengthM, prev.distAlongRouteM + maxAdvance);
    }

    const proj = this.polyline.projectOntoWindow(fix.lon, fix.lat, minDist, maxDist);
    const offRoute = proj.lateralErrorM > offRouteLimit;

    // Enforce monotonic forward travel unless genuinely far off-route
    let finalDistM = proj.distAlongRouteM;
    if (prev && !offRoute && finalDistM < prev.distAlongRouteM) {
      finalDistM = prev.distAlongRouteM;
    }

    let rawSpeedMps = fix.speedKmh !== undefined ? fix.speedKmh / 3.6 : this.filteredSpeedMps;
    if (prev && fix.timestampMs > prev.timestampMs) {
      const dtSec = (fix.timestampMs - prev.timestampMs) / 1000;
      const derivedSpeed = Math.max(0, (finalDistM - prev.distAlongRouteM) / dtSec);
      rawSpeedMps =
        fix.speedKmh !== undefined ? 0.5 * rawSpeedMps + 0.5 * derivedSpeed : derivedSpeed;
    }
    this.filteredSpeedMps = 0.65 * rawSpeedMps + 0.35 * this.filteredSpeedMps;

    const sample: MatchedSample = {
      timestampMs: fix.timestampMs,
      distAlongRouteM: finalDistM,
      speedMps: Math.max(0, Math.min(speedCap, this.filteredSpeedMps)),
      lateralErrorM: proj.lateralErrorM,
      offRoute,
      rawLat: fix.lat,
      rawLon: fix.lon,
    };

    this.buffer.push(sample);
    if (this.buffer.length > 20) this.buffer.shift();
    return sample;
  }

  public getLatestSample(): MatchedSample | null {
    return this.buffer.length > 0 ? this.buffer[this.buffer.length - 1] : null;
  }

  /**
   * Call inside requestAnimationFrame(nowMs) for 60fps road-locked rendering.
   */
  public getPoseAt(nowMs: number): InterpolatedPose | null {
    if (this.buffer.length === 0) return null;

    const delayMs = this.options.playbackDelayMs ?? 3500;
    const maxDeadReckonSec = this.options.maxDeadReckonSec ?? 5.0;
    const renderTs = nowMs - delayMs;

    const first = this.buffer[0];
    const latest = this.buffer[this.buffer.length - 1];

    let distM = latest.distAlongRouteM;
    let speedMps = latest.speedMps;
    let mode: InterpolatedPose['mode'] = 'buffered';

    if (renderTs <= first.timestampMs) {
      distM = first.distAlongRouteM;
      speedMps = first.speedMps;
      mode = speedMps < 0.3 ? 'stopped' : 'buffered';
    } else if (renderTs <= latest.timestampMs) {
      let a = first;
      let b = latest;
      for (let i = 0; i < this.buffer.length - 1; i++) {
        if (this.buffer[i].timestampMs <= renderTs && renderTs <= this.buffer[i + 1].timestampMs) {
          a = this.buffer[i];
          b = this.buffer[i + 1];
          break;
        }
      }
      const span = Math.max(1, b.timestampMs - a.timestampMs);
      const frac = Math.max(0, Math.min(1, (renderTs - a.timestampMs) / span));
      distM = a.distAlongRouteM + frac * (b.distAlongRouteM - a.distAlongRouteM);
      speedMps = a.speedMps + frac * (b.speedMps - a.speedMps);
      mode = speedMps < 0.3 ? 'stopped' : 'buffered';
    } else {
      const overrunSec = Math.min(maxDeadReckonSec, (renderTs - latest.timestampMs) / 1000);
      const tau = 2.5;
      const coastDistM = latest.speedMps * tau * (1 - Math.exp(-overrunSec / tau));
      distM = Math.min(this.polyline.totalLengthM, latest.distAlongRouteM + coastDistM);
      speedMps = latest.speedMps * Math.exp(-overrunSec / tau);
      mode = speedMps < 0.3 ? 'stopped' : 'dead_reckoning';
    }

    const { coord, bearingDeg } = this.polyline.sampleAtDistance(distM, 15);
    this.smoothedBearingDeg =
      this.smoothedBearingDeg === null
        ? bearingDeg
        : lerpBearingDeg(this.smoothedBearingDeg, bearingDeg, 0.14);

    return {
      lon: coord[0],
      lat: coord[1],
      bearingDeg: this.smoothedBearingDeg,
      distAlongRouteM: distM,
      progress: this.polyline.totalLengthM > 0 ? distM / this.polyline.totalLengthM : 0,
      speedKmh: Number((speedMps * 3.6).toFixed(1)),
      offRoute: latest.offRoute,
      mode,
      lateralErrorM: Number(latest.lateralErrorM.toFixed(1)),
    };
  }
}
