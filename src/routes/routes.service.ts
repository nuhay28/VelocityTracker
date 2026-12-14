import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { StateStoreService } from '../common/persistence/state-store.service.js';
import { haversineMeters } from '../common/utils/geo.util.js';
import { CreateRouteDto } from './dto/create-route.dto.js';
import { ListRoutesQueryDto } from './dto/list-routes-query.dto.js';
import { SearchStopsQueryDto } from './dto/search-stops-query.dto.js';
import {
  BusRoute,
  CatalogStop,
  RouteDirection,
  ServiceWindow,
  Stop,
  Terminal,
} from './route.interface.js';

interface RawDirection {
  directionId: 0 | 1;
  headsign: string;
  origin: string;
  destination: string;
  distanceKm: number;
  shapeSource?: string;
  stops: string[];
  shape: [number, number][];
}

interface RawRoute {
  id: string;
  code: string;
  routeNumber: string;
  operator: string;
  name: string;
  origin: string;
  destination: string;
  distanceKm: number;
  fareEtb?: number;
  serviceWindow?: ServiceWindow;
  headwayMinutes?: number;
  color?: string;
  directions: RawDirection[];
}

interface RawCatalogStop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  isTerminal?: boolean;
  corridor?: string;
  routesServing?: string[];
  operators?: string[];
  gtfsStopIds?: string[];
}

interface RawTerminal {
  id: string;
  name: string;
  nameAm?: string;
  aliases?: string[];
  lat: number;
  lng: number;
  corridor?: string;
  landmarkHint?: string;
  plusCode?: string;
  googleHubName?: string;
  networkRole?: string;
  primaryStopId?: string;
  stopIds?: string[];
  routesServing?: string[];
  routeCount?: number;
}

interface RawAddisTransitDataset {
  terminals?: RawTerminal[];
  stops?: RawCatalogStop[];
  routes?: RawRoute[];
}

@Injectable()
export class RoutesService {
  private readonly logger = new Logger(RoutesService.name);
  private readonly byId = new Map<string, BusRoute>();
  private readonly byCode = new Map<string, BusRoute>();
  private readonly byRouteNumber = new Map<string, BusRoute>();
  private readonly stopById = new Map<string, CatalogStop>();
  private readonly terminalById = new Map<string, Terminal>();
  private readonly routeCreatedListeners: Array<(route: BusRoute) => void> = [];
  private readonly customRouteIds = new Set<string>();

  constructor(@Optional() private readonly store?: StateStoreService) {
    this.loadDataset();
    this.restoreCustomRoutes();
  }

  onRouteCreated(listener: (route: BusRoute) => void): void {
    this.routeCreatedListeners.push(listener);
  }

  create(dto: CreateRouteDto): BusRoute {
    if (this.findByCode(dto.code)) {
      throw new ConflictException('Route code already exists');
    }

    const outboundStops: Stop[] = dto.stops.map((s, i) => ({
      id: randomUUID(),
      name: s.name,
      lat: s.lat,
      lng: s.lng,
      order: i + 1,
    }));
    const inboundStops: Stop[] = [...outboundStops]
      .reverse()
      .map((s, i) => ({
        id: s.id,
        name: s.name,
        lat: s.lat,
        lng: s.lng,
        order: i + 1,
      }));

    let distanceM = 0;
    for (let i = 1; i < outboundStops.length; i++) {
      distanceM += haversineMeters(outboundStops[i - 1], outboundStops[i]);
    }
    const distanceKm = Number((distanceM / 1000).toFixed(2));
    const origin = outboundStops[0].name;
    const destination = outboundStops[outboundStops.length - 1].name;

    const outboundShape: [number, number][] = outboundStops.map((s) => [s.lat, s.lng]);
    const inboundShape: [number, number][] = [...outboundShape].reverse();

    const route: BusRoute = {
      id: randomUUID(),
      code: dto.code.trim(),
      routeNumber: dto.code.trim(),
      operator: 'Custom',
      name: dto.name.trim(),
      origin,
      destination,
      distanceKm,
      headwayMinutes: 20,
      serviceWindow: { start: '05:30', end: '21:30' },
      color: '#0f766e',
      stops: outboundStops,
      directions: {
        outbound: {
          directionId: 0,
          direction: 'outbound',
          headsign: destination,
          origin,
          destination,
          distanceKm,
          shapeSource: 'stops',
          stops: outboundStops,
          shape: outboundShape,
        },
        inbound: {
          directionId: 1,
          direction: 'inbound',
          headsign: origin,
          origin: destination,
          destination: origin,
          distanceKm,
          shapeSource: 'stops',
          stops: inboundStops,
          shape: inboundShape,
        },
      },
    };

    this.registerRoute(route);
    this.customRouteIds.add(route.id);
    for (const stop of outboundStops) {
      if (!this.stopById.has(stop.id)) {
        this.stopById.set(stop.id, {
          id: stop.id,
          name: stop.name,
          lat: stop.lat,
          lng: stop.lng,
          isTerminal: false,
          corridor: route.name,
          routesServing: [route.code],
          operators: [route.operator],
        });
      }
    }
    this.persistCustomRoutes();
    for (const listener of this.routeCreatedListeners) {
      listener(route);
    }
    return route;
  }

  /** Creates a BusRoute reusing existing verified stops by ID (preserving canonical segment IDs). */
  createFromStopIds(input: {
    code: string;
    name: string;
    orderedStopIds: string[];
    operator?: string;
    headwayMinutes?: number;
    color?: string;
    segmentShapes?: [number, number][][];
  }): BusRoute {
    if (this.findByCode(input.code)) {
      throw new ConflictException('Route code already exists');
    }

    const outboundStops: Stop[] = input.orderedStopIds.map((stopId, i) => {
      const cat = this.stopById.get(stopId);
      if (!cat) {
        throw new NotFoundException(`Stop '${stopId}' not found`);
      }
      return {
        id: cat.id,
        name: cat.name,
        lat: cat.lat,
        lng: cat.lng,
        order: i + 1,
        isTerminal: cat.isTerminal,
        corridor: cat.corridor,
        routesServing: cat.routesServing,
        operators: cat.operators,
      };
    });

    const inboundStops: Stop[] = [...outboundStops]
      .reverse()
      .map((s, i) => ({
        ...s,
        order: i + 1,
      }));

    const outboundShape: [number, number][] = [];
    if (input.segmentShapes && input.segmentShapes.length > 0) {
      for (const segShape of input.segmentShapes) {
        for (const pt of segShape) {
          const prev = outboundShape[outboundShape.length - 1];
          if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
            outboundShape.push(pt);
          }
        }
      }
    } else {
      for (const s of outboundStops) {
        outboundShape.push([s.lat, s.lng]);
      }
    }

    let distanceM = 0;
    for (let i = 1; i < outboundShape.length; i++) {
      distanceM += haversineMeters(
        { lat: outboundShape[i - 1][0], lng: outboundShape[i - 1][1] },
        { lat: outboundShape[i][0], lng: outboundShape[i][1] },
      );
    }
    const distanceKm = Number((distanceM / 1000).toFixed(2));
    const origin = outboundStops[0].name;
    const destination = outboundStops[outboundStops.length - 1].name;

    const route: BusRoute = {
      id: randomUUID(),
      code: input.code.trim(),
      routeNumber: input.code.trim(),
      operator: input.operator?.trim() || 'VelocityTrack',
      name: input.name.trim(),
      origin,
      destination,
      distanceKm,
      headwayMinutes: input.headwayMinutes ?? 15,
      serviceWindow: { start: '05:30', end: '21:30' },
      color: input.color?.trim() || '#059669',
      stops: outboundStops,
      directions: {
        outbound: {
          directionId: 0,
          direction: 'outbound',
          headsign: destination,
          origin,
          destination,
          distanceKm,
          shapeSource: 'composed_graph',
          stops: outboundStops,
          shape: outboundShape,
        },
        inbound: {
          directionId: 1,
          direction: 'inbound',
          headsign: origin,
          origin: destination,
          destination: origin,
          distanceKm,
          shapeSource: 'composed_graph',
          stops: inboundStops,
          shape: [...outboundShape].reverse(),
        },
      },
    };

    this.registerRoute(route);
    this.customRouteIds.add(route.id);
    this.persistCustomRoutes();
    for (const listener of this.routeCreatedListeners) {
      listener(route);
    }
    return route;
  }

  private restoreCustomRoutes(): void {
    if (!this.store?.isEnabled()) return;
    for (const route of this.store.getCustomRoutes()) {
      if (this.findByCode(route.code)) continue;
      this.registerRoute(route);
      this.customRouteIds.add(route.id);
      for (const stop of route.stops) {
        if (!this.stopById.has(stop.id)) {
          this.stopById.set(stop.id, {
            id: stop.id,
            name: stop.name,
            lat: stop.lat,
            lng: stop.lng,
            isTerminal: false,
            corridor: route.name,
            routesServing: [route.code],
            operators: [route.operator],
          });
        }
      }
    }
  }

  private persistCustomRoutes(): void {
    if (!this.store?.isEnabled()) return;
    const customRoutes: BusRoute[] = [];
    for (const id of this.customRouteIds) {
      const found = this.byId.get(id);
      if (found) customRoutes.push(found);
    }
    this.store.saveCustomRoutes(customRoutes);
  }

  findAll(query: ListRoutesQueryDto = {}): BusRoute[] {
    const search = query.search?.trim().toLowerCase();
    const operator = query.operator?.trim().toLowerCase();
    const includeShape = query.includeShape === true;

    const filtered = [...this.byId.values()].filter((route) => {
      if (operator && route.operator.toLowerCase() !== operator) {
        return false;
      }
      if (!search) return true;
      if (
        route.code.toLowerCase().includes(search) ||
        route.routeNumber.toLowerCase().includes(search) ||
        route.name.toLowerCase().includes(search) ||
        route.origin.toLowerCase().includes(search) ||
        route.destination.toLowerCase().includes(search)
      ) {
        return true;
      }
      return (
        route.directions.outbound.stops.some((s) => s.name.toLowerCase().includes(search)) ||
        route.directions.inbound.stops.some((s) => s.name.toLowerCase().includes(search))
      );
    });

    if (includeShape) return filtered;
    return filtered.map((route) => ({
      ...route,
      directions: {
        outbound: { ...route.directions.outbound, shape: [] },
        inbound: { ...route.directions.inbound, shape: [] },
      },
    }));
  }

  findOne(idOrCode: string): BusRoute {
    const direct = this.byId.get(idOrCode);
    if (direct) return direct;
    const byCode = this.findByCode(idOrCode);
    if (byCode) return byCode;
    throw new NotFoundException('Route not found');
  }

  findByCode(code: string): BusRoute | undefined {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return undefined;
    return (
      this.byCode.get(normalized) ??
      this.byRouteNumber.get(normalized) ??
      this.byRouteNumber.get(normalized.replace(/^0+/, ''))
    );
  }

  findStopById(stopId: string): CatalogStop | undefined {
    return this.stopById.get(stopId);
  }

  getAllStops(): CatalogStop[] {
    return [...this.stopById.values()];
  }

  getTerminals(): Terminal[] {
    return [...this.terminalById.values()].sort((a, b) => b.routeCount - a.routeCount);
  }

  searchStops(query: SearchStopsQueryDto): CatalogStop[] {
    const q = query.q?.trim().toLowerCase();
    const limit = query.limit ?? 30;
    const hasCoords = query.lat !== undefined && query.lng !== undefined;
    const refPoint = hasCoords ? { lat: query.lat as number, lng: query.lng as number } : null;

    let candidates = [...this.stopById.values()];
    if (q) {
      candidates = candidates.filter(
        (stop) =>
          stop.name.toLowerCase().includes(q) ||
          stop.corridor.toLowerCase().includes(q) ||
          stop.id.toLowerCase().includes(q) ||
          stop.routesServing.some((code) => code.toLowerCase().includes(q)),
      );
    }

    if (refPoint) {
      return candidates
        .map((stop) => ({
          ...stop,
          distanceMeters: Math.round(haversineMeters(refPoint, stop)),
        }))
        .sort((a, b) => a.distanceMeters - b.distanceMeters)
        .slice(0, limit);
    }

    if (q) {
      candidates.sort((a, b) => {
        const aName = a.name.toLowerCase();
        const bName = b.name.toLowerCase();
        const aExact = aName === q ? 0 : aName.startsWith(q) ? 1 : 2;
        const bExact = bName === q ? 0 : bName.startsWith(q) ? 1 : 2;
        if (aExact !== bExact) return aExact - bExact;
        return b.routesServing.length - a.routesServing.length;
      });
    } else {
      candidates.sort((a, b) => b.routesServing.length - a.routesServing.length);
    }

    return candidates.slice(0, limit);
  }

  getStats(): { routesCount: number; stopsCount: number; terminalsCount: number } {
    return {
      routesCount: this.byId.size,
      stopsCount: this.stopById.size,
      terminalsCount: this.terminalById.size,
    };
  }

  private registerRoute(route: BusRoute): void {
    this.byId.set(route.id, route);
    this.byCode.set(route.code.toUpperCase(), route);

    const routeNumKey = route.routeNumber.toUpperCase();
    const existing = this.byRouteNumber.get(routeNumKey);
    if (!existing || (existing.operator !== 'Anbessa' && route.operator === 'Anbessa')) {
      this.byRouteNumber.set(routeNumKey, route);
    }
  }

  private loadDataset(): void {
    const candidates = [
      join(import.meta.dirname, '..', '..', 'data', 'addis_transit_data.json'),
      join(process.cwd(), 'data', 'addis_transit_data.json'),
    ];
    const dataPath = candidates.find((p) => existsSync(p));
    if (!dataPath) {
      this.logger.warn('addis_transit_data.json not found; falling back to minimal Route 56 seed');
      this.seedFallbackRoute56();
      return;
    }

    const raw = JSON.parse(readFileSync(dataPath, 'utf8')) as RawAddisTransitDataset;

    for (const rawStop of raw.stops ?? []) {
      this.stopById.set(rawStop.id, {
        id: rawStop.id,
        name: rawStop.name,
        lat: rawStop.lat,
        lng: rawStop.lng,
        isTerminal: Boolean(rawStop.isTerminal),
        corridor: rawStop.corridor ?? 'Addis Ababa',
        routesServing: rawStop.routesServing ?? [],
        operators: rawStop.operators ?? [],
        gtfsStopIds: rawStop.gtfsStopIds,
      });
    }

    for (const rawTerminal of raw.terminals ?? []) {
      const routesServing = rawTerminal.routesServing ?? [];
      this.terminalById.set(rawTerminal.id, {
        id: rawTerminal.id,
        name: rawTerminal.name,
        nameAm: rawTerminal.nameAm,
        aliases: rawTerminal.aliases ?? [],
        lat: rawTerminal.lat,
        lng: rawTerminal.lng,
        corridor: rawTerminal.corridor ?? 'Addis Ababa',
        landmarkHint: rawTerminal.landmarkHint ?? '',
        plusCode: rawTerminal.plusCode,
        googleHubName: rawTerminal.googleHubName,
        networkRole: rawTerminal.networkRole,
        primaryStopId: rawTerminal.primaryStopId ?? rawTerminal.stopIds?.[0] ?? '',
        stopIds: rawTerminal.stopIds ?? [],
        routesServing,
        routeCount: rawTerminal.routeCount ?? routesServing.length,
      });
    }

    for (const rawRoute of raw.routes ?? []) {
      const d0 = rawRoute.directions.find((d) => d.directionId === 0) ?? rawRoute.directions[0];
      const d1 = rawRoute.directions.find((d) => d.directionId === 1) ?? d0;
      if (!d0) continue;

      const outbound = this.buildDirection(0, 'outbound', d0);
      const inbound = d1 === d0
        ? this.reverseDirection(outbound)
        : this.buildDirection(1, 'inbound', d1);

      const route: BusRoute = {
        id: rawRoute.id,
        code: rawRoute.code,
        routeNumber: rawRoute.routeNumber,
        operator: rawRoute.operator,
        name: rawRoute.name,
        origin: rawRoute.origin,
        destination: rawRoute.destination,
        distanceKm: rawRoute.distanceKm,
        fareEtb: rawRoute.fareEtb,
        headwayMinutes: rawRoute.headwayMinutes ?? 30,
        serviceWindow: rawRoute.serviceWindow ?? { start: '05:30', end: '21:30' },
        color: rawRoute.color ?? '#1779c2',
        stops: outbound.stops,
        directions: { outbound, inbound },
      };
      this.registerRoute(route);
    }

    this.logger.log(
      `Loaded ${this.byId.size} routes, ${this.stopById.size} stops, ${this.terminalById.size} terminals`,
    );
  }

  private buildDirection(
    directionId: 0 | 1,
    direction: 'outbound' | 'inbound',
    rawDir: RawDirection,
  ): RouteDirection {
    const stops: Stop[] = [];
    rawDir.stops.forEach((stopId, idx) => {
      const cat = this.stopById.get(stopId);
      if (!cat) return;
      stops.push({
        id: cat.id,
        name: cat.name,
        lat: cat.lat,
        lng: cat.lng,
        order: idx + 1,
        isTerminal: cat.isTerminal,
        corridor: cat.corridor,
        routesServing: cat.routesServing,
        operators: cat.operators,
      });
    });

    const shape: [number, number][] =
      rawDir.shape?.length >= 2
        ? rawDir.shape
        : stops.map((s) => [s.lat, s.lng]);

    return {
      directionId,
      direction,
      headsign: rawDir.headsign,
      origin: rawDir.origin,
      destination: rawDir.destination,
      distanceKm: rawDir.distanceKm,
      shapeSource: rawDir.shapeSource,
      stops,
      shape,
    };
  }

  private reverseDirection(outbound: RouteDirection): RouteDirection {
    const reversedStops = [...outbound.stops]
      .reverse()
      .map((s, idx) => ({ ...s, order: idx + 1 }));
    return {
      directionId: 1,
      direction: 'inbound',
      headsign: outbound.origin,
      origin: outbound.destination,
      destination: outbound.origin,
      distanceKm: outbound.distanceKm,
      shapeSource: outbound.shapeSource,
      stops: reversedStops,
      shape: [...outbound.shape].reverse(),
    };
  }

  private seedFallbackRoute56(): void {
    this.create({
      code: '56',
      name: 'Shiromeda - Saris',
      stops: [
        { name: 'Shiromeda', lat: 9.0585, lng: 38.748 },
        { name: 'Piassa', lat: 9.0347, lng: 38.75 },
        { name: 'Arat Kilo', lat: 9.0345, lng: 38.7625 },
        { name: 'Meskel Square', lat: 9.0105, lng: 38.7615 },
        { name: 'Lancha', lat: 9.001, lng: 38.765 },
        { name: 'Gotera', lat: 8.9917, lng: 38.7648 },
        { name: 'Saris Abo', lat: 8.965, lng: 38.7635 },
        { name: 'Saris', lat: 8.954, lng: 38.765 },
      ],
    });
  }
}
