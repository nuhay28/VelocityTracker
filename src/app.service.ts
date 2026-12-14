import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { BusesService } from './buses/buses.service.js';
import { StateStoreService } from './common/persistence/state-store.service.js';
import { RoutesService } from './routes/routes.service.js';
import { TrackingService } from './tracking/tracking.service.js';

export interface MlSidecarHealthSnapshot {
  url: string;
  reachable: boolean | null;
  modelLoaded: boolean | null;
  checkedAt: string | null;
}

export interface HealthStatus {
  status: 'ok';
  service: string;
  routesCount: number;
  stopsCount: number;
  terminalsCount: number;
  activeBuses: number;
  persistence: {
    enabled: boolean;
    filePath: string | null;
  };
  mlSidecar: MlSidecarHealthSnapshot;
}

const DEFAULT_SIDECAR_URL = 'http://localhost:8001';
const SIDECAR_CHECK_TTL_MS = 10_000;

@Injectable()
export class AppService implements OnModuleInit {
  private readonly sidecarUrl = (
    process.env.ML_SIDECAR_URL?.trim() || DEFAULT_SIDECAR_URL
  ).replace(/\/+$/, '');
  private sidecarState: MlSidecarHealthSnapshot = {
    url: this.sidecarUrl,
    reachable: null,
    modelLoaded: null,
    checkedAt: null,
  };
  private lastSidecarCheckMs = 0;
  private sidecarCheckInFlight = false;

  constructor(
    @Optional() private readonly routes?: RoutesService,
    @Optional() private readonly buses?: BusesService,
    @Optional() private readonly tracking?: TrackingService,
    @Optional() private readonly store?: StateStoreService,
  ) {}

  onModuleInit(): void {
    const isTest = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    if (!isTest) {
      void this.refreshSidecarHealth();
    }
  }

  getHello(): string {
    return 'Hello World!';
  }

  getHealth(): HealthStatus {
    const isTest = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    if (!isTest && Date.now() - this.lastSidecarCheckMs > SIDECAR_CHECK_TTL_MS) {
      void this.refreshSidecarHealth();
    }

    const stats = this.routes?.getStats() ?? {
      routesCount: 0,
      stopsCount: 0,
      terminalsCount: 0,
    };
    const trackedActive =
      this.tracking?.findAll().filter((p) => p.connectionHealth !== 'OFFLINE').length ?? 0;
    const fleetActive =
      this.buses?.findAll().filter((b) => b.status === 'active').length ?? 0;

    return {
      status: 'ok',
      service: 'VelocityTrack API',
      routesCount: stats.routesCount,
      stopsCount: stats.stopsCount,
      terminalsCount: stats.terminalsCount,
      activeBuses: Math.max(trackedActive, fleetActive),
      persistence: {
        enabled: this.store?.isEnabled() ?? false,
        filePath: this.store?.getFilePath() ?? null,
      },
      mlSidecar: { ...this.sidecarState },
    };
  }

  private async refreshSidecarHealth(): Promise<void> {
    if (this.sidecarCheckInFlight) return;
    this.sidecarCheckInFlight = true;
    this.lastSidecarCheckMs = Date.now();
    try {
      const headers: Record<string, string> = {};
      const token = process.env.ML_SIDECAR_TOKEN?.trim();
      if (token) headers['X-Internal-ML-Token'] = token;

      const res = await fetch(`${this.sidecarUrl}/api/ml/metrics`, {
        headers,
        signal: AbortSignal.timeout(900),
      });
      if (res.ok) {
        const data = (await res.json()) as { model_loaded?: boolean };
        this.sidecarState = {
          url: this.sidecarUrl,
          reachable: true,
          modelLoaded: Boolean(data.model_loaded),
          checkedAt: new Date().toISOString(),
        };
      } else {
        this.sidecarState = {
          url: this.sidecarUrl,
          reachable: false,
          modelLoaded: null,
          checkedAt: new Date().toISOString(),
        };
      }
    } catch {
      this.sidecarState = {
        url: this.sidecarUrl,
        reachable: false,
        modelLoaded: null,
        checkedAt: new Date().toISOString(),
      };
    } finally {
      this.sidecarCheckInFlight = false;
    }
  }
}
