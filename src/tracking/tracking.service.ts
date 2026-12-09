import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { haversineMeters, PathPoint } from '../common/utils/geo.util.js';
import { RoutesService } from '../routes/routes.service.js';
import { BusPosition } from './bus-position.interface.js';
import { NearestBusQueryDto } from './dto/nearest-bus-query.dto.js';
import { buildDirectionalPath, DirectionalPath } from './path.util.js';

type PathStop = DirectionalPath['stops'][number];

@Injectable()
export class TrackingService {
  private readonly positions = new Map<string, BusPosition>();

  constructor(private readonly routes: RoutesService) {}

  update(position: BusPosition): BusPosition {
    this.positions.set(position.busId, position);
    return position;
  }

  findAll(routeCode?: string): BusPosition[] {
    const all = [...this.positions.values()];
    return routeCode ? all.filter((p) => p.routeCode === routeCode) : all;
  }

  findNearestBuses(query: NearestBusQueryDto) {
    const route = this.routes.findByCode(query.routeCode);
    if (!route) throw new NotFoundException('Route not found');

    const path = buildDirectionalPath(route.stops, query.direction);
    const stop = this.resolveStop(path, query);

    const buses = this.findAll(route.code)
      .filter((p) => p.direction === query.direction)
      .map((position) => ({ position, distanceM: stop.offsetM - position.progressM }))
      .filter((x) => x.distanceM >= 0) // negative means the bus already passed the stop
      .sort((a, b) => a.distanceM - b.distanceM)
      .map(({ position, distanceM }) => ({
        busId: position.busId,
        plateNumber: position.plateNumber,
        distanceMeters: Math.round(distanceM),
        etaMinutes: Math.round(distanceM / Math.max(position.speedMps, 1) / 60),
        lat: position.lat,
        lng: position.lng,
      }));

    const distanceFromYouMeters =
      query.lat !== undefined && query.lng !== undefined
        ? Math.round(haversineMeters({ lat: query.lat, lng: query.lng }, stop))
        : undefined;

    return {
      route: { code: route.code, name: route.name },
      direction: query.direction,
      stop: { id: stop.id, name: stop.name, lat: stop.lat, lng: stop.lng, distanceFromYouMeters },
      buses,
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