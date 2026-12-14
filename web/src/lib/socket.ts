import { io, type Socket } from 'socket.io-client';
import type {
  BusDirection,
  BusPosition,
  CrowdLevel,
  FleetConnectionAlert,
  FleetHealthSnapshot,
  SignalQuality,
  StopApproachEvent,
  TelemetrySourceChangedEvent,
} from '../types/transit';
import { API_BASE_URL } from './env';
import { normalizeBusPosition } from './geo';

export interface CrewPromoteEvent {
  busId: string;
  reason: string;
  targetCadenceMs: number;
}

export interface CrewStandbyEvent {
  busId: string;
  reason: string;
  targetCadenceMs: number;
}

export interface DirectionChangedEvent {
  busId: string;
  routeCode: string;
  previousDirection: BusDirection;
  direction: BusDirection;
  timestamp: string;
}

export interface SocketHandlers {
  onConnect?: () => void;
  onDisconnect?: () => void;
  onBusPosition?: (position: BusPosition) => void;
  onStopApproach?: (event: StopApproachEvent) => void;
  onSourceChanged?: (event: TelemetrySourceChangedEvent) => void;
  onDirectionChanged?: (event: DirectionChangedEvent) => void;
  onCrewPromote?: (event: CrewPromoteEvent) => void;
  onCrewStandby?: (event: CrewStandbyEvent) => void;
  onAdminFleetHealth?: (snapshot: FleetHealthSnapshot) => void;
  onAdminAlert?: (alert: FleetConnectionAlert) => void;
}

export class VelocitySocketClient {
  private socket: Socket | null = null;
  private handlers: SocketHandlers = {};
  private currentToken: string | null = null;

  connect(token: string | null, handlers: SocketHandlers): void {
    this.handlers = handlers;

    if (this.socket && this.currentToken === token) {
      return;
    }
    this.disconnect();
    this.currentToken = token;

    if (
      import.meta.env.PROD &&
      !API_BASE_URL &&
      typeof window !== 'undefined' &&
      window.location.hostname.endsWith('.vercel.app')
    ) {
      return;
    }

    const socket = io(API_BASE_URL || '/', {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      auth: token ? { token } : undefined,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
    });

    socket.on('connect', () => {
      this.handlers.onConnect?.();
    });

    socket.on('disconnect', () => {
      this.handlers.onDisconnect?.();
    });

    socket.on('bus:position', (payload: BusPosition) => {
      if (payload?.busId && payload?.routeCode) {
        this.handlers.onBusPosition?.(normalizeBusPosition(payload));
      }
    });

    socket.on('bus:stop-approach', (payload: StopApproachEvent) => {
      this.handlers.onStopApproach?.(payload);
    });

    socket.on('bus:telemetry-source-changed', (payload: TelemetrySourceChangedEvent) => {
      this.handlers.onSourceChanged?.(payload);
    });

    socket.on('bus:direction-changed', (payload: DirectionChangedEvent) => {
      this.handlers.onDirectionChanged?.(payload);
    });

    socket.on('crew:promote-telemetry', (payload: CrewPromoteEvent) => {
      this.handlers.onCrewPromote?.(payload);
    });

    socket.on('crew:standby-telemetry', (payload: CrewStandbyEvent) => {
      this.handlers.onCrewStandby?.(payload);
    });

    socket.on('admin:fleet-health', (payload: FleetHealthSnapshot) => {
      this.handlers.onAdminFleetHealth?.(payload);
    });

    socket.on('admin:connection-alert', (payload: FleetConnectionAlert) => {
      this.handlers.onAdminAlert?.(payload);
    });

    this.socket = socket;
  }

  updateHandlers(handlers: SocketHandlers): void {
    this.handlers = handlers;
  }

  subscribeRoute(routeCode: string): Promise<{ ok: boolean; positions?: BusPosition[] }> {
    return new Promise((resolve) => {
      if (!this.socket || !this.socket.connected) {
        resolve({ ok: false });
        return;
      }
      this.socket.emit(
        'subscribe',
        { routeCode },
        (ack: { ok?: boolean; positions?: BusPosition[] } | undefined) => {
          if (!ack?.ok) {
            resolve({ ok: false });
            return;
          }
          resolve({
            ok: true,
            positions: (ack.positions ?? []).map(normalizeBusPosition),
          });
        },
      );
    });
  }

  registerCrew(busId: string): void {
    this.socket?.emit('crew:register', { busId });
  }

  emitCrewPing(payload: {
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
  }): void {
    this.socket?.emit('crew:ping', payload);
  }

  emitCrewPingWithAck(payload: {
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
  }): Promise<{ ok: boolean; accepted?: boolean; reason?: string; error?: string; position?: BusPosition | null }> {
    return new Promise((resolve) => {
      if (!this.socket || !this.socket.connected) {
        resolve({ ok: false, error: 'Socket disconnected' });
        return;
      }
      this.socket.timeout(4000).emit(
        'crew:ping',
        payload,
        (
          err: Error | null,
          ack:
            | {
                ok?: boolean;
                accepted?: boolean;
                reason?: string;
                error?: string;
                position?: BusPosition | null;
              }
            | undefined,
        ) => {
          if (err || !ack?.ok) {
            resolve({
              ok: false,
              error: ack?.error ?? err?.message ?? 'Socket ping failed',
            });
            return;
          }
          resolve({
            ok: true,
            accepted: ack.accepted,
            reason: ack.reason,
            position:
              ack.position && ack.position.routeCode
                ? normalizeBusPosition(ack.position)
                : null,
          });
        },
      );
    });
  }

  emitCrewHeartbeat(payload: {
    busId: string;
    armed: boolean;
    batteryPct?: number;
    signalQuality?: SignalQuality;
    bleConnected?: boolean;
  }): void {
    this.socket?.emit('crew:heartbeat', payload);
  }

  emitCrewTakeover(payload: {
    busId: string;
    lat?: number;
    lng?: number;
    bleConnected?: boolean;
    reason?: string;
  }): void {
    this.socket?.emit('crew:takeover', payload);
  }

  subscribeAdminFleet(): void {
    this.socket?.emit('admin:subscribe-fleet');
  }

  isConnected(): boolean {
    return Boolean(this.socket?.connected);
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this.currentToken = null;
  }
}
