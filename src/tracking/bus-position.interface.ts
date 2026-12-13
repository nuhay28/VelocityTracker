import type { BusDirection } from '../buses/bus.interface.js';
import type {
  ConnectionHealth,
  GeofenceStatus,
  NextStopInfo,
  RouteDeviation,
  TelemetrySource,
} from './telemetry.interface.js';

export interface BusPosition {
  busId: string;
  plateNumber: string;
  routeCode: string;
  direction: BusDirection;
  lat: number;
  lng: number;
  speedMps: number;
  progressM: number; // meters travelled along its direction of travel
  updatedAt: string;

  // Additive telemetry & computational fields
  source: TelemetrySource;
  isSimulated: boolean;
  connectionHealth: ConnectionHealth;
  headingDeg: number | null;
  smoothedSpeedMps: number;
  offRouteMeters: number;
  deviationStatus: RouteDeviation;
  geofenceStatus: GeofenceStatus;
  nextStop: NextStopInfo | null;
  lastPingAgeMs: number;
  crowdLevel?: 'low' | 'medium' | 'full';
}
