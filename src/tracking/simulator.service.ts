import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Bus, BusDirection } from '../buses/bus.interface.js';
import { BusesService } from '../buses/buses.service.js';
import { RoutesService } from '../routes/routes.service.js';
import { buildDirectionalPath, DirectionalPath, pointAt } from './path.util.js';
import { TrackingGateway } from './tracking.gateway.js';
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
    private readonly gateway: TrackingGateway,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('SIMULATOR_ENABLED') === 'false') {
      this.logger.log('Simulator disabled');
      return;
    }
    this.speedup = Number(this.config.get<string>('SIMULATOR_SPEEDUP')) || 1;

    // Buses sharing a route and direction start spread out along it
    const groups = new Map<string, Bus[]>();
    for (const bus of this.buses.findAll()) {
      const key = `${bus.routeId}:${bus.direction}`;
      groups.set(key, [...(groups.get(key) ?? []), bus]);
    }
    for (const group of groups.values()) {
      group.forEach((bus, index) => {
        const route = this.routes.findOne(bus.routeId);
        const path = buildDirectionalPath(route.stops, bus.direction);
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

    this.tick(); // publish first positions right away
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.logger.log(`Simulating ${this.sims.length} buses (speedup x${this.speedup})`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private tick() {
    for (const sim of this.sims) {
      const speedMps = (4 + Math.random() * 4) * this.speedup; // 4-8 m/s is about 14-29 km/h
      sim.progressM += speedMps * (TICK_MS / 1000);
      if (sim.progressM >= sim.path.total) sim.progressM = 0; // trip finished: restart at the first stop

      const { lat, lng } = pointAt(sim.path, sim.progressM);
      const position = this.tracking.update({
        busId: sim.busId,
        plateNumber: sim.plateNumber,
        routeCode: sim.routeCode,
        direction: sim.direction,
        lat,
        lng,
        speedMps,
        progressM: sim.progressM,
        updatedAt: new Date().toISOString(),
      });
      this.gateway.broadcast(position);
    }
  }
}