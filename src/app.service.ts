import { Injectable, Optional } from '@nestjs/common';
import { BusesService } from './buses/buses.service.js';
import { RoutesService } from './routes/routes.service.js';
import { TrackingService } from './tracking/tracking.service.js';

export interface HealthStatus {
  status: 'ok';
  service: string;
  routesCount: number;
  stopsCount: number;
  terminalsCount: number;
  activeBuses: number;
}

@Injectable()
export class AppService {
  constructor(
    @Optional() private readonly routes?: RoutesService,
    @Optional() private readonly buses?: BusesService,
    @Optional() private readonly tracking?: TrackingService,
  ) {}

  getHello(): string {
    return 'Hello World!';
  }

  getHealth(): HealthStatus {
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
    };
  }
}
