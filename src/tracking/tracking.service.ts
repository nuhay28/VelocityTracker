import { BadRequestException, Injectable, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BusDirection } from '../buses/bus.interface.js';
import { haversineMeters, PathPoint } from '../common/utils/geo.util.js';
import { MlEtaService } from '../ml/ml-eta.service.js';
import type { BusRoute } from '../routes/route.interface.js';
import { RoutesService } from '../routes/routes.service.js';
import { BusPosition } from './bus-position.interface.js';
import { NearestBusQueryDto } from './dto/nearest-bus-query.dto.js';
import { buildDirectionalPath, DirectionalPath } from './path.util.js';
import { computeEtaSeconds } from './snap.util.js';
import type { NearestBusItem } from './telemetry.interface.js';

type PathStop = DirectionalPath['stops'][number];

@Injectable()
export class TrackingService implements OnModuleInit {
  private readonly positions = new Map<string, BusPosition>();
  private readonly pathCache = new Map<string, DirectionalPath>();

  constructor(
    private readonly routes: RoutesService,
    private readonly config?: ConfigService,
    @Optional() private readonly mlEta?: MlEtaService,
  ) {}

  onModuleInit(): void {
    this.routes.onRouteCreated((route) => {
      this.pathCache.set(`${route.id}:outbound`, buildDirectionalPath(route, 'outbound'));
      this.pathCache.set(`${route.id}:inbound`, buildDirectionalPath(route, 'inbound'));
    });
  }

  getDirectionalPath(route: BusRoute, direction: BusDirection): DirectionalPath {
    const key = `${route.id}:${direction}`;
    let cached = this.pathCache.get(key);
    if (!cached) {
      cached = buildDirectionalPath(route, direction);
      this.pathCache.set(key, cached);
    }
    return cached;
  }

  update(position: BusPosition): BusPosition {
    this.positions.set(position.busId, position);
    return position;
  }

  get(busId: string): BusPosition | undefined {
    return this.positions.get(busId);
  }

  findAll(routeQuery?: string): BusPosition[] {
    const all = [...this.positions.values()];
    if (!routeQuery) return all;
    const resolved = this.routes.findByCode(routeQuery);
    const targetCode = resolved?.code ?? routeQuery.trim().toUpperCase();
    return all.filter(
      (p) => p.routeCode.toUpperCase() === targetCode || p.routeCode === routeQuery,
    );
  }

  findNearestBuses(query: NearestBusQueryDto) {
    const route = this.routes.findByCode(query.routeCode);
    if (!route) throw new NotFoundException('Route not found');

    const path = this.getDirectionalPath(route, query.direction);
    const stop = this.resolveStop(path, query);
    const dwellSeconds = Number(this.config?.get<string>('STOP_DWELL_SECONDS')) || 20;

    const buses: NearestBusItem[] = this.findAll(route.code)
      .filter((p) => p.direction === query.direction && p.connectionHealth !== 'OFFLINE')
      .map((position) => {
        const rawDistM = stop.offsetM - position.progressM;
        const atStopNow = haversineMeters(position, stop) <= 60;
        return { position, rawDistM, atStopNow };
      })
      .filter((item) => item.rawDistM >= -40 || (item.atStopNow && item.rawDistM >= -60))
      .sort((a, b) => Math.max(0, a.rawDistM) - Math.max(0, b.rawDistM))
      .map(({ position, rawDistM, atStopNow }) => {
        const isAtTargetStop = atStopNow || rawDistM <= 0;
        const distanceMeters = isAtTargetStop ? 0 : Math.round(rawDistM);
        const etaSeconds = isAtTargetStop
          ? 0
          : computeEtaSeconds(
              path,
              position.progressM,
              stop.offsetM,
              position.smoothedSpeedMps,
              dwellSeconds,
            );

        const mlPred = isAtTargetStop
          ? { etaSeconds: 0, etaMinutes: 0, etaModel: 'kinematic' as const }
          : this.mlEta?.predictBusToStopEta({
              stops: path.stops,
              busProgressM: position.progressM,
              targetStopId: stop.id,
              fallbackSpeedMps: position.smoothedSpeedMps,
            });

        return {
          busId: position.busId,
          plateNumber: position.plateNumber,
          distanceMeters,
          etaMinutes: Math.round(etaSeconds / 60),
          lat: position.lat,
          lng: position.lng,
          etaSeconds,
          ...(mlPred
            ? {
                mlEtaMinutes: mlPred.etaMinutes,
                mlEtaSeconds: mlPred.etaSeconds,
                etaModel: mlPred.etaModel,
              }
            : { etaModel: 'kinematic' as const }),
          smoothedSpeedMps: Number(position.smoothedSpeedMps.toFixed(2)),
          geofenceStatus: isAtTargetStop ? 'AT_STOP' : position.geofenceStatus,
          source: position.source,
          isSimulated: position.isSimulated,
          connectionHealth: position.connectionHealth,
        };
      });

    const distanceFromYouMeters =
      query.lat !== undefined && query.lng !== undefined
        ? Math.round(haversineMeters({ lat: query.lat, lng: query.lng }, stop))
        : undefined;

    return {
      route: {
        code: route.code,
        routeNumber: route.routeNumber,
        name: route.name,
      },
      direction: query.direction,
      stop: {
        id: stop.id,
        name: stop.name,
        lat: stop.lat,
        lng: stop.lng,
        distanceFromYouMeters,
      },
      buses,
    };
  }

  async findNearestBusesLive(query: NearestBusQueryDto) {
    const base = this.findNearestBuses(query);
    if (!this.mlEta || base.buses.length === 0) return base;

    const route = this.routes.findByCode(query.routeCode);
    if (!route) return base;
    const path = this.getDirectionalPath(route, query.direction);

    const enrichedBuses = await Promise.all(
      base.buses.map(async (bus) => {
        if (bus.geofenceStatus === 'AT_STOP' || bus.distanceMeters === 0) {
          return bus;
        }
        const pos = this.positions.get(bus.busId);
        if (!pos) return bus;

        const mlPred = await this.mlEta!.predictBusToStopEtaLive({
          stops: path.stops,
          busProgressM: pos.progressM,
          targetStopId: base.stop.id,
          fallbackSpeedMps: pos.smoothedSpeedMps,
        });
        return {
          ...bus,
          mlEtaMinutes: mlPred.etaMinutes,
          mlEtaSeconds: mlPred.etaSeconds,
          etaModel: mlPred.etaModel,
        };
      }),
    );

    return {
      ...base,
      buses: enrichedBuses,
    };
  }

  getGtfsRtVehiclePositions() {
    const positions = this.findAll().filter((p) => p.connectionHealth !== 'OFFLINE');
    const occupancyMap = {
      low: 'FEW_SEATS_AVAILABLE',
      medium: 'STANDING_ROOM_ONLY',
      full: 'FULL',
    } as const;

    return {
      header: {
        gtfs_realtime_version: '2.0',
        incrementality: 'FULL_DATASET',
        timestamp: Math.floor(Date.now() / 1000),
      },
      entity: positions.map((pos) => ({
        id: pos.busId,
        vehicle: {
          trip: {
            route_id: pos.routeCode,
            direction_id: pos.direction === 'outbound' ? 0 : 1,
          },
          vehicle: {
            id: pos.busId,
            label: pos.plateNumber,
          },
          position: {
            latitude: pos.lat,
            longitude: pos.lng,
            bearing: pos.headingDeg ?? 0,
            speed: pos.smoothedSpeedMps,
          },
          current_stop_sequence: 0,
          stop_id: pos.nextStop?.id,
          current_status: pos.geofenceStatus === 'AT_STOP' ? 'STOPPED_AT' : 'IN_TRANSIT_TO',
          occupancy_status: pos.crowdLevel ? occupancyMap[pos.crowdLevel] : 'MANY_SEATS_AVAILABLE',
          timestamp: Math.floor(new Date(pos.updatedAt).getTime() / 1000),
          telemetry_source: pos.source,
          is_simulated: pos.isSimulated,
        },
      })),
    };
  }

  private resolveStop(path: DirectionalPath, query: NearestBusQueryDto): PathStop {
    if (query.stopId) {
      const stop = path.stops.find((s) => s.id === query.stopId);
      if (!stop) throw new NotFoundException('Stop not found on this route');
      return stop;
    }
    if (query.lat !== undefined && query.lng !== undefined) {
      const here: PathPoint = { lat: query.lat, lng: query.lng };
      return path.stops.reduce((best, s) =>
        haversineMeters(here, s) < haversineMeters(here, best) ? s : best,
      );
    }
    throw new BadRequestException('Provide stopId, or both lat and lng');
  }
}
