import type { BusDirection } from '../buses/bus.interface.js';

export type TelemetrySource =
  | 'HARDWARE_GPS'
  | 'BLE_VEHICLE_LINK'
  | 'DRIVER_PHONE'
  | 'TICKETER_FAILOVER'
  | 'SIMULATOR';

export type SignalQuality = 'good' | 'fair' | 'poor' | 'offline';
export type ConnectionHealth = 'LIVE' | 'DEGRADED' | 'STALE' | 'OFFLINE' | 'SIMULATED';
export type GeofenceStatus = 'AT_STOP' | 'APPROACHING' | 'EN_ROUTE';
export type RouteDeviation = 'ON_ROUTE' | 'OFF_ROUTE' | 'WRONG_DIRECTION';
export type LockMode = 'AUTO' | 'MANUAL_TICKETER' | 'MANUAL_DRIVER';

export type FailoverReason =
  | 'PING_SILENCE_TIMEOUT'
  | 'LOW_BATTERY'
  | 'SIGNAL_OFFLINE'
  | 'MANUAL_HANDOVER'
  | 'TICKETER_TAKEOVER'
  | 'BLE_LINK_ESTABLISHED'
  | 'BLE_LINK_LOST'
  | 'DRIVER_RECOVERED'
  | 'HARDWARE_ONLINE'
  | 'HARDWARE_OFFLINE';

export interface NextStopInfo {
  id: string;
  name: string;
  distanceMeters: number;
  etaSeconds: number;
}

export interface NearestBusItem {
  busId: string;
  plateNumber: string;
  distanceMeters: number;
  etaMinutes: number;
  lat: number;
  lng: number;
  etaSeconds: number;
  mlEtaMinutes?: number;
  mlEtaSeconds?: number;
  etaModel?: 'ml' | 'ewma' | 'kinematic';
  smoothedSpeedMps: number;
  geofenceStatus: GeofenceStatus;
  source: TelemetrySource;
  isSimulated: boolean;
  connectionHealth: ConnectionHealth;
}

export interface TripLegStop {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

export interface TripLeg {
  type: 'WALK' | 'BUS';
  routeCode?: string;
  routeName?: string;
  direction?: BusDirection;
  fromStop?: TripLegStop;
  toStop?: TripLegStop;
  intermediateStopsCount?: number;
  distanceMeters: number;
  durationSeconds: number;
  waitSeconds?: number;
  shape?: [number, number][];
  liveNextBus?: {
    busId: string;
    plateNumber: string;
    etaMinutes: number;
    source: TelemetrySource;
    isSimulated: boolean;
  } | null;
}

export interface TripItinerary {
  id: string;
  transfers: number;
  totalDurationSeconds: number;
  totalDurationMinutes: number;
  totalDistanceMeters: number;
  totalWalkMeters: number;
  legs: TripLeg[];
}

export interface FleetBusHealth {
  busId: string;
  plateNumber: string;
  routeCode: string;
  direction: BusDirection;
  activeSource: TelemetrySource;
  connectionHealth: ConnectionHealth;
  isSimulated: boolean;
  lockMode: LockMode;
  lastPingAgeMs: number;
  deviationStatus: RouteDeviation;
  offRouteMeters: number;
  driver: {
    userId: string | null;
    online: boolean;
    lastPingAgeMs: number | null;
    batteryPct: number | null;
    signalQuality: SignalQuality | null;
  };
  ticketer: {
    userId: string | null;
    armed: boolean;
    online: boolean;
    lastHeartbeatAgeMs: number | null;
    batteryPct: number | null;
    signalQuality: SignalQuality | null;
  };
  bleLink: {
    beaconId: string | null;
    connected: boolean;
    rssi: number | null;
    bridgedBy: 'driver' | 'ticketer' | null;
  };
  recentFailovers: Array<{
    at: string;
    from: TelemetrySource;
    to: TelemetrySource;
    reason: FailoverReason;
  }>;
}

export interface FleetHealthSnapshot {
  generatedAt: string;
  summary: {
    totalBuses: number;
    liveHardware: number;
    liveBle: number;
    liveDriver: number;
    failoverTicketer: number;
    simulated: number;
    staleOrOffline: number;
    offRouteCount: number;
  };
  buses: FleetBusHealth[];
}

export type FleetAlertCode =
  | 'FAILOVER_DRIVER_TO_TICKETER'
  | 'FAILBACK_TO_DRIVER'
  | 'BUS_STALE'
  | 'BUS_OFFLINE'
  | 'LOW_CREW_BATTERY'
  | 'OFF_ROUTE_DEVIATION'
  | 'WRONG_DIRECTION'
  | 'TAKEOVER_REJECTED_SPOOF';

export interface FleetConnectionAlert {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  code: FleetAlertCode;
  busId: string;
  plateNumber: string;
  routeCode: string;
  message: string;
  createdAt: string;
}
