import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { BusDirection } from '../buses/bus.interface.js';
import { haversineMeters, PathPoint } from '../common/utils/geo.util.js';
import type { BusRoute, Stop } from '../routes/route.interface.js';
import { RoutesService } from '../routes/routes.service.js';
import type { TripPlanQueryDto } from './dto/trip-plan-query.dto.js';
import { slicePathShape } from './path.util.js';
import type { TripItinerary, TripLeg } from './telemetry.interface.js';
import { TrackingService } from './tracking.service.js';

interface RouteStopNode {
  id: number;
  routeId: string;
  routeCode: string;
  routeName: string;
  headwayMinutes: number;
  direction: BusDirection;
  stopIndex: number;
  stop: Stop;
  offsetM: number;
}

interface GraphEdge {
  to: number;
  type: 'RIDE' | 'TRANSFER';
  costSec: number;
  distM: number;
  waitSec: number;
}

interface HeapItem {
  stateIdx: number;
  nodeId: number;
  transfers: number;
  cost: number;
}

class MinHeap {
  private readonly items: HeapItem[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: HeapItem): void {
    this.items.push(item);
    this.bubbleUp(this.items.length - 1);
  }

  pop(): HeapItem | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0 && last) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(idx: number): void {
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[parent].cost <= this.items[i].cost) break;
      [this.items[parent], this.items[i]] = [this.items[i], this.items[parent]];
      i = parent;
    }
  }

  private sinkDown(idx: number): void {
    let i = idx;
    const len = this.items.length;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let smallest = i;
      if (left < len && this.items[left].cost < this.items[smallest].cost) smallest = left;
      if (right < len && this.items[right].cost < this.items[smallest].cost) smallest = right;
      if (smallest === i) break;
      [this.items[smallest], this.items[i]] = [this.items[i], this.items[smallest]];
      i = smallest;
    }
  }
}

const CELL_METERS = 250;
const D_LAT = CELL_METERS / 111_195;
const D_LNG = CELL_METERS / (111_195 * Math.cos((9.01 * Math.PI) / 180));
const TRANSFER_PENALTY_SEC = 180;
const AVG_BUS_SPEED_MPS = 4.8;
const DWELL_SEC = 20;

@Injectable()
export class PlannerService implements OnModuleInit {
  private readonly logger = new Logger(PlannerService.name);
  private readonly nodes: RouteStopNode[] = [];
  private readonly edges: GraphEdge[][] = [];
  private readonly grid = new Map<string, number[]>();
  private readonly nodesByStopId = new Map<string, number[]>();
  private built = false;

  constructor(
    private readonly routes: RoutesService,
    private readonly tracking: TrackingService,
  ) {}

  onModuleInit(): void {
    this.ensureGraphBuilt();
    this.routes.onRouteCreated((route) => {
      this.addRouteToGraph(route, true);
    });
  }

  ensureGraphBuilt(): void {
    if (this.built) return;
    const startedAt = Date.now();
    const allRoutes = this.routes.findAll({ includeShape: true });
    for (const route of allRoutes) {
      this.addRouteToGraph(route, false);
    }
    for (let i = 0; i < this.nodes.length; i++) {
      this.linkTransferEdgesForNode(i, false);
    }
    this.built = true;
    this.logger.log(
      `Transit planner graph built: ${this.nodes.length} route-stop nodes in ${Date.now() - startedAt}ms`,
    );
  }

  addRouteToGraph(route: BusRoute, linkBidirectional: boolean): void {
    for (const direction of ['outbound', 'inbound'] as const) {
      const path = this.tracking.getDirectionalPath(route, direction);
      const startNodeId = this.nodes.length;

      path.stops.forEach((stop, stopIndex) => {
        const nodeId = this.nodes.length;
        this.nodes.push({
          id: nodeId,
          routeId: route.id,
          routeCode: route.code,
          routeName: route.name,
          headwayMinutes: route.headwayMinutes,
          direction,
          stopIndex,
          stop,
          offsetM: stop.offsetM,
        });
        this.edges.push([]);
        this.indexNode(nodeId, stop);

        if (stopIndex > 0) {
          const prevNode = this.nodes[nodeId - 1];
          const distM = Math.max(50, stop.offsetM - prevNode.offsetM);
          const costSec = distM / AVG_BUS_SPEED_MPS + DWELL_SEC;
          this.edges[nodeId - 1].push({
            to: nodeId,
            type: 'RIDE',
            costSec,
            distM,
            waitSec: 0,
          });
        }
      });

      if (linkBidirectional) {
        for (let id = startNodeId; id < this.nodes.length; id++) {
          this.linkTransferEdgesForNode(id, true);
        }
      }
    }
  }

  planTrip(query: TripPlanQueryDto): TripItinerary[] {
    this.ensureGraphBuilt();
    const origin = this.resolveEndpoint(query.fromStopId, query.fromLat, query.fromLng, 'origin');
    const dest = this.resolveEndpoint(query.toStopId, query.toLat, query.toLng, 'destination');
    const maxTransfers = Math.min(2, Math.max(0, query.maxTransfers ?? 1));
    const maxWalkMeters = Math.min(2000, Math.max(100, query.maxWalkMeters ?? 800));

    const startCandidates = this.findCandidateNodes(origin.point, origin.stopId, maxWalkMeters);
    const targetCandidates = this.findCandidateNodes(dest.point, dest.stopId, maxWalkMeters);

    if (startCandidates.length === 0 || targetCandidates.length === 0) {
      return [];
    }

    const targetWalkMap = new Map<number, number>();
    for (const item of targetCandidates) {
      targetWalkMap.set(item.nodeId, item.walkMeters);
    }

    const stateStride = maxTransfers + 1;
    const totalStates = this.nodes.length * stateStride;
    const bestCost = new Float64Array(totalStates).fill(Number.POSITIVE_INFINITY);
    const parentState = new Int32Array(totalStates).fill(-1);
    const parentEdgeType = new Uint8Array(totalStates); // 0 = start, 1 = RIDE, 2 = TRANSFER
    const parentEdgeDist = new Float32Array(totalStates);
    const parentEdgeWait = new Float32Array(totalStates);
    const startWalkArr = new Float32Array(totalStates);

    const heap = new MinHeap();
    for (const start of startCandidates) {
      const node = this.nodes[start.nodeId];
      const stateIdx = start.nodeId * stateStride;
      const initialWaitSec = Math.min(300, Math.round((node.headwayMinutes * 60) / 4));
      const cost = start.walkMeters + initialWaitSec;
      if (cost < bestCost[stateIdx]) {
        bestCost[stateIdx] = cost;
        startWalkArr[stateIdx] = start.walkMeters;
        parentEdgeWait[stateIdx] = initialWaitSec;
        heap.push({ stateIdx, nodeId: start.nodeId, transfers: 0, cost });
      }
    }

    const goalHits: Array<{ stateIdx: number; totalCost: number; transfers: number }> = [];
    let bestGoalCost = Number.POSITIVE_INFINITY;

    while (heap.size > 0) {
      const curr = heap.pop();
      if (!curr) break;
      if (curr.cost > bestCost[curr.stateIdx]) continue;
      if (goalHits.length >= 24 && curr.cost > bestGoalCost * 2.2) break;

      const destWalk = targetWalkMap.get(curr.nodeId);
      if (destWalk !== undefined) {
        const totalCost = curr.cost + destWalk;
        if (totalCost < bestGoalCost) bestGoalCost = totalCost;
        goalHits.push({ stateIdx: curr.stateIdx, totalCost, transfers: curr.transfers });
      }

      const adj = this.edges[curr.nodeId];
      for (const edge of adj) {
        const nextTransfers = edge.type === 'TRANSFER' ? curr.transfers + 1 : curr.transfers;
        if (nextTransfers > maxTransfers) continue;
        const nextStateIdx = edge.to * stateStride + nextTransfers;
        const nextCost = curr.cost + edge.costSec;
        if (nextCost < bestCost[nextStateIdx]) {
          bestCost[nextStateIdx] = nextCost;
          parentState[nextStateIdx] = curr.stateIdx;
          parentEdgeType[nextStateIdx] = edge.type === 'RIDE' ? 1 : 2;
          parentEdgeDist[nextStateIdx] = edge.distM;
          parentEdgeWait[nextStateIdx] = edge.waitSec;
          heap.push({
            stateIdx: nextStateIdx,
            nodeId: edge.to,
            transfers: nextTransfers,
            cost: nextCost,
          });
        }
      }
    }

    goalHits.sort((a, b) => a.totalCost - b.totalCost);

    const pickedBySig = new Map<string, TripItinerary>();
    let bestDirect: TripItinerary | null = null;

    for (const hit of goalHits) {
      const itinerary = this.reconstructItinerary(
        hit.stateIdx,
        stateStride,
        parentState,
        parentEdgeType,
        parentEdgeDist,
        parentEdgeWait,
        startWalkArr,
        targetWalkMap,
      );
      if (!itinerary) continue;

      const busLegs = itinerary.legs.filter((l) => l.type === 'BUS');
      if (busLegs.length === 0) continue;

      const sig = busLegs.map((l) => `${l.routeCode}:${l.direction}`).join('>');
      if (!pickedBySig.has(sig)) {
        pickedBySig.set(sig, itinerary);
      }
      if (itinerary.transfers === 0 && !bestDirect) {
        bestDirect = itinerary;
      }
      if (pickedBySig.size >= 5 && bestDirect) break;
    }

    const top = [...pickedBySig.values()].slice(0, 3);
    if (bestDirect && !top.some((it) => it.id === bestDirect.id)) {
      top.pop();
      top.push(bestDirect);
      top.sort((a, b) => a.totalDurationSeconds - b.totalDurationSeconds);
    }
    return top;
  }

  private reconstructItinerary(
    goalStateIdx: number,
    stateStride: number,
    parentState: Int32Array,
    parentEdgeType: Uint8Array,
    parentEdgeDist: Float32Array,
    parentEdgeWait: Float32Array,
    startWalkArr: Float32Array,
    targetWalkMap: Map<number, number>,
  ): TripItinerary | null {
    const chain: Array<{
      stateIdx: number;
      nodeId: number;
      edgeType: number;
      edgeDist: number;
      edgeWait: number;
    }> = [];

    let cur = goalStateIdx;
    while (cur !== -1) {
      const nodeId = Math.floor(cur / stateStride);
      chain.push({
        stateIdx: cur,
        nodeId,
        edgeType: parentEdgeType[cur],
        edgeDist: parentEdgeDist[cur],
        edgeWait: parentEdgeWait[cur],
      });
      cur = parentState[cur];
    }
    chain.reverse();

    if (chain.length < 2) return null;

    const legs: TripLeg[] = [];
    const startWalkM = Math.round(startWalkArr[chain[0].stateIdx]);
    if (startWalkM > 20) {
      legs.push({
        type: 'WALK',
        distanceMeters: startWalkM,
        durationSeconds: startWalkM,
      });
    }

    let i = 0;
    let pendingWaitSec: number | undefined;
    while (i < chain.length - 1) {
      const nextStep = chain[i + 1];
      if (nextStep.edgeType === 2) {
        const transferDist = Math.round(nextStep.edgeDist);
        pendingWaitSec = Math.round(nextStep.edgeWait);
        if (transferDist > 20) {
          legs.push({
            type: 'WALK',
            distanceMeters: transferDist,
            durationSeconds: transferDist,
          });
        }
        i++;
        continue;
      }

      // Group contiguous RIDE steps on the same route + direction
      const boardNode = this.nodes[chain[i].nodeId];
      const waitSeconds = pendingWaitSec ?? Math.round(chain[i].edgeWait);
      pendingWaitSec = undefined;
      let j = i + 1;
      while (j + 1 < chain.length && chain[j + 1].edgeType === 1) {
        j++;
      }
      const alightNode = this.nodes[chain[j].nodeId];
      const route = this.routes.findOne(boardNode.routeId);
      const path = this.tracking.getDirectionalPath(route, boardNode.direction);
      const distanceMeters = Math.max(0, Math.round(alightNode.offsetM - boardNode.offsetM));
      const intermediateStopsCount = Math.max(0, alightNode.stopIndex - boardNode.stopIndex - 1);
      const durationSeconds = Math.round(
        distanceMeters / AVG_BUS_SPEED_MPS + intermediateStopsCount * DWELL_SEC,
      );

      let liveNextBus: TripLeg['liveNextBus'] = null;
      try {
        const nearest = this.tracking.findNearestBuses({
          routeCode: route.code,
          direction: boardNode.direction,
          stopId: boardNode.stop.id,
        });
        if (nearest.buses.length > 0) {
          const b = nearest.buses[0];
          liveNextBus = {
            busId: b.busId,
            plateNumber: b.plateNumber,
            etaMinutes: b.etaMinutes,
            source: b.source,
            isSimulated: b.isSimulated,
          };
        }
      } catch {
        liveNextBus = null;
      }

      legs.push({
        type: 'BUS',
        routeCode: route.code,
        routeName: route.name,
        direction: boardNode.direction,
        fromStop: {
          id: boardNode.stop.id,
          name: boardNode.stop.name,
          lat: boardNode.stop.lat,
          lng: boardNode.stop.lng,
        },
        toStop: {
          id: alightNode.stop.id,
          name: alightNode.stop.name,
          lat: alightNode.stop.lat,
          lng: alightNode.stop.lng,
        },
        intermediateStopsCount,
        distanceMeters,
        durationSeconds,
        waitSeconds,
        shape: slicePathShape(path, boardNode.offsetM, alightNode.offsetM),
        liveNextBus,
      });
      i = j;
    }

    const endWalkM = Math.round(targetWalkMap.get(chain[chain.length - 1].nodeId) ?? 0);
    if (endWalkM > 20) {
      legs.push({
        type: 'WALK',
        distanceMeters: endWalkM,
        durationSeconds: endWalkM,
      });
    }

    const busLegsCount = legs.filter((l) => l.type === 'BUS').length;
    if (busLegsCount === 0) return null;

    const totalDistanceMeters = legs.reduce((acc, l) => acc + l.distanceMeters, 0);
    const totalWalkMeters = legs
      .filter((l) => l.type === 'WALK')
      .reduce((acc, l) => acc + l.distanceMeters, 0);
    const totalDurationSeconds = legs.reduce(
      (acc, l) => acc + l.durationSeconds + (l.waitSeconds ?? 0),
      0,
    );

    return {
      id: randomUUID(),
      transfers: Math.max(0, busLegsCount - 1),
      totalDurationSeconds,
      totalDurationMinutes: Math.max(1, Math.round(totalDurationSeconds / 60)),
      totalDistanceMeters,
      totalWalkMeters,
      legs,
    };
  }

  private resolveEndpoint(
    stopId: string | undefined,
    lat: number | undefined,
    lng: number | undefined,
    label: string,
  ): { point: PathPoint; stopId?: string } {
    if (stopId) {
      const stop = this.routes.findStopById(stopId);
      if (!stop) {
        throw new BadRequestException(`Unknown ${label} stopId '${stopId}'`);
      }
      return { point: { lat: stop.lat, lng: stop.lng }, stopId: stop.id };
    }
    if (lat !== undefined && lng !== undefined) {
      return { point: { lat, lng } };
    }
    throw new BadRequestException(
      `Provide ${label} stopId or both lat and lng coordinates`,
    );
  }

  private findCandidateNodes(
    point: PathPoint,
    exactStopId: string | undefined,
    maxWalkMeters: number,
  ): Array<{ nodeId: number; walkMeters: number }> {
    const byNode = new Map<number, number>();

    if (exactStopId) {
      for (const nodeId of this.nodesByStopId.get(exactStopId) ?? []) {
        byNode.set(nodeId, 0);
      }
    }

    const searchRadius = exactStopId ? Math.min(250, maxWalkMeters) : maxWalkMeters;
    const cellRadius = Math.ceil(searchRadius / CELL_METERS);
    const cLat = Math.floor(point.lat / D_LAT);
    const cLng = Math.floor(point.lng / D_LNG);

    for (let dLa = -cellRadius; dLa <= cellRadius; dLa++) {
      for (let dLn = -cellRadius; dLn <= cellRadius; dLn++) {
        const bucket = this.grid.get(`${cLat + dLa}:${cLng + dLn}`);
        if (!bucket) continue;
        for (const nodeId of bucket) {
          const dist = haversineMeters(point, this.nodes[nodeId].stop);
          if (dist <= searchRadius) {
            const prev = byNode.get(nodeId);
            if (prev === undefined || dist < prev) {
              byNode.set(nodeId, dist);
            }
          }
        }
      }
    }

    return [...byNode.entries()].map(([nodeId, walkMeters]) => ({ nodeId, walkMeters }));
  }

  private indexNode(nodeId: number, stop: Stop): void {
    const cLat = Math.floor(stop.lat / D_LAT);
    const cLng = Math.floor(stop.lng / D_LNG);
    const key = `${cLat}:${cLng}`;
    const bucket = this.grid.get(key);
    if (bucket) {
      bucket.push(nodeId);
    } else {
      this.grid.set(key, [nodeId]);
    }

    const stopNodes = this.nodesByStopId.get(stop.id);
    if (stopNodes) {
      stopNodes.push(nodeId);
    } else {
      this.nodesByStopId.set(stop.id, [nodeId]);
    }
  }

  private linkTransferEdgesForNode(nodeId: number, bidirectional: boolean): void {
    const nodeA = this.nodes[nodeId];
    const cLat = Math.floor(nodeA.stop.lat / D_LAT);
    const cLng = Math.floor(nodeA.stop.lng / D_LNG);

    for (let dLa = -1; dLa <= 1; dLa++) {
      for (let dLn = -1; dLn <= 1; dLn++) {
        const bucket = this.grid.get(`${cLat + dLa}:${cLng + dLn}`);
        if (!bucket) continue;
        for (const otherId of bucket) {
          if (otherId === nodeId) continue;
          const nodeB = this.nodes[otherId];
          if (nodeA.routeId === nodeB.routeId && nodeA.direction === nodeB.direction) {
            continue;
          }
          const walkDist = haversineMeters(nodeA.stop, nodeB.stop);
          if (walkDist > CELL_METERS) continue;

          const waitB = Math.min(600, Math.max(120, Math.round((nodeB.headwayMinutes * 60) / 2)));
          this.edges[nodeId].push({
            to: otherId,
            type: 'TRANSFER',
            costSec: walkDist + waitB + TRANSFER_PENALTY_SEC,
            distM: walkDist,
            waitSec: waitB,
          });

          if (bidirectional) {
            const waitA = Math.min(600, Math.max(120, Math.round((nodeA.headwayMinutes * 60) / 2)));
            this.edges[otherId].push({
              to: nodeId,
              type: 'TRANSFER',
              costSec: walkDist + waitA + TRANSFER_PENALTY_SEC,
              distM: walkDist,
              waitSec: waitA,
            });
          }
        }
      }
    }
  }
}
