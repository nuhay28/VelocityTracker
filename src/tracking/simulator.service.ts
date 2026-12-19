import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Bus, BusDirection } from '../buses/bus.interface.js';
import { BusesService } from '../buses/buses.service.js';
import { RoutesService } from '../routes/routes.service.js';
import { DirectionalPath, pointAt } from './path.util.js';
import { TelemetryService } from './telemetry.service.js';
import { TrackingBroadcaster } from './tracking.broadcaster.js';
import { TrackingService } from './tracking.service.js';

const TICK_MS = 2000;

interface SimBus {
  busId: string;
  plateNumber: string;
  routeCode: string;
  direction: BusDirection;
  path: DirectionalPath;
  progressM: number;
}

@Injectable()
export class SimulatorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SimulatorService.name);
  private readonly sims: SimBus[] = [];
  private timer?: NodeJS.Timeout;
  private speedup = 1;

  constructor(
    private readonly config: ConfigService,
    private readonly buses: BusesService,
    private readonly routes: RoutesService,
    private readonly tracking: TrackingService,
    private readonly telemetry: TelemetryService,
    private readonly broadcaster: TrackingBroadcaster,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('SIMULATOR_ENABLED') === 'false') {
      this.logger.log('Simulator disabled');
      return;
    }
    this.speedup = Number(this.config.get<string>('SIMULATOR_SPEEDUP')) || 1;

    // Buses sharing a route and direction start staggered evenly along the road path
    const groups = new Map<string, Bus[]>();
    for (const bus of this.buses.findAll()) {
      const key = `${bus.routeId}:${bus.direction}`;
      groups.set(key, [...(groups.get(key) ?? []), bus]);
    }
    for (const group of groups.values()) {
      group.forEach((bus, index) => {
        const route = this.routes.findOne(bus.routeId);
        const path = this.tracking.getDirectionalPath(route, bus.direction);
        this.sims.push({
          busId: bus.id,
          plateNumber: bus.plateNumber,
          routeCode: route.code,
          direction: bus.direction,
          path,
          progressM: (index / group.length) * path.total,
        });
        this.buses.setStatus(bus.id, 'active');
      });
    }

    this.tick(); // publish initial positions right away
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
    this.logger.log(`Simulating ${this.sims.length} buses (speedup x${this.speedup})`);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private tick(): void {
    const now = Date.now();
    for (const sim of this.sims) {
      if (!this.telemetry.isSimulatedControlActive(sim.busId)) {
        continue;
      }

      const speedMps = (4 + Math.random() * 4) * this.speedup; // 4-8 m/s baseline (~14-29 km/h)
      sim.progressM += speedMps * (TICK_MS / 1000);
      if (sim.progressM >= sim.path.total) {
        // Reached the terminal: turn around and run the same route the other way
        const nextDirection: BusDirection = sim.direction === 'outbound' ? 'inbound' : 'outbound';
        const bus = this.buses.setDirection(sim.busId, nextDirection);
        const route = this.routes.findOne(bus.routeId);
        sim.direction = nextDirection;
        sim.path = this.tracking.getDirectionalPath(route, nextDirection);
        sim.progressM = 0;
      }

      const { lat, lng } = pointAt(sim.path, sim.progressM);
      const position = this.telemetry.buildSimulatorPosition(
        sim.busId,
        sim.progressM,
        lat,
        lng,
        speedMps,
        now,
      );
      this.broadcaster.broadcastPosition(position);
    }
  }
}
