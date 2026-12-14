import { Injectable, Logger, Optional } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { haversineMeters } from '../common/utils/geo.util.js';
import type { CrowdLevel, EtaModelKind } from './ml.interface.js';

interface RawCorridorSegmentJson {
  segment_id: string;
  from_stop_id: string;
  to_stop_id: string;
  from_name: string;
  to_name: string;
  distance_m: number;
  geometry?: {
    type: string;
    coordinates?: number[][];
  };
}

interface IndexedSidecarSegment {
  segmentId: string;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  distanceMeters: number;
}

export interface SidecarObservationPayload {
  segmentId?: string;
  fromStop?: { id: string; lat: number; lng: number };
  toStop?: { id: string; lat: number; lng: number };
  busNumber: string;
  departedAtIso: string;
  arrivedAtIso: string;
  travelTimeSec: number;
  dwellTimeSec: number;
  crowdLevel?: CrowdLevel | 'full';
  upstreamRatio?: number;
  isHoliday?: boolean;
}

export interface SidecarRouteEtaInput {
  links: Array<{
    segmentId?: string;
    from: { id: string; lat: number; lng: number };
    to: { id: string; lat: number; lng: number };
  }>;
  currentSegmentProgress?: number;
  departureIso?: string;
  crowdLevel?: CrowdLevel | 'full';
  upstreamRatio?: number;
  isHoliday?: boolean;
}

export interface SidecarRouteEtaResult {
  totalEtaSec: number;
  etaModel: EtaModelKind;
  predictionSource: string;
  matchedByLinkIndex: Map<
    number,
    {
      segmentId: string;
      segmentTravelSec: number;
      predictedDwellSec: number;
      timeSlot15Min: number;
      predictionSource: string;
      etaModel: EtaModelKind;
    }
  >;
  stops: Array<{
    segmentId: string;
    toStopId: string;
    toStopName: string;
    segmentTravelSec: number;
    predictedDwellSec: number;
    etaSecFromNow: number;
    etaIso: string;
    timeSlot15Min: number;
    predictionSource: string;
  }>;
}

const DEFAULT_ML_SIDECAR_URL = 'http://localhost:8001';
const MATCH_RADIUS_M = 160;
const REQUEST_TIMEOUT_MS = 1200;
const UNREACHABLE_BACKOFF_MS = 15_000;

function mapCrowdToSidecar(crowd?: CrowdLevel | 'full'): 'low' | 'medium' | 'full' {
  if (crowd === 'full' || crowd === 'high') return 'full';
  if (crowd === 'low') return 'low';
  return 'medium';
}

function loadIndexedSegments(jsonPath?: string): {
  list: IndexedSidecarSegment[];
  byId: Map<string, IndexedSidecarSegment>;
} {
  const candidates = jsonPath
    ? [jsonPath]
    : [
        join(process.cwd(), 'data', 'processed', 'corridor_segments.json'),
        join(import.meta.dirname, '..', '..', 'data', 'processed', 'corridor_segments.json'),
      ];
  const resolved = candidates.find((p) => existsSync(p));
  if (!resolved) {
    return { list: [], byId: new Map() };
  }

  try {
    const raw = JSON.parse(readFileSync(resolved, 'utf-8')) as RawCorridorSegmentJson[];
    const list: IndexedSidecarSegment[] = [];
    const byId = new Map<string, IndexedSidecarSegment>();

    for (const seg of raw) {
      const coords = seg.geometry?.coordinates;
      if (!seg.segment_id || !Array.isArray(coords) || coords.length < 2) continue;
      const [fromLng, fromLat] = coords[0];
      const [toLng, toLat] = coords[coords.length - 1];
      if (!Number.isFinite(fromLat) || !Number.isFinite(fromLng) || !Number.isFinite(toLat) || !Number.isFinite(toLng)) {
        continue;
      }
      const entry: IndexedSidecarSegment = {
        segmentId: seg.segment_id,
        fromLat,
        fromLng,
        toLat,
        toLng,
        distanceMeters: Number(seg.distance_m) || 0,
      };
      list.push(entry);
      byId.set(entry.segmentId, entry);
    }

    return { list, byId };
  } catch {
    return { list: [], byId: new Map() };
  }
}

export class MlSidecarClient {
  private readonly logger = new Logger(MlSidecarClient.name);
  private readonly baseUrl: string;
  private readonly internalToken: string;
  private readonly disabled: boolean;
  private readonly segments: IndexedSidecarSegment[];
  private readonly segmentsById: Map<string, IndexedSidecarSegment>;
  private readonly pairCache = new Map<string, string | null>();
  private unreachableUntilMs = 0;

  constructor(options?: { baseUrl?: string; segmentsJsonPath?: string; enabled?: boolean }) {
    this.baseUrl = (
      options?.baseUrl ??
      process.env.ML_SIDECAR_URL ??
      DEFAULT_ML_SIDECAR_URL
    ).replace(/\/+$/, '');
    this.internalToken = process.env.ML_SIDECAR_TOKEN?.trim() ?? '';
    const isTestEnv = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    this.disabled =
      options?.enabled !== undefined ? !options.enabled : isTestEnv && !process.env.ML_SIDECAR_URL;

    const loaded = loadIndexedSegments(options?.segmentsJsonPath);
    this.segments = loaded.list;
    this.segmentsById = loaded.byId;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.internalToken) {
      headers['X-Internal-ML-Token'] = this.internalToken;
    }
    return headers;
  }

  getIndexedCount(): number {
    return this.segments.length;
  }

  resolveSegmentId(
    explicitId: string | undefined,
    fromStop?: { id: string; lat: number; lng: number },
    toStop?: { id: string; lat: number; lng: number },
  ): string | null {
    if (explicitId && this.segmentsById.has(explicitId)) {
      return explicitId;
    }
    if (!fromStop || !toStop || this.segments.length === 0) {
      return explicitId ?? null;
    }

    const cacheKey = `${fromStop.id}->${toStop.id}`;
    if (this.pairCache.has(cacheKey)) {
      return this.pairCache.get(cacheKey) ?? null;
    }

    let bestId: string | null = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const seg of this.segments) {
      const dFrom = haversineMeters(fromStop, { lat: seg.fromLat, lng: seg.fromLng });
      if (dFrom > MATCH_RADIUS_M) continue;
      const dTo = haversineMeters(toStop, { lat: seg.toLat, lng: seg.toLng });
      if (dTo > MATCH_RADIUS_M) continue;
      const score = dFrom + dTo;
      if (score < bestScore) {
        bestScore = score;
        bestId = seg.segmentId;
      }
    }

    this.pairCache.set(cacheKey, bestId);
    return bestId;
  }

  async recordObservation(payload: SidecarObservationPayload): Promise<boolean> {
    if (this.disabled || Date.now() < this.unreachableUntilMs) return false;
    const segmentId = this.resolveSegmentId(payload.segmentId, payload.fromStop, payload.toStop);
    if (!segmentId) return false;

    try {
      const res = await fetch(`${this.baseUrl}/api/ml/record-observation`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          segment_id: segmentId,
          bus_number: payload.busNumber,
          departed_at: payload.departedAtIso,
          arrived_at: payload.arrivedAtIso,
          travel_time_sec: Math.max(5, Math.min(3600, payload.travelTimeSec)),
          dwell_time_sec: Math.max(0, Math.min(600, payload.dwellTimeSec)),
          crowd_level: mapCrowdToSidecar(payload.crowdLevel),
          upstream_ratio: Math.max(0.5, Math.min(3.5, payload.upstreamRatio ?? 1.0)),
          is_holiday: Boolean(payload.isHoliday),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return res.ok;
    } catch {
      this.markUnreachable();
      return false;
    }
  }

  async predictRouteEta(input: SidecarRouteEtaInput): Promise<SidecarRouteEtaResult | null> {
    if (this.disabled || input.links.length === 0 || Date.now() < this.unreachableUntilMs) {
      return null;
    }

    const matchedLinks: Array<{ linkIndex: number; segmentId: string }> = [];
    for (let i = 0; i < input.links.length; i++) {
      const link = input.links[i];
      const segId = this.resolveSegmentId(link.segmentId, link.from, link.to);
      if (segId) {
        matchedLinks.push({ linkIndex: i, segmentId: segId });
      }
    }
    if (matchedLinks.length === 0) {
      return null;
    }

    try {
      const res = await fetch(`${this.baseUrl}/api/ml/predict-route-eta`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          remaining_segment_ids: matchedLinks.map((m) => m.segmentId),
          current_segment_progress: Math.max(0, Math.min(1, input.currentSegmentProgress ?? 0)),
          ...(input.departureIso ? { departure_iso: input.departureIso } : {}),
          crowd_level: mapCrowdToSidecar(input.crowdLevel),
          upstream_ratio: Math.max(0.5, Math.min(3.5, input.upstreamRatio ?? 1.0)),
          is_holiday: Boolean(input.isHoliday),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) return null;

      const data = (await res.json()) as {
        total_eta_sec: number;
        stops: Array<{
          segment_id: string;
          to_stop_id: string;
          to_stop_name: string;
          segment_travel_sec: number;
          predicted_dwell_sec: number;
          eta_sec_from_now: number;
          eta_iso: string;
          time_slot_15min: number;
          prediction_source: string;
        }>;
      };

      const toEtaModel = (src: string): EtaModelKind =>
        src === 'ml_hgbr' ? 'ml' : src === 'ewma_profile' ? 'ewma' : 'kinematic';

      const matchedByLinkIndex = new Map<
        number,
        {
          segmentId: string;
          segmentTravelSec: number;
          predictedDwellSec: number;
          timeSlot15Min: number;
          predictionSource: string;
          etaModel: EtaModelKind;
        }
      >();

      data.stops.forEach((s, idx) => {
        const meta = matchedLinks[idx];
        if (!meta) return;
        matchedByLinkIndex.set(meta.linkIndex, {
          segmentId: s.segment_id,
          segmentTravelSec: s.segment_travel_sec,
          predictedDwellSec: s.predicted_dwell_sec,
          timeSlot15Min: s.time_slot_15min,
          predictionSource: s.prediction_source,
          etaModel: toEtaModel(s.prediction_source),
        });
      });

      const firstSource = data.stops[0]?.prediction_source ?? 'ewma_profile';
      const etaModel = toEtaModel(firstSource);

      return {
        totalEtaSec: Number(data.total_eta_sec) || 0,
        etaModel,
        predictionSource: firstSource,
        matchedByLinkIndex,
        stops: data.stops.map((s) => ({
          segmentId: s.segment_id,
          toStopId: s.to_stop_id,
          toStopName: s.to_stop_name,
          segmentTravelSec: s.segment_travel_sec,
          predictedDwellSec: s.predicted_dwell_sec,
          etaSecFromNow: s.eta_sec_from_now,
          etaIso: s.eta_iso,
          timeSlot15Min: s.time_slot_15min,
          predictionSource: s.prediction_source,
        })),
      };
    } catch {
      this.markUnreachable();
      return null;
    }
  }

  private markUnreachable(): void {
    const now = Date.now();
    if (now >= this.unreachableUntilMs) {
      this.logger.debug(`FastAPI ML sidecar (${this.baseUrl}) unavailable; using in-process TS ML fallback.`);
    }
    this.unreachableUntilMs = now + UNREACHABLE_BACKOFF_MS;
  }
}

@Injectable()
export class MlSidecarBridge extends MlSidecarClient {
  constructor(@Optional() baseUrl?: string) {
    super(baseUrl ? { baseUrl } : undefined);
  }
}

export async function recordObservationToMlEngine(
  payload: SidecarObservationPayload,
  baseUrl?: string,
): Promise<boolean> {
  const client = new MlSidecarClient({ baseUrl, enabled: true });
  return client.recordObservation(payload);
}

export async function predictRouteEtaFromMlEngine(
  input: SidecarRouteEtaInput,
  baseUrl?: string,
): Promise<SidecarRouteEtaResult | null> {
  const client = new MlSidecarClient({ baseUrl, enabled: true });
  return client.predictRouteEta(input);
}
