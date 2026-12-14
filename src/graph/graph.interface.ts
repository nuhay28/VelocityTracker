import type { BusDirection } from '../buses/bus.interface.js';
import type { BusRoute } from '../routes/route.interface.js';

export interface CanonicalStop {
  stopId: string;
  name: string;
  lat: number;
  lng: number;
  isTerminal: boolean;
  corridor: string;
  routesServing: string[];
  operators: string[];
  elevationApproxM: number;
}

export interface SegmentRouteRef {
  routeCode: string;
  direction: BusDirection;
}

export interface CorridorSegment {
  segmentId: string;
  fromStopId: string;
  toStopId: string;
  fromName: string;
  toName: string;
  distanceMeters: number;
  elevationGainM: number;
  shape: [number, number][];
  sharedByRoutes: SegmentRouteRef[];
}

export interface GraphStats {
  totalStops: number;
  totalSegments: number;
  sharedMultiRouteSegments: number;
  topSharedSegments: CorridorSegment[];
}

export interface ComposeRouteResult {
  route: BusRoute;
  reusedSegmentsCount: number;
  newSegmentsCount: number;
  segments: CorridorSegment[];
}
