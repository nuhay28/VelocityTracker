import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { CreateRouteDto } from './dto/create-route.dto.js';
import { BusRoute } from './route.interface.js';

@Injectable()
export class RoutesService {
  private readonly routes = new Map<string, BusRoute>();

  constructor() {
    this.seed();
  }

  create(dto: CreateRouteDto): BusRoute {
    if (this.findByCode(dto.code)) {
      throw new ConflictException('Route code already exists');
    }
    const route: BusRoute = {
      id: randomUUID(),
      code: dto.code,
      name: dto.name,
      stops: dto.stops.map((s, i) => ({ id: randomUUID(), order: i + 1, ...s })),
    };
    this.routes.set(route.id, route);
    return route;
  }

  findAll(): BusRoute[] {
    return [...this.routes.values()];
  }

  findOne(id: string): BusRoute {
    const route = this.routes.get(id);
    if (!route) throw new NotFoundException('Route not found');
    return route;
  }

  findByCode(code: string): BusRoute | undefined {
    return [...this.routes.values()].find((r) => r.code === code);
  }

  private seed() {
    // Approximate stops and coordinates: verify on openstreetmap.org before the demo.
    // Listed in outbound order (Shiromeda -> Saris).
    this.create({
      code: '56',
      name: 'Shiromeda - Saris',
      stops: [
        { name: 'Shiromeda', lat: 9.0585, lng: 38.7480 },
        { name: 'Piassa', lat: 9.0347, lng: 38.7500 },
        { name: 'Arat Kilo', lat: 9.0345, lng: 38.7625 },
        { name: 'Meskel Square', lat: 9.0105, lng: 38.7615 },
        { name: 'Lancha', lat: 9.0010, lng: 38.7650 },
        { name: 'Gotera', lat: 8.9917, lng: 38.7648 },
        { name: 'Saris Abo', lat: 8.9650, lng: 38.7635 },
        { name: 'Saris', lat: 8.9540, lng: 38.7650 },
      ],
    });
  }
}