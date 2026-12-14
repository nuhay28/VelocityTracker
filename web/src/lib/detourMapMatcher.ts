import type { LngLat, RawGpsFix, RoutePolylineIndex } from './yangoRoadTracker.ts';

export type HmmProvider = 'osrm' | 'valhalla';
export type TrackingMode = 'corridor' | 'detour';

export interface DetourMatcherConfig {
  provider?: HmmProvider;
  /** Defaults to public OSRM for dev; point to self-hosted OSRM/Valhalla in production */
  baseUrl?: string;
  offRouteThresholdM?: number;
  rejoinThresholdM?: number;
  consecutiveOffRouteToTrigger?: number;
  consecutiveOnRouteToRejoin?: number;
  windowSize?: number;
  /** Injectable fetch for unit testing */
  fetchImpl?: typeof fetch;
}

export interface DetourStateUpdate {
  mode: TrackingMode;
  event: 'NONE' | 'DETOUR_STARTED' | 'DETOUR_UPDATED' | 'DETOUR_CLEARED';
  snappedCoord: LngLat;
  detourGeometry?: LngLat[];
  lateralErrorM: number;
  confidence?: number;
}

/**
 * Decodes Valhalla's 6-digit precision encoded polyline with zero external dependencies.
 */
export function decodePolyline6(encoded: string): LngLat[] {
  const coords: LngLat[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    result = 0;
    shift = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    coords.push([lon / 1e6, lat / 1e6]);
  }
  return coords;
}

export class OffRouteDetourMatcher {
  private readonly scheduledPolyline: RoutePolylineIndex;
  private mode: TrackingMode = 'corridor';
  private consecutiveOffRoute = 0;
  private consecutiveOnRoute = 0;
  private readonly rawWindow: Array<RawGpsFix & { accuracyM?: number }> = [];

  private readonly provider: HmmProvider;
  private readonly baseUrl: string;
  private readonly offRouteThresholdM: number;
  private readonly rejoinThresholdM: number;
  private readonly triggerCount: number;
  private readonly rejoinCount: number;
  private readonly windowSize: number;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private consecutiveFailures = 0;
  private circuitOpenUntilMs = 0;

  constructor(scheduledPolyline: RoutePolylineIndex, config: DetourMatcherConfig = {}) {
    this.scheduledPolyline = scheduledPolyline;
    this.provider = config.provider ?? 'osrm';
    this.baseUrl = (
      config.baseUrl ??
      (this.provider === 'valhalla'
        ? 'https://valhalla1.openstreetmap.de'
        : 'https://router.project-osrm.org')
    ).replace(/\/$/, '');
    this.offRouteThresholdM = config.offRouteThresholdM ?? 85;
    this.rejoinThresholdM = config.rejoinThresholdM ?? 45;
    this.triggerCount = config.consecutiveOffRouteToTrigger ?? 3;
    this.rejoinCount = config.consecutiveOnRouteToRejoin ?? 2;
    this.windowSize = config.windowSize ?? 8;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.requestTimeoutMs = 2500;
  }

  public getMode(): TrackingMode {
    return this.mode;
  }

  public reset(): void {
    this.mode = 'corridor';
    this.consecutiveOffRoute = 0;
    this.consecutiveOnRoute = 0;
    this.consecutiveFailures = 0;
    this.circuitOpenUntilMs = 0;
    this.rawWindow.length = 0;
  }

  public async processFix(
    fix: RawGpsFix & { accuracyM?: number },
  ): Promise<DetourStateUpdate> {
    this.rawWindow.push(fix);
    if (this.rawWindow.length > this.windowSize) {
      this.rawWindow.shift();
    }

    const proj = this.scheduledPolyline.projectOntoWindow(fix.lon, fix.lat);
    const errM = proj.lateralErrorM;

    if (this.mode === 'corridor') {
      if (errM > this.offRouteThresholdM) {
        this.consecutiveOffRoute += 1;
      } else {
        this.consecutiveOffRoute = 0;
      }

      if (this.consecutiveOffRoute < this.triggerCount) {
        return {
          mode: 'corridor',
          event: 'NONE',
          snappedCoord: proj.snapped,
          lateralErrorM: errM,
        };
      }

      // 3+ consecutive off-route fixes -> switch to HMM detour tracking
      this.mode = 'detour';
      this.consecutiveOnRoute = 0;
      const matched = await this.matchDetourWindow();
      return {
        mode: 'detour',
        event: 'DETOUR_STARTED',
        snappedCoord: matched.snappedCoord,
        detourGeometry: matched.geometry,
        lateralErrorM: errM,
        confidence: matched.confidence,
      };
    }

    // Currently in detour mode -> check if bus has cleanly rejoined its scheduled corridor
    if (errM <= this.rejoinThresholdM) {
      this.consecutiveOnRoute += 1;
      if (this.consecutiveOnRoute >= this.rejoinCount) {
        this.mode = 'corridor';
        this.consecutiveOffRoute = 0;
        this.consecutiveOnRoute = 0;
        return {
          mode: 'corridor',
          event: 'DETOUR_CLEARED',
          snappedCoord: proj.snapped,
          lateralErrorM: errM,
        };
      }
    } else {
      this.consecutiveOnRoute = 0;
    }

    const matched = await this.matchDetourWindow();
    return {
      mode: 'detour',
      event: 'DETOUR_UPDATED',
      snappedCoord: matched.snappedCoord,
      detourGeometry: matched.geometry,
      lateralErrorM: errM,
      confidence: matched.confidence,
    };
  }

  private async matchDetourWindow(): Promise<{
    snappedCoord: LngLat;
    geometry: LngLat[];
    confidence: number;
  }> {
    const latest = this.rawWindow[this.rawWindow.length - 1];
    const fallback: { snappedCoord: LngLat; geometry: LngLat[]; confidence: number } = {
      snappedCoord: [latest.lon, latest.lat],
      geometry: this.rawWindow.map((p) => [p.lon, p.lat]),
      confidence: 0,
    };

    if (this.rawWindow.length < 2) return fallback;
    const nowMs = Date.now();
    if (nowMs < this.circuitOpenUntilMs) return fallback;

    try {
      const matched =
        this.provider === 'valhalla'
          ? await this.matchWithValhalla(fallback)
          : await this.matchWithOsrm(fallback);
      if (matched.confidence > 0) {
        this.consecutiveFailures = 0;
        this.circuitOpenUntilMs = 0;
      }
      return matched;
    } catch {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= 3) {
        this.circuitOpenUntilMs = Date.now() + 30_000;
      }
      return fallback;
    }
  }

  private async matchWithOsrm(fallback: {
    snappedCoord: LngLat;
    geometry: LngLat[];
    confidence: number;
  }) {
    const coordsStr = this.rawWindow.map((p) => `${p.lon},${p.lat}`).join(';');
    const timestampsStr = this.rawWindow.map((p) => Math.floor(p.timestampMs / 1000)).join(';');
    const radiusesStr = this.rawWindow
      .map((p) => Math.min(50, Math.max(15, Math.round(p.accuracyM ?? 25))))
      .join(';');

    const url =
      `${this.baseUrl}/match/v1/driving/${coordsStr}` +
      `?geometries=geojson&overview=full&tidy=true&timestamps=${timestampsStr}&radiuses=${radiusesStr}`;

    const res = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`OSRM HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      code?: string;
      matchings?: Array<{
        confidence?: number;
        geometry?: { coordinates?: LngLat[] };
      }>;
    };

    const best = data.matchings?.[data.matchings.length - 1];
    const coords = best?.geometry?.coordinates;
    if (data.code !== 'Ok' || !coords || coords.length < 2) return fallback;

    return {
      snappedCoord: coords[coords.length - 1],
      geometry: coords,
      confidence: best.confidence ?? 0.5,
    };
  }

  private async matchWithValhalla(fallback: {
    snappedCoord: LngLat;
    geometry: LngLat[];
    confidence: number;
  }) {
    const body = {
      shape: this.rawWindow.map((p) => ({
        lat: p.lat,
        lon: p.lon,
        time: Math.floor(p.timestampMs / 1000),
        radius: Math.min(50, Math.max(15, Math.round(p.accuracyM ?? 25))),
      })),
      costing: 'bus',
      shape_match: 'map_snap',
    };

    const res = await this.fetchImpl(`${this.baseUrl}/trace_route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Valhalla HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      trip?: { legs?: Array<{ shape?: string }> };
    };
    const encoded = data.trip?.legs?.[0]?.shape;
    if (!encoded) return fallback;

    const coords = decodePolyline6(encoded);
    if (coords.length < 2) return fallback;

    return {
      snappedCoord: coords[coords.length - 1],
      geometry: coords,
      confidence: 0.85,
    };
  }
}
