import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import type { BusDirection } from '../buses/bus.interface.js';
import { haversineMeters } from '../common/utils/geo.util.js';
import type { BusRoute, RouteDirection, Stop } from '../routes/route.interface.js';
import { RoutesService } from '../routes/routes.service.js';
import { buildDirectionalPath, slicePathShape } from '../tracking/path.util.js';
import type { ComposeRouteDto } from './dto/compose-route.dto.js';
import type { QuerySegmentsDto } from './dto/query-segments.dto.js';
import type {
  CanonicalStop,
  ComposeRouteResult,
  CorridorSegment,
  GraphStats,
} from './graph.interface.js';

/** Deterministic elevation estimate (meters ASL) across Addis Ababa's north-south slope. */
export function estimateAddisElevationM(lat: number, lng: number): number {
  return Math.round(2340 + (lat - 9.0105) * 4200 - Math.max(0, lng - 38.77) * 800);
}

export function makeSegmentId(fromStopId: string, toStopId: string): string {
  return `${fromStopId}->${toStopId}`;
}

@Injectable()
export class GraphService implements OnModuleInit {
  private readonly logger = new Logger(GraphService.name);
  private readonly canonicalStops = new Map<string, CanonicalStop>();
  private readonly corridorSegments = new Map<string, CorridorSegment>();
  private listenerRegistered = false;

  constructor(private readonly routes: RoutesService) {
    this.buildInitialGraph();
  }

  onModuleInit(): void {
    if (!this.listenerRegistered) {
      this.listenerRegistered = true;
      this.routes.onRouteCreated((route) => {
        this.indexRoute(route);
      });
    }
  }

  getCanonicalStop(stopId: string): CanonicalStop | undefined {
    return this.canonicalStops.get(stopId);
  }

  getSegment(segmentId: string): CorridorSegment | undefined {
    return this.corridorSegments.get(segmentId);
  }

  getAllSegments(): CorridorSegment[] {
    return [...this.corridorSegments.values()];
  }

  getSharedSegments(minRoutes = 2): CorridorSegment[] {
    return [...this.corridorSegments.values()].filter(
      (seg) => this.distinctRouteCount(seg) >= minRoutes,
    );
  }

  getStats(): GraphStats {
    const all = [...this.corridorSegments.values()];
    const shared = all.filter((seg) => this.distinctRouteCount(seg) >= 2);
    const topSharedSegments = [...shared]
      .sort((a, b) => {
        const diff = b.sharedByRoutes.length - a.sharedByRoutes.length;
        return diff !== 0 ? diff : b.distanceMeters - a.distanceMeters;
      })
      .slice(0, 20);

    return {
      totalStops: this.canonicalStops.size,
      totalSegments: this.corridorSegments.size,
      sharedMultiRouteSegments: shared.length,
      topSharedSegments,
    };
  }

  querySegments(query: QuerySegmentsDto): CorridorSegment[] {
    const q = query.q?.trim().toLowerCase();
    const sharedOnly = query.sharedOnly === true;
    const limit = query.limit ?? 50;

    let list = [...this.corridorSegments.values()];
    if (sharedOnly) {
      list = list.filter((seg) => this.distinctRouteCount(seg) >= 2);
    }
    if (q) {
      list = list.filter(
        (seg) =>
          seg.segmentId.toLowerCase().includes(q) ||
          seg.fromName.toLowerCase().includes(q) ||
          seg.toName.toLowerCase().includes(q) ||
          seg.sharedByRoutes.some((ref) => ref.routeCode.toLowerCase().includes(q)),
      );
    }

    list.sort((a, b) => b.sharedByRoutes.length - a.sharedByRoutes.length);
    return list.slice(0, limit);
  }

  composeRoute(dto: ComposeRouteDto): ComposeRouteResult {
    if (dto.orderedStopIds.length < 2) {
      throw new BadRequestException('orderedStopIds must contain at least 2 stops');
    }

    const resolvedStops = dto.orderedStopIds.map((stopId) => {
      const cat = this.routes.findStopById(stopId);
      if (!cat) {
        throw new NotFoundException(`Stop '${stopId}' not found`);
      }
      return cat;
    });

    for (let i = 1; i < resolvedStops.length; i++) {
      if (resolvedStops[i].id === resolvedStops[i - 1].id) {
        throw new BadRequestException(`Duplicate consecutive stop '${resolvedStops[i].id}'`);
      }
    }

    let reusedSegmentsCount = 0;
    let newSegmentsCount = 0;
    const segmentShapes: [number, number][][] = [];
    const pairIds: string[] = [];

    for (let i = 0; i < resolvedStops.length - 1; i++) {
      const from = resolvedStops[i];
      const to = resolvedStops[i + 1];
      const segId = makeSegmentId(from.id, to.id);
      pairIds.push(segId);

      const existing = this.corridorSegments.get(segId);
      if (existing) {
        reusedSegmentsCount++;
        segmentShapes.push(existing.shape);
      } else {
        newSegmentsCount++;
        segmentShapes.push([
          [from.lat, from.lng],
          [to.lat, to.lng],
        ]);
      }
    }

    if (!this.listenerRegistered) {
      this.onModuleInit();
    }

    const route = this.routes.createFromStopIds({
      code: dto.code,
      name: dto.name,
      orderedStopIds: dto.orderedStopIds,
      operator: dto.operator,
      headwayMinutes: dto.headwayMinutes,
      color: dto.color,
      segmentShapes,
    });

    // Ensure indexed immediately even if listener wasn't attached externally
    this.indexRoute(route);

    const segments = pairIds
      .map((id) => this.corridorSegments.get(id))
      .filter((seg): seg is CorridorSegment => seg !== undefined);

    return {
      route,
      reusedSegmentsCount,
      newSegmentsCount,
      segments,
    };
  }

  private distinctRouteCount(seg: CorridorSegment): number {
    return new Set(seg.sharedByRoutes.map((ref) => ref.routeCode)).size;
  }

  private buildInitialGraph(): void {
    for (const stop of this.routes.getAllStops()) {
      this.canonicalStops.set(stop.id, {
        stopId: stop.id,
        name: stop.name,
        lat: stop.lat,
        lng: stop.lng,
        isTerminal: stop.isTerminal,
        corridor: stop.corridor,
        routesServing: [...stop.routesServing],
        operators: [...stop.operators],
        elevationApproxM: estimateAddisElevationM(stop.lat, stop.lng),
      });
    }

    for (const route of this.routes.findAll({ includeShape: true })) {
      this.indexRoute(route);
    }

    this.logger.log(
      `Indexed ${this.canonicalStops.size} canonical stops and ${this.corridorSegments.size} directed corridor segments`,
    );
  }

  private indexRoute(route: BusRoute): void {
    for (const direction of ['outbound', 'inbound'] as const) {
      const dirData: RouteDirection = route.directions[direction];
      if (dirData.stops.length < 2) continue;

      const path = buildDirectionalPath(route, direction);
      for (let i = 0; i < dirData.stops.length - 1; i++) {
        const fromStop = dirData.stops[i];
        const toStop = dirData.stops[i + 1];
        this.ensureCanonicalStop(fromStop, route.code, route.operator);
        this.ensureCanonicalStop(toStop, route.code, route.operator);

        const fromOffsetM = path.stops[i]?.offsetM ?? 0;
        const toOffsetM = path.stops[i + 1]?.offsetM ?? fromOffsetM;
        const rawDist = Math.max(
          haversineMeters(fromStop, toStop),
          toOffsetM - fromOffsetM,
        );
        const shape = slicePathShape(path, fromOffsetM, toOffsetM);
        this.upsertSegment(
          fromStop,
          toStop,
          Math.round(rawDist),
          shape.length >= 2 ? shape : [[fromStop.lat, fromStop.lng], [toStop.lat, toStop.lng]],
          route.code,
          direction,
        );
      }
    }
  }

  private ensureCanonicalStop(stop: Stop, routeCode: string, operator: string): void {
    let existing = this.canonicalStops.get(stop.id);
    if (!existing) {
      existing = {
        stopId: stop.id,
        name: stop.name,
        lat: stop.lat,
        lng: stop.lng,
        isTerminal: Boolean(stop.isTerminal),
        corridor: stop.corridor ?? 'Addis Ababa',
        routesServing: [...(stop.routesServing ?? [])],
        operators: [...(stop.operators ?? [])],
        elevationApproxM: estimateAddisElevationM(stop.lat, stop.lng),
      };
      this.canonicalStops.set(stop.id, existing);
    }
    if (!existing.routesServing.includes(routeCode)) {
      existing.routesServing.push(routeCode);
    }
    if (!existing.operators.includes(operator)) {
      existing.operators.push(operator);
    }
  }

  private upsertSegment(
    fromStop: Stop,
    toStop: Stop,
    distanceMeters: number,
    shape: [number, number][],
    routeCode: string,
    direction: BusDirection,
  ): void {
    const segmentId = makeSegmentId(fromStop.id, toStop.id);
    let seg = this.corridorSegments.get(segmentId);
    if (!seg) {
      const elevFrom = estimateAddisElevationM(fromStop.lat, fromStop.lng);
      const elevTo = estimateAddisElevationM(toStop.lat, toStop.lng);
      seg = {
        segmentId,
        fromStopId: fromStop.id,
        toStopId: toStop.id,
        fromName: fromStop.name,
        toName: toStop.name,
        distanceMeters: Math.max(10, distanceMeters),
        elevationGainM: Number((elevTo - elevFrom).toFixed(1)),
        shape,
        sharedByRoutes: [],
      };
      this.corridorSegments.set(segmentId, seg);
    }

    const alreadyLinked = seg.sharedByRoutes.some(
      (ref) => ref.routeCode === routeCode && ref.direction === direction,
    );
    if (!alreadyLinked) {
      seg.sharedByRoutes.push({ routeCode, direction });
    }
  }
}
