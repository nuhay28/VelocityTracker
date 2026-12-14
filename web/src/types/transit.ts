export type Role = 'passenger' | 'driver' | 'ticketer' | 'admin';

export type BusDirection = 'outbound' | 'inbound';
export type BusOperator = 'Anbessa' | 'Sheger' | 'Green Addis';
export type CrowdLevel = 'low' | 'medium' | 'full';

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

export type FailoverReason =
  | 'PING_SILENCE_TIMEOUT'
  | 'LOW_BATTERY'
  | 'SIGNAL_OFFLINE'
  | 'MANUAL_HANDOVER'
  | 'TICKETER_TAKEOVER'
  | 'BLE_LINK_ESTABLISHED'
  | 'BLE_LINK_LOST'
  | 'DRIVER_RECOVERED'
  | 'HARDWARE_ONLINE';

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  avatarUrl: string | null;
  createdAt: string;
}

export interface AuthSession {
  accessToken: string;
  user: PublicUser;
}

export interface Stop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  order: number;
  isTerminal?: boolean;
  corridor?: string;
}

export interface RouteDirectionShape {
  directionId: 0 | 1;
  direction: BusDirection;
  headsign: string;
  origin: string;
  destination: string;
  distanceKm: number;
  shapeSource?: string;
  stops: Stop[];
  shape: Array<[number, number]>;
}

export interface BusRoute {
  id: string;
  code: string;
  routeNumber: string;
  operator: BusOperator;
  name: string;
  origin: string;
  destination: string;
  distanceKm: number;
  fareEtb?: number;
  color: string;
  headwayMinutes: number;
  serviceWindow: { start: string; end: string };
  stops: Stop[];
  directions?: [RouteDirectionShape, RouteDirectionShape];
  apiSynced?: boolean;
}

export interface AddisTerminal {
  id: string;
  name: string;
  nameAm?: string;
  plusCode?: string;
  googleHubName?: string;
  networkRole?: string;
  aliases: string[];
  lat: number;
  lng: number;
  corridor: string;
  landmarkHint: string;
  primaryStopId: string;
  stopIds: string[];
  routesServing: string[];
  routeCount: number;
}

export interface AddisRawStop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  isTerminal: boolean;
  corridor: string;
  routesServing: string[];
  operators: BusOperator[];
  terminalId?: string;
  landmarkHint?: string;
}

export interface AddisRawDirection {
  directionId: number;
  headsign: string;
  origin: string;
  destination: string;
  distanceKm: number;
  shapeSource: string;
  stops: string[];
  shape: Array<[number, number]>;
}

export interface AddisRawRoute {
  id: string;
  code: string;
  routeNumber: string;
  operator: BusOperator;
  name: string;
  origin: string;
  destination: string;
  distanceKm: number;
  fareEtb?: number;
  serviceWindow: { start: string; end: string };
  headwayMinutes: number;
  color: string;
  source: string;
  directions: AddisRawDirection[];
}

export interface AddisDataset {
  metadata: {
    city: string;
    country: string;
    bounds: {
      innerAddis: { minLat: number; maxLat: number; minLng: number; maxLng: number };
      extendedCorridor: { minLat: number; maxLat: number; minLng: number; maxLng: number };
    };
    counts: {
      totalRoutes: number;
      totalStops: number;
      curatedTerminals: number;
    };
  };
  terminals: AddisTerminal[];
  stops: AddisRawStop[];
  routes: AddisRawRoute[];
}

export interface Bus {
  id: string;
  plateNumber: string;
  routeId: string;
  direction: BusDirection;
  driverId: string | null;
  ticketerId: string | null;
  hardwareDeviceId: string | null;
  bleBeaconId: string | null;
  status: 'inactive' | 'active';
}

export interface BusPosition {
  busId: string;
  plateNumber: string;
  routeCode: string;
  direction: BusDirection;
  lat: number;
  lng: number;
  speedMps: number;
  progressM: number;
  updatedAt: string;
  source: TelemetrySource;
  isSimulated: boolean;
  connectionHealth: ConnectionHealth;
  headingDeg: number | null;
  smoothedSpeedMps: number;
  offRouteMeters: number;
  deviationStatus: RouteDeviation;
  geofenceStatus: GeofenceStatus;
  nextStop: {
    id: string;
    name: string;
    distanceMeters: number;
    etaSeconds: number;
  } | null;
  lastPingAgeMs: number;
  crowdLevel?: CrowdLevel;
}

export interface NearestBusItem {
  busId: string;
  plateNumber: string;
  distanceMeters: number;
  etaMinutes: number;
  lat: number;
  lng: number;
  etaSeconds: number;
  smoothedSpeedMps: number;
  geofenceStatus: GeofenceStatus;
  source: TelemetrySource;
  isSimulated: boolean;
  connectionHealth: ConnectionHealth;
  mlEtaMinutes?: number;
  mlEtaSeconds?: number;
  etaModel?: 'ml' | 'ewma' | 'kinematic';
}

export interface NearestBusResponse {
  route: { code: string; name: string };
  direction: BusDirection;
  stop: {
    id: string;
    name: string;
    lat: number;
    lng: number;
    distanceFromYouMeters?: number;
  };
  buses: NearestBusItem[];
}

export interface TripLeg {
  type: 'WALK' | 'BUS';
  routeCode?: string;
  routeName?: string;
  direction?: BusDirection;
  fromStop?: { id: string; name: string; lat: number; lng: number };
  toStop?: { id: string; name: string; lat: number; lng: number };
  intermediateStopsCount?: number;
  distanceMeters: number;
  durationSeconds: number;
  waitSeconds?: number;
  shape?: Array<[number, number]>;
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
  plannerSource?: 'server' | 'local-fallback';
}

export interface StopApproachEvent {
  busId: string;
  plateNumber: string;
  routeCode: string;
  direction: BusDirection;
  stopId: string;
  stopName: string;
  status: 'APPROACHING' | 'AT_STOP';
  distanceMeters: number;
  etaSeconds: number;
  bannerText: string;
}

export interface TelemetrySourceChangedEvent {
  busId: string;
  plateNumber: string;
  routeCode: string;
  previousSource: TelemetrySource;
  activeSource: TelemetrySource;
  reason: FailoverReason;
  isSimulated: boolean;
  timestamp: string;
}

export interface BleChallengeResponse {
  challengeId: string;
  nonce: string;
  expectedBeaconId: string;
  serviceUuid: string;
  characteristics?: {
    info: string;
    nonce: string;
    signature: string;
  };
  expiresAt: string;
}

export interface FleetBusHealth {
  busId: string;
  plateNumber: string;
  routeCode: string;
  direction: BusDirection;
  activeSource: TelemetrySource;
  connectionHealth: ConnectionHealth;
  isSimulated: boolean;
  lockMode: 'AUTO' | 'MANUAL_TICKETER' | 'MANUAL_DRIVER';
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
  alerts?: FleetConnectionAlert[];
}

export interface FleetConnectionAlert {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  code:
    | 'FAILOVER_DRIVER_TO_TICKETER'
    | 'FAILBACK_TO_DRIVER'
    | 'BUS_STALE'
    | 'BUS_OFFLINE'
    | 'LOW_CREW_BATTERY'
    | 'OFF_ROUTE_DEVIATION'
    | 'WRONG_DIRECTION'
    | 'TAKEOVER_REJECTED_SPOOF';
  busId: string;
  plateNumber: string;
  routeCode: string;
  message: string;
  createdAt: string;
}

export type ReportType = 'breakdown' | 'overcrowded' | 'delay' | 'other';
export type ReportStatus = 'open' | 'reviewing' | 'resolved';

export interface ReportItem {
  id: string;
  busId: string;
  reporterId: string;
  type: ReportType;
  description: string;
  photoUrl: string | null;
  status: ReportStatus;
  createdAt: string;
}

export interface AssistantResponse {
  answer: string;
  source: 'ai' | 'fallback';
  data: NearestBusResponse;
}

export interface RawApiRoute {
  id: string;
  code: string;
  name: string;
  routeNumber?: string;
  operator?: BusOperator;
  color?: string;
  headwayMinutes?: number;
  distanceKm?: number;
  fareEtb?: number;
  serviceWindow?: { start: string; end: string };
  stops: Array<{
    id: string;
    name: string;
    lat: number;
    lng: number;
    order?: number;
    isTerminal?: boolean;
  }>;
  directions?:
    | Array<{
        directionId?: number;
        direction?: BusDirection;
        headsign?: string;
        origin?: string;
        destination?: string;
        distanceKm?: number;
        stops?: Array<{ id: string; name: string; lat: number; lng: number; order?: number }>;
        shape?: Array<[number, number]>;
      }>
    | {
        outbound?: {
          directionId?: number;
          direction?: BusDirection;
          headsign?: string;
          origin?: string;
          destination?: string;
          distanceKm?: number;
          stops?: Array<{ id: string; name: string; lat: number; lng: number; order?: number }>;
          shape?: Array<[number, number]>;
        };
        inbound?: {
          directionId?: number;
          direction?: BusDirection;
          headsign?: string;
          origin?: string;
          destination?: string;
          distanceKm?: number;
          stops?: Array<{ id: string; name: string; lat: number; lng: number; order?: number }>;
          shape?: Array<[number, number]>;
        };
      };
}

export interface CorridorSegmentSummary {
  id: string;
  fromStopId: string;
  fromStopName: string;
  toStopId: string;
  toStopName: string;
  distanceMeters: number;
  routeCount: number;
  routeCodes: string[];
  ewmaDurationSeconds?: number;
  mlDurationSeconds?: number;
  observationCount?: number;
}

export interface GraphStatsResponse {
  totalStops: number;
  totalSegments: number;
  sharedMultiRouteSegments: number;
  topSharedSegments: CorridorSegmentSummary[];
}

export interface ComposeRoutePayload {
  code: string;
  name: string;
  operator?: BusOperator;
  headwayMinutes?: number;
  color?: string;
  orderedStopIds: string[];
}

export interface ComposeRouteResponse {
  route: RawApiRoute;
  reusedSegmentsCount: number;
  newSegmentsCount: number;
  segments: CorridorSegmentSummary[];
}

export interface MlModelRun {
  version: string;
  maeSeconds: number;
  rmseSeconds: number;
  mapePct: number;
  promoted: boolean;
  trainedAt: string;
  sampleCount?: number;
  notes?: string;
}

export interface MlPeakVsMiddaySample {
  segmentId?: string;
  segmentLabel?: string;
  fromStopName?: string;
  toStopName?: string;
  peakTimeLabel: string;
  middayTimeLabel: string;
  peakDurationSeconds: number;
  middayDurationSeconds: number;
  slowerPct: number;
}

export interface MlStatusResponse {
  model: MlModelRun | null;
  history: MlModelRun[];
  observationCount: number;
  sharedSegmentsCount: number;
  peakVsMiddaySample: MlPeakVsMiddaySample | null;
}

export type CongestionLevel = 'free' | 'moderate' | 'heavy' | 'severe';

export interface MlHeatmapSlot {
  hour: number;
  label: string;
  ewmaSeconds: number;
  mlSeconds: number;
  congestion: CongestionLevel;
  observationCount?: number;
}

export interface MlHeatmapResponse {
  segment: CorridorSegmentSummary;
  slots24h: MlHeatmapSlot[];
}

export interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  statusCode?: number;
  message?: string | string[];
}
