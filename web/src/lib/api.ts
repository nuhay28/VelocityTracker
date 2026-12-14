import type {
  AddisDataset,
  ApiEnvelope,
  AssistantResponse,
  AuthSession,
  BleChallengeResponse,
  Bus,
  BusDirection,
  BusPosition,
  ComposeRoutePayload,
  ComposeRouteResponse,
  CongestionLevel,
  CorridorSegmentSummary,
  CrowdLevel,
  FleetHealthSnapshot,
  GraphStatsResponse,
  MlHeatmapResponse,
  MlHeatmapSlot,
  MlModelRun,
  MlPeakVsMiddaySample,
  MlStatusResponse,
  NearestBusResponse,
  PublicUser,
  RawApiRoute,
  ReportItem,
  ReportStatus,
  ReportType,
  Role,
  SignalQuality,
  TripItinerary,
} from '../types/transit';
import { apiUrl, isStaticVercelDeployment } from './env';
import { normalizeBusPosition, normalizeNearestResponse } from './geo';

const TOKEN_KEY = 'velocitytrack_jwt';
const USER_KEY = 'velocitytrack_user';

export class ApiError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function resolveMediaUrl(url: string | null | undefined): string | null {
  return url ? apiUrl(url) : null;
}

function normalizeUserMedia(user: PublicUser): PublicUser {
  return { ...user, avatarUrl: resolveMediaUrl(user.avatarUrl) };
}

function normalizeReportMedia(report: ReportItem): ReportItem {
  return { ...report, photoUrl: resolveMediaUrl(report.photoUrl) };
}

export function getStoredUser(): PublicUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    return normalizeUserMedia(JSON.parse(raw) as PublicUser);
  } catch {
    return null;
  }
}

export function saveAuthSession(session: AuthSession): void {
  localStorage.setItem(TOKEN_KEY, session.accessToken);
  localStorage.setItem(USER_KEY, JSON.stringify(normalizeUserMedia(session.user)));
}

export function saveStoredUser(user: PublicUser): void {
  localStorage.setItem(USER_KEY, JSON.stringify(normalizeUserMedia(user)));
}

export function clearAuthSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (isStaticVercelDeployment()) {
    throw new ApiError(503, 'Backend API URL is not configured for static preview');
  }

  const token = getStoredToken();
  const headers = new Headers(init.headers);

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(init.body instanceof FormData) && init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(apiUrl(path), { ...init, headers });
  const text = await res.text();
  let parsed: ApiEnvelope<T> | Record<string, unknown> | null = null;
  let invalidJson = false;
  try {
    parsed = text ? (JSON.parse(text) as ApiEnvelope<T>) : null;
  } catch {
    parsed = null;
    invalidJson = text.trim().length > 0;
  }

  if (!res.ok) {
    const errObj = parsed as { message?: string | string[] } | null;
    const msg = Array.isArray(errObj?.message)
      ? errObj.message.join(', ')
      : errObj?.message || res.statusText || 'Request failed';
    throw new ApiError(res.status, msg);
  }

  if (invalidJson) {
    throw new ApiError(502, 'Unexpected non-JSON response from API');
  }

  if (parsed && typeof parsed === 'object' && 'success' in parsed && 'data' in parsed) {
    return (parsed as ApiEnvelope<T>).data;
  }
  return parsed as T;
}

export const api = {
  async login(email: string, password: string): Promise<AuthSession> {
    const raw = await request<AuthSession>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    const session: AuthSession = { ...raw, user: normalizeUserMedia(raw.user) };
    saveAuthSession(session);
    return session;
  },

  async register(payload: {
    name: string;
    email: string;
    password: string;
    role: Exclude<Role, 'admin'>;
  }): Promise<AuthSession> {
    const res = await request<AuthSession | PublicUser>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if ('accessToken' in res && 'user' in res) {
      const session: AuthSession = { ...res, user: normalizeUserMedia(res.user) };
      saveAuthSession(session);
      return session;
    }

    // Backward compatibility with baseline register endpoint returning PublicUser only
    return this.login(payload.email, payload.password);
  },

  async getMe(): Promise<PublicUser> {
    const user = normalizeUserMedia(await request<PublicUser>('/users/me'));
    saveStoredUser(user);
    return user;
  },

  async uploadAvatar(file: File): Promise<PublicUser> {
    const fd = new FormData();
    fd.append('file', file);
    const user = normalizeUserMedia(
      await request<PublicUser>('/users/me/avatar', {
        method: 'POST',
        body: fd,
      }),
    );
    saveStoredUser(user);
    return user;
  },

  async listUsers(): Promise<PublicUser[]> {
    const rows = await request<PublicUser[]>('/users');
    return rows.map(normalizeUserMedia);
  },

  async fetchAddisDataset(): Promise<AddisDataset | null> {
    try {
      const res = await fetch('/data/addis_transit_data.json');
      if (!res.ok) return null;
      return (await res.json()) as AddisDataset;
    } catch {
      return null;
    }
  },

  listRoutes(): Promise<RawApiRoute[]> {
    return request<RawApiRoute[]>('/routes');
  },

  createRoute(payload: {
    code: string;
    name: string;
    stops: Array<{ name: string; lat: number; lng: number }>;
  }): Promise<RawApiRoute> {
    return request<RawApiRoute>('/routes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listBuses(): Promise<Bus[]> {
    return request<Bus[]>('/buses');
  },

  createBus(payload: {
    plateNumber: string;
    routeId: string;
    direction?: BusDirection;
  }): Promise<Bus> {
    return request<Bus>('/buses', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  assignDriver(busId: string, driverId: string | null): Promise<Bus> {
    return request<Bus>(`/buses/${busId}/driver`, {
      method: 'PATCH',
      body: JSON.stringify({ driverId }),
    });
  },

  assignTicketer(busId: string, ticketerId: string | null): Promise<Bus> {
    return request<Bus>(`/buses/${busId}/ticketer`, {
      method: 'PATCH',
      body: JSON.stringify({ ticketerId }),
    });
  },

  updateTelemetryDevices(
    busId: string,
    payload: { hardwareDeviceId?: string | null; bleBeaconId?: string | null },
  ): Promise<Bus> {
    return request<Bus>(`/buses/${busId}/telemetry-devices`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  async listTrackedBuses(routeCode?: string): Promise<BusPosition[]> {
    const query = routeCode ? `?route=${encodeURIComponent(routeCode)}` : '';
    const rows = await request<Array<Partial<BusPosition> & {
      busId: string;
      plateNumber: string;
      routeCode: string;
      direction: BusDirection;
      lat: number;
      lng: number;
      speedMps: number;
      progressM: number;
      updatedAt: string;
    }>>(`/tracking/buses${query}`);
    return rows.map(normalizeBusPosition);
  },

  async findNearestBuses(params: {
    routeCode: string;
    direction: BusDirection;
    stopId?: string;
    lat?: number;
    lng?: number;
  }): Promise<NearestBusResponse> {
    const sp = new URLSearchParams({
      routeCode: params.routeCode,
      direction: params.direction,
    });
    if (params.stopId) sp.set('stopId', params.stopId);
    if (params.lat !== undefined) sp.set('lat', String(params.lat));
    if (params.lng !== undefined) sp.set('lng', String(params.lng));
    const res = await request<NearestBusResponse>(`/tracking/nearest?${sp.toString()}`);
    return normalizeNearestResponse(res);
  },

  async planTrip(params: {
    fromLat?: number;
    fromLng?: number;
    fromStopId?: string;
    toLat?: number;
    toLng?: number;
    toStopId?: string;
    maxTransfers?: number;
    maxWalkMeters?: number;
  }): Promise<TripItinerary[]> {
    const sp = new URLSearchParams();
    if (params.fromLat !== undefined) sp.set('fromLat', String(params.fromLat));
    if (params.fromLng !== undefined) sp.set('fromLng', String(params.fromLng));
    if (params.fromStopId) sp.set('fromStopId', params.fromStopId);
    if (params.toLat !== undefined) sp.set('toLat', String(params.toLat));
    if (params.toLng !== undefined) sp.set('toLng', String(params.toLng));
    if (params.toStopId) sp.set('toStopId', params.toStopId);
    if (params.maxTransfers !== undefined) sp.set('maxTransfers', String(params.maxTransfers));
    if (params.maxWalkMeters !== undefined) sp.set('maxWalkMeters', String(params.maxWalkMeters));

    const data = await request<TripItinerary[] | { itineraries: TripItinerary[] }>(
      `/tracking/plan?${sp.toString()}`,
    );
    const list = Array.isArray(data) ? data : (data.itineraries ?? []);
    return list.map((it) => ({ ...it, plannerSource: 'server' as const }));
  },

  async sendTelemetryPing(payload: {
    busId: string;
    lat: number;
    lng: number;
    speedMps?: number;
    headingDeg?: number;
    accuracyMeters?: number;
    batteryPct?: number;
    signalQuality?: SignalQuality;
    bleConnected?: boolean;
    bleRssi?: number;
    backfill?: boolean;
    clientTimestamp?: string;
    crowdLevel?: CrowdLevel;
  }): Promise<{ accepted: boolean; reason?: string; position: BusPosition | null }> {
    const res = await request<
      | BusPosition
      | {
          accepted: boolean;
          reason?: string;
          position: BusPosition | null;
        }
    >('/tracking/telemetry/ping', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (res && typeof res === 'object' && 'accepted' in res) {
      return {
        accepted: Boolean(res.accepted),
        reason: res.reason,
        position: res.position && res.position.routeCode ? normalizeBusPosition(res.position) : null,
      };
    }

    const pos = res as BusPosition | null;
    if (pos && pos.routeCode) {
      return { accepted: true, position: normalizeBusPosition(pos) };
    }
    return { accepted: false, position: null };
  },

  sendCrewHeartbeat(payload: {
    busId: string;
    armed: boolean;
    batteryPct?: number;
    signalQuality?: SignalQuality;
    bleConnected?: boolean;
  }): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/tracking/crew/heartbeat', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  handoverCrew(payload: {
    busId: string;
    lat?: number;
    lng?: number;
    bleConnected?: boolean;
    reason?: string;
  }): Promise<{ ok: boolean; activeSource?: string }> {
    return request<{ ok: boolean; activeSource?: string }>('/tracking/crew/handover', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  takeoverCrew(payload: {
    busId: string;
    lat?: number;
    lng?: number;
    bleConnected?: boolean;
    reason?: string;
  }): Promise<{ ok: boolean; activeSource?: string }> {
    return request<{ ok: boolean; activeSource?: string }>('/tracking/crew/takeover', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  requestBleChallenge(busId: string): Promise<BleChallengeResponse> {
    return request<BleChallengeResponse>('/tracking/ble/challenge', {
      method: 'POST',
      body: JSON.stringify({ busId }),
    });
  },

  pairBleBeacon(payload: {
    busId: string;
    challengeId: string;
    beaconId: string;
    rssi: number;
    signature?: string;
  }): Promise<{
    paired?: boolean;
    bleTrust?: 'cryptographic' | 'passive_rssi';
    busId?: string;
    beaconId?: string;
    activeSource?: string;
    ok?: boolean;
    bleLinked?: boolean;
    source?: string;
  }> {
    return request<{
      paired?: boolean;
      bleTrust?: 'cryptographic' | 'passive_rssi';
      busId?: string;
      beaconId?: string;
      activeSource?: string;
      ok?: boolean;
      bleLinked?: boolean;
      source?: string;
    }>('/tracking/ble/pair', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getAdminFleetHealth(): Promise<FleetHealthSnapshot> {
    return request<FleetHealthSnapshot>('/tracking/admin/fleet-health');
  },

  askAssistant(payload: {
    routeCode: string;
    direction: BusDirection;
    question: string;
    stopId?: string;
    lat?: number;
    lng?: number;
  }): Promise<AssistantResponse> {
    return request<AssistantResponse>('/assistant/ask', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async submitReport(payload: {
    busId: string;
    type: ReportType;
    description: string;
    file?: File | null;
  }): Promise<ReportItem> {
    const fd = new FormData();
    fd.append('busId', payload.busId);
    fd.append('type', payload.type);
    fd.append('description', payload.description);
    if (payload.file) {
      fd.append('file', payload.file);
    }
    return normalizeReportMedia(
      await request<ReportItem>('/reports', {
        method: 'POST',
        body: fd,
      }),
    );
  },

  async listMyReports(): Promise<ReportItem[]> {
    const rows = await request<ReportItem[]>('/reports/mine');
    return rows.map(normalizeReportMedia);
  },

  async listAllReports(): Promise<ReportItem[]> {
    const rows = await request<ReportItem[]>('/reports');
    return rows.map(normalizeReportMedia);
  },

  async updateReportStatus(id: string, status: ReportStatus): Promise<ReportItem> {
    return normalizeReportMedia(
      await request<ReportItem>(`/reports/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    );
  },

  async getGraphStats(): Promise<GraphStatsResponse> {
    const raw = await request<Record<string, unknown>>('/graph/stats');
    const topRaw = Array.isArray(raw.topSharedSegments) ? raw.topSharedSegments : [];
    return {
      totalStops: readNum(raw, ['totalStops', 'stopsCount'], 0),
      totalSegments: readNum(raw, ['totalSegments', 'segmentsCount'], 0),
      sharedMultiRouteSegments: readNum(
        raw,
        ['sharedMultiRouteSegments', 'sharedSegmentsCount'],
        topRaw.length,
      ),
      topSharedSegments: topRaw.map((item) => normalizeSegment(item as Record<string, unknown>)),
    };
  },

  async getGraphSegments(): Promise<CorridorSegmentSummary[]> {
    const raw = await request<
      Array<Record<string, unknown>> | { segments?: Array<Record<string, unknown>> }
    >('/graph/segments?limit=250');
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.segments) ? raw.segments : [];
    return list.map(normalizeSegment);
  },

  async composeRoute(payload: ComposeRoutePayload): Promise<ComposeRouteResponse> {
    const bodyPayload: ComposeRoutePayload = {
      code: payload.code,
      name: payload.name,
      orderedStopIds: payload.orderedStopIds,
      ...(payload.operator ? { operator: payload.operator } : {}),
      ...(payload.headwayMinutes !== undefined ? { headwayMinutes: payload.headwayMinutes } : {}),
      ...(payload.color ? { color: payload.color } : {}),
    };
    const raw = await request<Record<string, unknown>>('/routes/compose', {
      method: 'POST',
      body: JSON.stringify(bodyPayload),
    });
    const segsRaw = Array.isArray(raw.segments) ? raw.segments : [];
    return {
      route: raw.route as RawApiRoute,
      reusedSegmentsCount: readNum(raw, ['reusedSegmentsCount'], 0),
      newSegmentsCount: readNum(raw, ['newSegmentsCount'], 0),
      segments: segsRaw.map((item) => normalizeSegment(item as Record<string, unknown>)),
    };
  },

  async getMlStatus(): Promise<MlStatusResponse> {
    const raw = await request<Record<string, unknown>>('/ml/status');
    return normalizeMlStatus(raw);
  },

  predictRouteEta(payload: {
    routeCode: string;
    direction: 'outbound' | 'inbound';
    fromStopId?: string;
  }): Promise<{
    routeCode: string;
    totalEtaSeconds: number;
    totalEtaMinutes: number;
    stops: Array<{
      stopId: string;
      stopName: string;
      cumulativeEtaMinutes: number;
      cumulativeEtaSeconds: number;
      modelUsed: 'ml' | 'ewma' | 'kinematic';
    }>;
  }> {
    return request('/ml/predict-route-eta', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getMlHeatmap(segmentId: string): Promise<MlHeatmapResponse> {
    const raw = await request<Record<string, unknown>>(
      `/ml/heatmap/${encodeURIComponent(segmentId)}`,
    );
    return normalizeMlHeatmap(raw, segmentId);
  },

  async retrainMl(): Promise<MlStatusResponse | null> {
    const raw = await request<Record<string, unknown>>('/ml/retrain', { method: 'POST' });
    if (raw && ('model' in raw || 'observationCount' in raw)) {
      return normalizeMlStatus(raw);
    }
    if (raw && typeof raw.status === 'object' && raw.status !== null) {
      return normalizeMlStatus(raw.status as Record<string, unknown>);
    }
    return null;
  },

  async replayMlWeek(): Promise<{ status: MlStatusResponse | null; message?: string }> {
    const raw = await request<Record<string, unknown>>('/ml/replay-week', { method: 'POST' });
    const msg = typeof raw?.message === 'string' ? raw.message : undefined;
    if (raw && ('model' in raw || 'observationCount' in raw)) {
      return { status: normalizeMlStatus(raw), message: msg };
    }
    if (raw && typeof raw.status === 'object' && raw.status !== null) {
      return { status: normalizeMlStatus(raw.status as Record<string, unknown>), message: msg };
    }
    return { status: null, message: msg };
  },
};

function readNum(obj: Record<string, unknown> | null | undefined, keys: string[], fallback = 0): number {
  if (!obj) return fallback;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return fallback;
}

function readStr(obj: Record<string, unknown> | null | undefined, keys: string[], fallback = ''): string {
  if (!obj) return fallback;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return fallback;
}

function normalizeSegment(raw: Record<string, unknown>): CorridorSegmentSummary {
  const sharedByRoutesCodes = Array.isArray(raw.sharedByRoutes)
    ? Array.from(
        new Set(
          raw.sharedByRoutes
            .map((entry) =>
              entry && typeof entry === 'object'
                ? (entry as Record<string, unknown>).routeCode
                : undefined,
            )
            .filter((c): c is string => typeof c === 'string' && c.length > 0),
        ),
      )
    : [];

  const routeCodesRaw =
    sharedByRoutesCodes.length > 0
      ? sharedByRoutesCodes
      : Array.isArray(raw.routeCodes)
        ? raw.routeCodes.filter((c): c is string => typeof c === 'string')
        : Array.isArray(raw.routes)
          ? raw.routes.filter((c): c is string => typeof c === 'string')
          : [];
  const routeCount = readNum(raw, ['routeCount', 'sharedRouteCount'], routeCodesRaw.length || 1);
  return {
    id: readStr(raw, ['id', 'segmentId'], ''),
    fromStopId: readStr(raw, ['fromStopId', 'fromId'], ''),
    fromStopName: readStr(raw, ['fromStopName', 'fromName', 'fromStop'], 'Origin Stop'),
    toStopId: readStr(raw, ['toStopId', 'toId'], ''),
    toStopName: readStr(raw, ['toStopName', 'toName', 'toStop'], 'Next Stop'),
    distanceMeters: readNum(raw, ['distanceMeters', 'lengthMeters'], 0),
    routeCount,
    routeCodes: routeCodesRaw,
    ewmaDurationSeconds:
      typeof raw.ewmaDurationSeconds === 'number' ? raw.ewmaDurationSeconds : undefined,
    mlDurationSeconds:
      typeof raw.mlDurationSeconds === 'number' ? raw.mlDurationSeconds : undefined,
    observationCount:
      typeof raw.observationCount === 'number' ? raw.observationCount : undefined,
  };
}

function normalizeMlRun(raw: Record<string, unknown>, defaultPromoted = false): MlModelRun {
  const validation =
    raw.validation && typeof raw.validation === 'object'
      ? (raw.validation as Record<string, unknown>)
      : null;

  const promoted =
    typeof raw.promoted === 'boolean'
      ? raw.promoted
      : raw.status === 'promoted' || raw.status === 'PROMOTED'
        ? true
        : defaultPromoted;

  const version =
    typeof raw.version === 'number' && Number.isFinite(raw.version)
      ? `v${raw.version}`
      : readStr(raw, ['version', 'modelVersion', 'id'], 'v1');

  const trainSamples = typeof raw.trainSamples === 'number' ? raw.trainSamples : 0;
  const validationSamples = typeof raw.validationSamples === 'number' ? raw.validationSamples : 0;
  const sampleCount =
    typeof raw.sampleCount === 'number'
      ? raw.sampleCount
      : trainSamples + validationSamples > 0
        ? trainSamples + validationSamples
        : undefined;

  return {
    version,
    maeSeconds: readNum(
      validation ?? raw,
      ['maeSec', 'maeSeconds', 'mae'],
      readNum(raw, ['maeSeconds', 'maeSec', 'mae'], 0),
    ),
    rmseSeconds: readNum(
      validation ?? raw,
      ['rmseSec', 'rmseSeconds', 'rmse'],
      readNum(raw, ['rmseSeconds', 'rmseSec', 'rmse'], 0),
    ),
    mapePct: readNum(
      validation ?? raw,
      ['mapePct', 'mapePercent', 'mape'],
      readNum(raw, ['mapePct', 'mapePercent', 'mape'], 0),
    ),
    promoted,
    trainedAt: readStr(raw, ['trainedAt', 'createdAt', 'timestamp'], new Date().toISOString()),
    sampleCount,
    notes:
      typeof raw.notes === 'string'
        ? raw.notes
        : typeof raw.algorithm === 'string'
          ? raw.algorithm
          : undefined,
  };
}

function normalizePeakVsMidday(
  raw: Record<string, unknown> | null | undefined,
): MlPeakVsMiddaySample | null {
  if (!raw) return null;
  const peakDurationSeconds = readNum(
    raw,
    ['peak0815Sec', 'peakDurationSeconds', 'morningDurationSeconds', 'peakSeconds'],
    0,
  );
  const middayDurationSeconds = readNum(
    raw,
    ['midday1400Sec', 'middayDurationSeconds', 'offPeakDurationSeconds', 'middaySeconds'],
    0,
  );
  const computedPct =
    middayDurationSeconds > 0
      ? Math.round(((peakDurationSeconds - middayDurationSeconds) / middayDurationSeconds) * 100)
      : 0;
  return {
    segmentId: typeof raw.segmentId === 'string' ? raw.segmentId : undefined,
    segmentLabel: typeof raw.segmentLabel === 'string' ? raw.segmentLabel : undefined,
    fromStopName: typeof raw.fromStopName === 'string' ? raw.fromStopName : undefined,
    toStopName: typeof raw.toStopName === 'string' ? raw.toStopName : undefined,
    peakTimeLabel: readStr(raw, ['peakTimeLabel', 'peakWindow'], '08:15 AM Morning Rush'),
    middayTimeLabel: readStr(raw, ['middayTimeLabel', 'middayWindow'], '14:00 PM Midday'),
    peakDurationSeconds,
    middayDurationSeconds,
    slowerPct: readNum(raw, ['peakSlowdownPct', 'slowerPct', 'deltaPct', 'percentSlower'], computedPct),
  };
}

function normalizeMlStatus(raw: Record<string, unknown>): MlStatusResponse {
  const modelRaw =
    raw.model && typeof raw.model === 'object' ? (raw.model as Record<string, unknown>) : null;
  const historyRaw = Array.isArray(raw.history) ? raw.history : [];
  const peakRaw =
    raw.peakVsMiddaySample && typeof raw.peakVsMiddaySample === 'object'
      ? (raw.peakVsMiddaySample as Record<string, unknown>)
      : null;

  return {
    model: modelRaw ? normalizeMlRun(modelRaw, true) : null,
    history: historyRaw.map((item) => normalizeMlRun(item as Record<string, unknown>, false)),
    observationCount: readNum(raw, ['observationCount', 'observationsCount', 'totalObservations'], 0),
    sharedSegmentsCount: readNum(raw, ['sharedSegmentsCount', 'sharedMultiRouteSegments'], 0),
    peakVsMiddaySample: normalizePeakVsMidday(peakRaw),
  };
}

function normalizeCongestion(val: unknown, ewma: number, ml: number): CongestionLevel {
  if (val === 'free' || val === 'moderate' || val === 'heavy' || val === 'severe') return val;
  if (val === 'peak') return 'severe';
  if (ewma > 0 && ml / ewma >= 1.45) return 'severe';
  if (ewma > 0 && ml / ewma >= 1.25) return 'heavy';
  if (ewma > 0 && ml / ewma >= 1.05) return 'moderate';
  return 'free';
}

function normalizeMlHeatmap(raw: Record<string, unknown>, segmentId: string): MlHeatmapResponse {
  const segRaw =
    raw.segment && typeof raw.segment === 'object'
      ? (raw.segment as Record<string, unknown>)
      : { id: segmentId };
  const slotsRaw = Array.isArray(raw.slots24h) ? raw.slots24h : [];
  const slots24h: MlHeatmapSlot[] = slotsRaw.map((s, idx) => {
    const obj = s as Record<string, unknown>;
    const hour = readNum(obj, ['hour'], idx);
    const ewma = readNum(
      obj,
      ['ewmaTravelSec', 'ewmaSeconds', 'ewmaSec', 'ewma', 'baselineSeconds'],
      0,
    );
    const ml = readNum(
      obj,
      ['mlPredictedSec', 'mlSeconds', 'mlSec', 'predictedSeconds', 'ml'],
      ewma,
    );
    return {
      hour,
      label: readStr(obj, ['label', 'hourLabel'], `${String(hour).padStart(2, '0')}:00`),
      ewmaSeconds: ewma,
      mlSeconds: ml,
      congestion: normalizeCongestion(obj.congestionLevel ?? obj.congestion ?? obj.level, ewma, ml),
      observationCount:
        typeof obj.sampleCount === 'number'
          ? obj.sampleCount
          : typeof obj.observationCount === 'number'
            ? obj.observationCount
            : undefined,
    };
  });
  return {
    segment: normalizeSegment(segRaw),
    slots24h,
  };
}
