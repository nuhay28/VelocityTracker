import type {
  ConnectionHealth,
  FailoverReason,
  GeofenceStatus,
  Role,
  RouteDeviation,
  TelemetrySource,
} from '../types/transit';

export interface SourceVisualMeta {
  label: string;
  shortLabel: string;
  bgClass: string;
  textClass: string;
  borderClass: string;
  dotColor: string;
}

export const TELEMETRY_SOURCE_META: Record<TelemetrySource, SourceVisualMeta> = {
  HARDWARE_GPS: {
    label: 'Hardware GPS',
    shortLabel: 'HW',
    bgClass: 'bg-emerald-50',
    textClass: 'text-emerald-700',
    borderClass: 'border-emerald-200/80',
    dotColor: '#10B981',
  },
  BLE_VEHICLE_LINK: {
    label: 'Bluetooth Link',
    shortLabel: 'BLE',
    bgClass: 'bg-sky-50',
    textClass: 'text-sky-700',
    borderClass: 'border-sky-200/80',
    dotColor: '#0EA5E9',
  },
  DRIVER_PHONE: {
    label: 'Driver GPS',
    shortLabel: 'LIVE',
    bgClass: 'bg-blue-50',
    textClass: 'text-blue-700',
    borderClass: 'border-blue-200/80',
    dotColor: '#2563EB',
  },
  TICKETER_FAILOVER: {
    label: 'Ticket Collector Failover',
    shortLabel: 'COLLECTOR',
    bgClass: 'bg-amber-50',
    textClass: 'text-amber-700',
    borderClass: 'border-amber-200/80',
    dotColor: '#F59E0B',
  },
  SIMULATOR: {
    label: 'Simulated',
    shortLabel: 'SIM',
    bgClass: 'bg-slate-100',
    textClass: 'text-slate-600',
    borderClass: 'border-slate-200/80',
    dotColor: '#94A3B8',
  },
};

export const HEALTH_META: Record<
  ConnectionHealth,
  { label: string; bgClass: string; textClass: string; borderClass: string }
> = {
  LIVE: {
    label: 'Live',
    bgClass: 'bg-emerald-50',
    textClass: 'text-emerald-700',
    borderClass: 'border-emerald-200',
  },
  DEGRADED: {
    label: 'Degraded',
    bgClass: 'bg-amber-50',
    textClass: 'text-amber-800',
    borderClass: 'border-amber-200',
  },
  STALE: {
    label: 'Stale (>15s)',
    bgClass: 'bg-orange-50',
    textClass: 'text-orange-800',
    borderClass: 'border-orange-200',
  },
  OFFLINE: {
    label: 'Offline',
    bgClass: 'bg-rose-50',
    textClass: 'text-rose-700',
    borderClass: 'border-rose-200',
  },
  SIMULATED: {
    label: 'Simulated',
    bgClass: 'bg-slate-100',
    textClass: 'text-slate-600',
    borderClass: 'border-slate-200',
  },
};

export const DEVIATION_META: Record<
  RouteDeviation,
  { label: string; bgClass: string; textClass: string; borderClass: string }
> = {
  ON_ROUTE: {
    label: 'On Corridor',
    bgClass: 'bg-emerald-50',
    textClass: 'text-emerald-700',
    borderClass: 'border-emerald-200',
  },
  OFF_ROUTE: {
    label: 'Off Route',
    bgClass: 'bg-rose-50',
    textClass: 'text-rose-700',
    borderClass: 'border-rose-200',
  },
  WRONG_DIRECTION: {
    label: 'Wrong Heading',
    bgClass: 'bg-rose-50',
    textClass: 'text-rose-700',
    borderClass: 'border-rose-200',
  },
};

export const GEOFENCE_LABEL: Record<GeofenceStatus, string> = {
  AT_STOP: 'At Stop',
  APPROACHING: 'Stopping Soon',
  EN_ROUTE: 'En Route',
};

export const FAILOVER_REASON_LABEL: Record<FailoverReason, string> = {
  PING_SILENCE_TIMEOUT: 'Driver silent >15s',
  LOW_BATTERY: 'Driver battery <=10%',
  SIGNAL_OFFLINE: 'Driver signal dropped',
  MANUAL_HANDOVER: 'Manual crew handover',
  TICKETER_TAKEOVER: 'Ticket Collector takeover',
  BLE_LINK_ESTABLISHED: 'Vehicle BLE paired',
  BLE_LINK_LOST: 'Vehicle BLE lost (>12s)',
  DRIVER_RECOVERED: 'Driver signal recovered',
  HARDWARE_ONLINE: 'OBD hardware online',
};

export const ROLE_LABEL: Record<Role, string> = {
  passenger: 'Passenger',
  driver: 'Bus Driver',
  ticketer: 'Ticket Collector',
  admin: 'Fleet Admin',
};
