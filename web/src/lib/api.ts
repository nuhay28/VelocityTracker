import type {
  AddisDataset,
  ApiEnvelope,
  AssistantResponse,
  AuthSession,
  BleChallengeResponse,
  Bus,
  BusDirection,
  BusPosition,
  CrowdLevel,
  FleetHealthSnapshot,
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

export function getStoredUser(): PublicUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PublicUser;
  } catch {
    return null;
  }
}

export function saveAuthSession(session: AuthSession): void {
  localStorage.setItem(TOKEN_KEY, session.accessToken);
  localStorage.setItem(USER_KEY, JSON.stringify(session.user));
}

export function saveStoredUser(user: PublicUser): void {
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearAuthSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(init.body instanceof FormData) && init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let parsed: ApiEnvelope<T> | Record<string, unknown> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as ApiEnvelope<T>) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const errObj = parsed as { message?: string | string[] } | null;
    const msg = Array.isArray(errObj?.message)
      ? errObj.message.join(', ')
      : errObj?.message || res.statusText || 'Request failed';
    throw new ApiError(res.status, msg);
  }

  if (parsed && typeof parsed === 'object' && 'success' in parsed && 'data' in parsed) {
    return (parsed as ApiEnvelope<T>).data;
  }
  return parsed as T;
}

export const api = {
  async login(email: string, password: string): Promise<AuthSession> {
    const session = await request<AuthSession>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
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
      saveAuthSession(res);
      return res;
    }

    // Backward compatibility with baseline register endpoint returning PublicUser only
    return this.login(payload.email, payload.password);
  },

  async getMe(): Promise<PublicUser> {
    const user = await request<PublicUser>('/users/me');
    saveStoredUser(user);
    return user;
  },

  async uploadAvatar(file: File): Promise<PublicUser> {
    const fd = new FormData();
    fd.append('file', file);
    const user = await request<PublicUser>('/users/me/avatar', {
      method: 'POST',
      body: fd,
    });
    saveStoredUser(user);
    return user;
  },

  listUsers(): Promise<PublicUser[]> {
    return request<PublicUser[]>('/users');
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
  }): Promise<{ ok: boolean; bleLinked: boolean; source?: string }> {
    return request<{ ok: boolean; bleLinked: boolean; source?: string }>('/tracking/ble/pair', {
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

  submitReport(payload: {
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
    return request<ReportItem>('/reports', {
      method: 'POST',
      body: fd,
    });
  },

  listMyReports(): Promise<ReportItem[]> {
    return request<ReportItem[]>('/reports/mine');
  },

  listAllReports(): Promise<ReportItem[]> {
    return request<ReportItem[]>('/reports');
  },

  updateReportStatus(id: string, status: ReportStatus): Promise<ReportItem> {
    return request<ReportItem>(`/reports/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },
};
