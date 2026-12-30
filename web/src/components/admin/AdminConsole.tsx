import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  Battery,
  Bluetooth,
  Bus as BusIcon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  GitBranch,
  Image as ImageIcon,
  Map as MapIcon,
  Plus,
  Radio,
  RefreshCw,
  ShieldAlert,
  Ticket,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { formatAgeMs } from '../../lib/geo';
import type { VelocitySocketClient } from '../../lib/socket';
import { DEVIATION_META, FAILOVER_REASON_LABEL } from '../../lib/telemetryMeta';
import type {
  AddisRawStop,
  AddisTerminal,
  Bus,
  BusDirection,
  BusPosition,
  BusRoute,
  FleetBusHealth,
  FleetConnectionAlert,
  FleetHealthSnapshot,
  PublicUser,
  ReportItem,
  ReportStatus,
} from '../../types/transit';
import { HealthBadge, TelemetryBadge } from '../common/BrandMark';
import { AddisMap } from '../map/AddisMap';
import { MlGraphPanel } from './MlGraphPanel';

interface AdminConsoleProps {
  routes: BusRoute[];
  terminals: AddisTerminal[];
  allStops: AddisRawStop[];
  buses: Bus[];
  positions: BusPosition[];
  socketClient: VelocitySocketClient;
  liveFleetSnapshot: FleetHealthSnapshot | null;
  liveAlerts: FleetConnectionAlert[];
  onRefreshData: () => Promise<void>;
}

type AdminTab = 'monitor' | 'fleet' | 'reports' | 'analytics' | 'routes';
type MatrixFilter = 'all' | 'live' | 'failover' | 'simulated' | 'attention';

export function AdminConsole({
  routes,
  terminals,
  allStops,
  buses,
  positions,
  socketClient,
  liveFleetSnapshot,
  liveAlerts,
  onRefreshData,
}: AdminConsoleProps) {
  const [tab, setTab] = useState<AdminTab>('monitor');
  const [snapshot, setSnapshot] = useState<FleetHealthSnapshot | null>(liveFleetSnapshot);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [filter, setFilter] = useState<MatrixFilter>('all');
  const [expandedBusId, setExpandedBusId] = useState<string | null>(null);
  const [selectedMapBusId, setSelectedMapBusId] = useState<string | null>(null);
  const [showFleetMap, setShowFleetMap] = useState(true);

  const [users, setUsers] = useState<PublicUser[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [reportFilter, setReportFilter] = useState<'all' | ReportStatus>('all');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const [newPlate, setNewPlate] = useState('');
  const [newBusRouteId, setNewBusRouteId] = useState(routes[0]?.id ?? '');
  const [newBusDir, setNewBusDir] = useState<BusDirection>('outbound');

  const [newRouteCode, setNewRouteCode] = useState('');
  const [newRouteName, setNewRouteName] = useState('');
  const [newStopA, setNewStopA] = useState('Piassa, 9.0365, 38.7522');
  const [newStopB, setNewStopB] = useState('Megenagna, 9.0203, 38.8027');

  const [deviceDrafts, setDeviceDrafts] = useState<
    Record<string, { hardwareDeviceId: string; bleBeaconId: string }>
  >({});
  const [adminActionMsg, setAdminActionMsg] = useState<string | null>(null);
  const [adminErrorMsg, setAdminErrorMsg] = useState<string | null>(null);

  const fallbackRef = useRef({ buses, positions, routes });
  useEffect(() => {
    fallbackRef.current = { buses, positions, routes };
  }, [buses, positions, routes]);

  useEffect(() => {
    if (liveFleetSnapshot) {
      setSnapshot(liveFleetSnapshot);
    }
  }, [liveFleetSnapshot]);

  useEffect(() => {
    if (!newBusRouteId && routes[0]?.id) {
      setNewBusRouteId(routes[0].id);
    }
  }, [routes, newBusRouteId]);

  const loadFleetHealth = useCallback(async () => {
    setLoadingHealth(true);
    try {
      const data = await api.getAdminFleetHealth();
      setSnapshot(data);
    } catch {
      const { buses: curBuses, positions: curPositions, routes: curRoutes } = fallbackRef.current;
      // Fallback synthesis from live positions if backend endpoint is not active yet
      const posByBus = new Map(curPositions.map((p) => [p.busId, p]));
      const synthBuses: FleetBusHealth[] = curBuses.map((b) => {
        const p = posByBus.get(b.id);
        const r = curRoutes.find((rt) => rt.id === b.routeId);
        return {
          busId: b.id,
          plateNumber: b.plateNumber,
          routeCode: p?.routeCode ?? r?.code ?? 'V-01',
          direction: p?.direction ?? b.direction,
          activeSource: p?.source ?? 'SIMULATOR',
          connectionHealth: p?.connectionHealth ?? 'SIMULATED',
          isSimulated: p?.isSimulated ?? true,
          lockMode: 'AUTO',
          lastPingAgeMs: p?.lastPingAgeMs ?? 2000,
          deviationStatus: p?.deviationStatus ?? 'ON_ROUTE',
          offRouteMeters: p?.offRouteMeters ?? 0,
          driver: {
            userId: b.driverId,
            online: p?.source === 'DRIVER_PHONE',
            lastPingAgeMs: p?.source === 'DRIVER_PHONE' ? p.lastPingAgeMs : null,
            batteryPct: null,
            signalQuality: null,
          },
          ticketer: {
            userId: b.ticketerId,
            armed: Boolean(b.ticketerId),
            online: p?.source === 'TICKETER_FAILOVER',
            lastHeartbeatAgeMs: null,
            batteryPct: null,
            signalQuality: null,
          },
          bleLink: {
            beaconId: b.bleBeaconId,
            connected: p?.source === 'BLE_VEHICLE_LINK',
            rssi: null,
            bridgedBy: null,
          },
          recentFailovers: [],
        };
      });
      setSnapshot({
        generatedAt: new Date().toISOString(),
        summary: {
          totalBuses: synthBuses.length,
          liveHardware: synthBuses.filter((x) => x.activeSource === 'HARDWARE_GPS').length,
          liveBle: synthBuses.filter((x) => x.activeSource === 'BLE_VEHICLE_LINK').length,
          liveDriver: synthBuses.filter((x) => x.activeSource === 'DRIVER_PHONE').length,
          failoverTicketer: synthBuses.filter((x) => x.activeSource === 'TICKETER_FAILOVER').length,
          simulated: synthBuses.filter((x) => x.isSimulated).length,
          staleOrOffline: synthBuses.filter(
            (x) => x.connectionHealth === 'STALE' || x.connectionHealth === 'OFFLINE',
          ).length,
          offRouteCount: synthBuses.filter((x) => x.deviationStatus !== 'ON_ROUTE').length,
        },
        buses: synthBuses,
      });
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  const loadUsersAndReports = useCallback(async () => {
    try {
      const [uList, rList] = await Promise.all([api.listUsers(), api.listAllReports()]);
      setUsers(uList);
      setReports(rList);
    } catch {
      /* ignore partial fetch error */
    }
  }, []);

  useEffect(() => {
    void loadFleetHealth();
    void loadUsersAndReports();
    if (socketClient.isConnected()) {
      socketClient.subscribeAdminFleet();
    }
  }, [loadFleetHealth, loadUsersAndReports, socketClient]);

  useEffect(() => {
    const drafts: Record<string, { hardwareDeviceId: string; bleBeaconId: string }> = {};
    for (const b of buses) {
      drafts[b.id] = {
        hardwareDeviceId: b.hardwareDeviceId ?? '',
        bleBeaconId: b.bleBeaconId ?? '',
      };
    }
    setDeviceDrafts(drafts);
  }, [buses]);

  const drivers = useMemo(() => users.filter((u) => u.role === 'driver'), [users]);
  const ticketers = useMemo(() => users.filter((u) => u.role === 'ticketer'), [users]);

  const combinedAlerts = useMemo(() => {
    const byId = new Map<string, FleetConnectionAlert>();
    for (const a of liveAlerts) byId.set(a.id, a);
    for (const a of snapshot?.alerts ?? []) {
      if (!byId.has(a.id)) byId.set(a.id, a);
    }
    return [...byId.values()].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  }, [liveAlerts, snapshot]);

  const filteredHealthBuses = useMemo(() => {
    const list = snapshot?.buses ?? [];
    return list.filter((b) => {
      if (filter === 'all') return true;
      if (filter === 'live') {
        return (
          b.activeSource === 'HARDWARE_GPS' ||
          b.activeSource === 'BLE_VEHICLE_LINK' ||
          b.activeSource === 'DRIVER_PHONE'
        );
      }
      if (filter === 'failover') return b.activeSource === 'TICKETER_FAILOVER';
      if (filter === 'simulated') return b.isSimulated;
      return (
        b.connectionHealth === 'STALE' ||
        b.connectionHealth === 'OFFLINE' ||
        b.deviationStatus !== 'ON_ROUTE'
      );
    });
  }, [snapshot, filter]);

  const filteredReports = useMemo(
    () => reports.filter((r) => reportFilter === 'all' || r.status === reportFilter),
    [reports, reportFilter],
  );

  const handleAssignDriver = async (busId: string, driverId: string) => {
    setAdminErrorMsg(null);
    setAdminActionMsg(null);
    try {
      await api.assignDriver(busId, driverId || null);
      await onRefreshData();
      await loadFleetHealth();
      setAdminActionMsg('Driver assignment updated.');
    } catch (err) {
      setAdminErrorMsg(err instanceof ApiError ? err.message : 'Failed to assign driver');
    }
  };

  const handleAssignTicketer = async (busId: string, ticketerId: string) => {
    setAdminErrorMsg(null);
    setAdminActionMsg(null);
    try {
      await api.assignTicketer(busId, ticketerId || null);
      await onRefreshData();
      await loadFleetHealth();
      setAdminActionMsg('Ticket Collector assignment updated.');
    } catch (err) {
      setAdminErrorMsg(err instanceof ApiError ? err.message : 'Failed to assign ticketer');
    }
  };

  const handleSaveDevices = async (busId: string) => {
    const draft = deviceDrafts[busId];
    if (!draft) return;
    setAdminErrorMsg(null);
    setAdminActionMsg(null);
    try {
      await api.updateTelemetryDevices(busId, {
        hardwareDeviceId: draft.hardwareDeviceId.trim() || null,
        bleBeaconId: draft.bleBeaconId.trim() || null,
      });
      await onRefreshData();
      await loadFleetHealth();
      setAdminActionMsg('Vehicle telemetry IDs saved.');
    } catch (err) {
      setAdminErrorMsg(err instanceof ApiError ? err.message : 'Failed to bind telemetry devices');
    }
  };

  const handleCreateBus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlate.trim() || !newBusRouteId) return;
    setAdminErrorMsg(null);
    try {
      await api.createBus({
        plateNumber: newPlate.trim().toUpperCase(),
        routeId: newBusRouteId,
        direction: newBusDir,
      });
      setNewPlate('');
      await onRefreshData();
      await loadFleetHealth();
      setAdminActionMsg(`Added bus ${newPlate.trim().toUpperCase()} to fleet.`);
    } catch (err) {
      setAdminErrorMsg(err instanceof ApiError ? err.message : 'Unable to create bus');
    }
  };

  const handleCreateRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminErrorMsg(null);
    const parseStop = (raw: string) => {
      const [name, latS, lngS] = raw.split(',').map((s) => s.trim());
      return { name: name || 'Stop', lat: Number(latS), lng: Number(lngS) };
    };
    const s1 = parseStop(newStopA);
    const s2 = parseStop(newStopB);
    if (Number.isNaN(s1.lat) || Number.isNaN(s1.lng) || Number.isNaN(s2.lat) || Number.isNaN(s2.lng)) {
      setAdminErrorMsg('Stop coordinates must follow: Stop Name, lat, lng');
      return;
    }
    try {
      await api.createRoute({
        code: newRouteCode.trim().toUpperCase(),
        name: newRouteName.trim(),
        stops: [s1, s2],
      });
      setNewRouteCode('');
      setNewRouteName('');
      await onRefreshData();
      setAdminActionMsg('Created new transit route.');
    } catch (err) {
      setAdminErrorMsg(err instanceof ApiError ? err.message : 'Unable to create route');
    }
  };

  const handleReportStatus = async (reportId: string, status: ReportStatus) => {
    try {
      const updated = await api.updateReportStatus(reportId, status);
      setReports((prev) => prev.map((r) => (r.id === reportId ? updated : r)));
    } catch (err) {
      setAdminErrorMsg(err instanceof ApiError ? err.message : 'Failed to update report status');
    }
  };

  const summary = snapshot?.summary;

  return (
    <div className="h-full w-full overflow-y-auto thin-scroll bg-[#F8FAFC]">
      <div className="mx-auto max-w-[1440px] p-3.5 sm:p-5 space-y-3.5">
        {/* Clean Minimal Command Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-xs">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full vt-gradient shrink-0" />
            <h1 className="font-display text-sm sm:text-base font-bold text-[#0F172A]">
              {tab === 'monitor'
                ? 'Fleet Command'
                : tab === 'fleet'
                  ? 'Fleet & Assignments'
                  : tab === 'reports'
                    ? 'Passenger Reports'
                    : tab === 'analytics'
                      ? 'Analytics'
                      : 'Route Management'}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
            <div className="flex w-full sm:w-auto gap-1 overflow-x-auto rounded-xl border border-slate-200/80 bg-[#F8FAFC] p-0.5">
              <button
                type="button"
                onClick={() => setTab('monitor')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors ${
                  tab === 'monitor'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                <Activity className="h-3.5 w-3.5 text-[#06B6D4] shrink-0" />
                <span>Overview</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('fleet')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors ${
                  tab === 'fleet'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                <Users className="h-3.5 w-3.5 text-[#2563EB] shrink-0" />
                <span>Fleet</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('reports')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors ${
                  tab === 'reports'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                <AlertOctagon className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                <span>Alerts ({reports.filter((r) => r.status !== 'resolved').length})</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('analytics')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors ${
                  tab === 'analytics'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                <GitBranch className="h-3.5 w-3.5 text-[#7C3AED] shrink-0" />
                <span>Analytics</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('routes')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors ${
                  tab === 'routes'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                <GitBranch className="h-3.5 w-3.5 text-[#2563EB] shrink-0" />
                <span>Routes</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                void loadFleetHealth();
                void loadUsersAndReports();
              }}
              title="Sync fleet"
              aria-label="Sync fleet"
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200/80 bg-white hover:bg-[#F8FAFC] text-[#0F172A] shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Fleet overview */}
        {tab === 'monitor' && (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
            <div className="rounded-xl border border-[#E5E7EB] bg-white p-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
                Total Fleet
              </div>
            <div className="font-mono-tabular text-xl font-extrabold text-[#111318] mt-1">
              {summary?.totalBuses ?? buses.length}
            </div>
            </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-white p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Hardware / BLE
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-sky-700 mt-1">
              {(summary?.liveHardware ?? 0) + (summary?.liveBle ?? 0)}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-white p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Driver Live
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-emerald-700 mt-1">
              {summary?.liveDriver ?? 0}
            </div>
          </div>

          <div
            className={`rounded-xl border p-3 ${
              (summary?.failoverTicketer ?? 0) > 0
                ? 'border-amber-300 bg-amber-50'
                : 'border-[#E5E7EB] bg-white'
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-900">
              Ticket Collector Failover
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-amber-800 mt-1">
              {summary?.failoverTicketer ?? 0}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-white p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Simulated
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-slate-600 mt-1">
              {summary?.simulated ?? 0}
            </div>
          </div>

          <div
            className={`rounded-xl border p-3 ${
              (summary?.staleOrOffline ?? 0) > 0
                ? 'border-rose-300 bg-rose-50'
                : 'border-[#E5E7EB] bg-white'
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-rose-800">
              Stale / Offline
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-rose-700 mt-1">
              {summary?.staleOrOffline ?? 0}
            </div>
          </div>

          <div
            className={`rounded-xl border p-3 ${
              (summary?.offRouteCount ?? 0) > 0
                ? 'border-rose-300 bg-rose-50'
                : 'border-[#E5E7EB] bg-white'
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Off-Route Alerts
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-[#111318] mt-1">
              {summary?.offRouteCount ?? 0}
            </div>
          </div>
        </div>
        )}

        {adminActionMsg && (
          <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              {adminActionMsg}
            </span>
            <button type="button" onClick={() => setAdminActionMsg(null)}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {adminErrorMsg && (
          <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
            <span>{adminErrorMsg}</span>
            <button type="button" onClick={() => setAdminErrorMsg(null)}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* TAB 1: LIVE CONNECTION MATRIX + FLEET MAP + REAL-TIME ALERT STREAM */}
        {tab === 'monitor' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Connection Matrix Table */}
            <div className="xl:col-span-8 space-y-4">
              <div className="rounded-2xl border border-[#E5E7EB] bg-white overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#E5E7EB]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        ['all', 'All Buses'],
                        ['live', 'Live GPS/HW'],
                        ['failover', 'Failover Active'],
                        ['simulated', 'Simulated'],
                        ['attention', 'Attention Needed'],
                      ] as Array<[MatrixFilter, string]>
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setFilter(key)}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                          filter === key
                            ? 'bg-[#111318] text-white'
                            : 'bg-[#F6F7F9] text-[#5C6472] hover:text-[#111318]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowFleetMap((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1 text-[11px] font-bold text-[#111318]"
                  >
                    <MapIcon className="h-3.5 w-3.5" />
                    {showFleetMap ? 'Hide Map' : 'Show Fleet Map'}
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse table-auto">
                    <thead>
                      <tr className="border-b border-[#E5E7EB] bg-[#F6F7F9] text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
                        <th className="py-2 px-2.5">Vehicle</th>
                        <th className="py-2 px-2">Source</th>
                        <th className="py-2 px-2">Health</th>
                        <th className="py-2 px-2">Driver</th>
                        <th className="py-2 px-2">Ticket Collector</th>
                        <th className="py-2 px-2">BLE</th>
                        <th className="py-2 px-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0F2F5] text-xs">
                      {filteredHealthBuses.map((bus) => {
                        const expanded = expandedBusId === bus.busId;
                        const devMeta = DEVIATION_META[bus.deviationStatus];
                        return (
                          <tr
                            key={bus.busId}
                            onClick={() => {
                              setExpandedBusId(expanded ? null : bus.busId);
                              setSelectedMapBusId(bus.busId);
                            }}
                            className="cursor-pointer hover:bg-[#F9FAFB] transition-colors align-top"
                          >
                            <td className="py-2 px-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                {expanded ? (
                                  <ChevronDown className="h-3.5 w-3.5 text-[#5C6472]" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5 text-[#5C6472]" />
                                )}
                                <div>
                                  <div className="font-mono-tabular font-bold text-[#111318]">
                                    {bus.plateNumber}
                                  </div>
                                  <div className="text-[10px] text-[#5C6472]">
                                    {bus.routeCode} · {bus.direction === 'outbound' ? 'Out' : 'In'}
                                  </div>
                                </div>
                              </div>
                            </td>

                            <td className="py-2 px-2 whitespace-nowrap">
                              <TelemetryBadge source={bus.activeSource} compact />
                              <div className="text-[10px] text-[#5C6472] mt-0.5">
                                {bus.lockMode === 'MANUAL_TICKETER' ? 'MAN_TKT' : bus.lockMode} · {formatAgeMs(bus.lastPingAgeMs)}
                              </div>
                            </td>

                            <td className="py-2 px-2 whitespace-nowrap">
                              <HealthBadge health={bus.connectionHealth} />
                            </td>

                            <td className="py-2 px-2 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    bus.driver.online ? 'bg-emerald-500' : 'bg-slate-300'
                                  }`}
                                />
                                <span className="font-semibold text-[#111318]">
                                  {bus.driver.online ? 'Online' : bus.driver.userId ? 'Idle' : '—'}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 text-[10px] text-[#5C6472] mt-0.5">
                                {bus.driver.batteryPct !== null && (
                                  <span className="inline-flex items-center gap-0.5 font-mono-tabular">
                                    <Battery className="h-2.5 w-2.5" /> {bus.driver.batteryPct}%
                                  </span>
                                )}
                                {bus.driver.lastPingAgeMs !== null && (
                                  <span>{formatAgeMs(bus.driver.lastPingAgeMs)}</span>
                                )}
                              </div>
                            </td>

                            <td className="py-2 px-2 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    bus.ticketer.online
                                      ? 'bg-amber-500'
                                      : bus.ticketer.armed
                                        ? 'bg-emerald-400'
                                        : 'bg-slate-300'
                                  }`}
                                />
                                <span className="font-semibold text-[#111318]">
                                  {bus.ticketer.online
                                    ? 'Active'
                                    : bus.ticketer.armed
                                      ? 'Armed'
                                      : bus.ticketer.userId
                                        ? 'Idle'
                                        : '—'}
                                </span>
                              </div>
                              {bus.ticketer.lastHeartbeatAgeMs !== null && (
                                <div className="text-[10px] text-[#5C6472] mt-0.5">
                                  HB {formatAgeMs(bus.ticketer.lastHeartbeatAgeMs)}
                                </div>
                              )}
                            </td>

                            <td className="py-2 px-2 whitespace-nowrap">
                              {bus.bleLink.connected ? (
                                <span className="inline-flex items-center gap-1 rounded-md bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                                  <Bluetooth className="h-3 w-3" />
                                  {bus.bleLink.rssi ?? -62}
                                </span>
                              ) : (
                                <span className="text-[11px] text-[#8E96A4]">
                                  {bus.bleLink.beaconId ? 'Standby' : 'None'}
                                </span>
                              )}
                            </td>

                            <td className="py-2 px-2.5 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${devMeta.bgClass} ${devMeta.textClass} ${devMeta.borderClass}`}
                              >
                                {devMeta.label}
                                {bus.offRouteMeters > 80 ? ` (${Math.round(bus.offRouteMeters)}m)` : ''}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Expanded Bus Failover Timeline */}
                {expandedBusId && (
                  <div className="border-t border-[#E5E7EB] bg-[#F6F7F9] px-4 py-3">
                    {(() => {
                      const target = filteredHealthBuses.find((b) => b.busId === expandedBusId);
                      if (!target) return null;
                      return (
                        <div className="space-y-2">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
                            Failover History · {target.plateNumber}
                          </div>
                          {target.recentFailovers.length === 0 ? (
                            <p className="text-xs text-[#5C6472]">
                              No failover transitions recorded for this bus yet.
                            </p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {target.recentFailovers.map((ev, idx) => (
                                <div
                                  key={`${ev.at}-${idx}`}
                                  className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-xs"
                                >
                                  <div className="flex items-center justify-between">
                                    <span className="font-bold text-[#111318]">
                                      {ev.from} &rarr; {ev.to}
                                    </span>
                                    <span className="font-mono-tabular text-[10px] text-[#5C6472]">
                                      {new Date(ev.at).toLocaleTimeString()}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-[#5C6472] mt-0.5">
                                    {FAILOVER_REASON_LABEL[ev.reason] ?? ev.reason}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>

              {showFleetMap && (
                <div className="h-[380px] rounded-2xl border border-[#E5E7EB] overflow-hidden shadow-xs">
                  <AddisMap
                    routes={routes}
                    terminals={terminals}
                    positions={positions}
                    selectedRoute={null}
                    selectedDirection="outbound"
                    selectedStop={null}
                    selectedBusId={selectedMapBusId}
                    selectedItinerary={null}
                    userLocation={null}
                    onSelectBus={(pos) => setSelectedMapBusId(pos.busId)}
                  />
                </div>
              )}
            </div>

            {/* Real-Time Connection Alerts Feed */}
            <div className="xl:col-span-4 space-y-4">
              <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-4.5 w-4.5 text-[#D97706]" />
                    <h2 className="font-display text-sm font-bold text-[#111318]">
                      Live Connection Alerts
                    </h2>
                  </div>
                  <span className="rounded-md bg-[#F6F7F9] px-2 py-0.5 font-mono-tabular text-[10px] font-bold text-[#5C6472]">
                    {combinedAlerts.length} events
                  </span>
                </div>

                {combinedAlerts.length === 0 ? (
                  <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-5 text-center space-y-1">
                    <Radio className="h-5 w-5 text-emerald-600 mx-auto" />
                    <div className="text-xs font-bold text-[#111318]">All Connections Nominal</div>
                    <p className="text-[11px] text-[#5C6472]">
                      Driver failovers, low battery alerts, stale buses, and off-route deviations
                      stream here live.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[560px] overflow-y-auto thin-scroll">
                    {combinedAlerts.map((al) => (
                      <div
                        key={al.id}
                        className={`rounded-xl border p-3 text-xs space-y-1 ${
                          al.severity === 'critical'
                            ? 'border-rose-200 bg-rose-50'
                            : al.severity === 'warning'
                              ? 'border-amber-200 bg-amber-50'
                              : 'border-sky-200 bg-sky-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-tabular font-extrabold text-[#111318]">
                            {al.plateNumber} · Line {al.routeCode}
                          </span>
                          <span className="font-mono-tabular text-[10px] text-[#5C6472]">
                            {new Date(al.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="font-semibold text-[#111318]">{al.message}</div>
                        <div className="font-mono-tabular text-[10px] uppercase tracking-wider text-[#5C6472]">
                          {al.code}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: CREW ASSIGNMENT, TELEMETRY DEVICES & PROVISIONING */}
        {tab === 'fleet' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-8 space-y-3">
              <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold text-[#111318]">
                    Fleet Assignments &amp; Hardware Bindings ({buses.length})
                  </h2>
                  <span className="text-[11px] text-[#5C6472]">
                    {drivers.length} drivers · {ticketers.length} ticket collectors available
                  </span>
                </div>

                <div className="space-y-2.5">
                  {buses.map((bus) => {
                    const route = routes.find((r) => r.id === bus.routeId);
                    const draft = deviceDrafts[bus.id] ?? {
                      hardwareDeviceId: bus.hardwareDeviceId ?? '',
                      bleBeaconId: bus.bleBeaconId ?? '',
                    };
                    return (
                      <div
                        key={bus.id}
                        className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3.5 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="rounded-lg bg-[#111318] px-2.5 py-1 font-mono-tabular text-xs font-extrabold text-white">
                              {bus.plateNumber}
                            </span>
                            <span className="text-xs font-bold text-[#111318]">
                              Line {route?.routeNumber ?? '—'} · {bus.direction}
                            </span>
                          </div>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                              bus.status === 'active'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {bus.status}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="flex items-center gap-1 text-[10px] font-bold uppercase text-[#5C6472] mb-1">
                              <UserCheck className="h-3 w-3" /> Assigned Driver
                            </label>
                            <select
                              value={bus.driverId ?? ''}
                              onChange={(e) => void handleAssignDriver(bus.id, e.target.value)}
                              className="w-full rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-2 text-xs font-semibold text-[#111318]"
                            >
                              <option value="">Unassigned</option>
                              {drivers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name} ({d.email})
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="flex items-center gap-1 text-[10px] font-bold uppercase text-[#5C6472] mb-1">
                              <Ticket className="h-3 w-3" /> Assigned Ticket Collector
                            </label>
                            <select
                              value={bus.ticketerId ?? ''}
                              onChange={(e) => void handleAssignTicketer(bus.id, e.target.value)}
                              className="w-full rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-2 text-xs font-semibold text-[#111318]"
                            >
                              <option value="">Unassigned</option>
                              {ticketers.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name} ({t.email})
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
                          <div className="sm:col-span-2">
                            <label className="flex items-center gap-1 text-[10px] font-bold uppercase text-[#5C6472] mb-1">
                              <Cpu className="h-3 w-3" /> Hardware GPS ID
                            </label>
                            <input
                              type="text"
                              value={draft.hardwareDeviceId}
                              onChange={(e) =>
                                setDeviceDrafts((prev) => ({
                                  ...prev,
                                  [bus.id]: { ...draft, hardwareDeviceId: e.target.value },
                                }))
                              }
                              placeholder="OBD-AA-56001"
                              className="w-full rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 font-mono-tabular text-xs text-[#111318]"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="flex items-center gap-1 text-[10px] font-bold uppercase text-[#5C6472] mb-1">
                              <Bluetooth className="h-3 w-3" /> BLE Beacon ID
                            </label>
                            <input
                              type="text"
                              value={draft.bleBeaconId}
                              onChange={(e) =>
                                setDeviceDrafts((prev) => ({
                                  ...prev,
                                  [bus.id]: { ...draft, bleBeaconId: e.target.value },
                                }))
                              }
                              placeholder="BLE-56001"
                              className="w-full rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 font-mono-tabular text-xs text-[#111318]"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleSaveDevices(bus.id)}
                            className="rounded-lg bg-[#111318] hover:bg-[#2B313B] px-3 py-2 text-xs font-bold text-white"
                          >
                            Bind IDs
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Vehicle provisioning */}
            <div className="lg:col-span-4 space-y-4">
              <form
                onSubmit={(e) => void handleCreateBus(e)}
                className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3"
              >
                <div className="flex items-center gap-2">
                  <BusIcon className="h-4 w-4 text-[#111318]" />
                  <h3 className="font-display text-sm font-bold text-[#111318]">
                    Register New Bus
                  </h3>
                </div>
                <input
                  type="text"
                  required
                  value={newPlate}
                  onChange={(e) => setNewPlate(e.target.value)}
                  placeholder="Plate e.g. AA-56009"
                  className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 font-mono-tabular text-xs font-semibold text-[#111318]"
                />
                <select
                  value={newBusRouteId}
                  onChange={(e) => setNewBusRouteId(e.target.value)}
                  className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-xs font-semibold text-[#111318]"
                >
                  {routes.filter((r) => r.apiSynced !== false).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code} · {r.name}
                    </option>
                  ))}
                </select>
                <select
                  value={newBusDir}
                  onChange={(e) => setNewBusDir(e.target.value as BusDirection)}
                  className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-xs font-semibold text-[#111318]"
                >
                  <option value="outbound">Outbound</option>
                  <option value="inbound">Inbound</option>
                </select>
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl vt-gradient vt-gradient-hover py-2.5 text-xs font-bold text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Vehicle
                </button>
              </form>

            </div>
          </div>
        )}

        {/* TAB 3: PASSENGER REPORTS TRIAGE */}
        {tab === 'reports' && (
          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-sm font-bold text-[#111318]">
                Passenger Incident Reports ({filteredReports.length})
              </h2>
              <div className="inline-flex rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-1">
                {(['all', 'open', 'reviewing', 'resolved'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setReportFilter(st)}
                    className={`rounded-lg px-3 py-1 text-[11px] font-bold capitalize ${
                      reportFilter === st
                        ? 'bg-white text-[#111318] shadow-xs'
                        : 'text-[#5C6472]'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {filteredReports.length === 0 ? (
              <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-8 text-center text-xs text-[#5C6472]">
                No reports matching this status filter.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredReports.map((rep) => {
                  const bus = buses.find((b) => b.id === rep.busId);
                  return (
                    <div
                      key={rep.id}
                      className="rounded-2xl border border-[#E5E7EB] bg-[#F6F7F9] p-3.5 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-tabular text-xs font-bold text-[#111318]">
                            {bus?.plateNumber ?? rep.busId.slice(0, 8)}
                          </span>
                          <span className="rounded-md bg-white border border-[#E5E7EB] px-2 py-0.5 text-[10px] font-bold uppercase text-[#111318]">
                            {rep.type}
                          </span>
                        </div>
                        <p className="text-xs text-[#2B313B] leading-relaxed">{rep.description}</p>
                        {rep.photoUrl && (
                          <button
                            type="button"
                            onClick={() => setLightboxUrl(rep.photoUrl)}
                            className="group relative block w-full overflow-hidden rounded-xl border border-[#E5E7EB] bg-white"
                          >
                            <img
                              src={rep.photoUrl}
                              alt="Incident evidence"
                              className="h-32 w-full object-cover group-hover:scale-[1.02] transition-transform"
                            />
                            <span className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-white">
                              <ImageIcon className="h-3 w-3" /> Inspect
                            </span>
                          </button>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E5E7EB]">
                        <span className="text-[10px] text-[#5C6472]">
                          {new Date(rep.createdAt).toLocaleString()}
                        </span>
                        <div className="inline-flex rounded-lg border border-[#E5E7EB] bg-white p-0.5">
                          {(['open', 'reviewing', 'resolved'] as ReportStatus[]).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => void handleReportStatus(rep.id, st)}
                              className={`rounded-md px-2 py-1 text-[10px] font-bold capitalize ${
                                rep.status === st
                                  ? st === 'resolved'
                                    ? 'bg-emerald-600 text-white'
                                    : st === 'reviewing'
                                      ? 'bg-amber-500 text-white'
                                      : 'bg-[#111318] text-white'
                                  : 'text-[#5C6472]'
                              }`}
                            >
                              {st}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'analytics' && (
          <MlGraphPanel
            section="analytics"
            allStops={allStops}
            terminals={terminals}
            routes={routes}
            onRefreshData={onRefreshData}
          />
        )}
        {tab === 'routes' && (
          <div className="space-y-4">
            <form
              onSubmit={(e) => void handleCreateRoute(e)}
              className="grid grid-cols-1 gap-3 rounded-2xl border border-[#E5E7EB] bg-white p-4 sm:grid-cols-2"
            >
              <div className="sm:col-span-2">
                <h2 className="font-display text-sm font-bold text-[#111318]">
                  Quick Route Setup
                </h2>
                <p className="mt-1 text-xs text-[#5C6472]">
                  Add a simple two-stop route, or compose a shared canonical route below.
                </p>
              </div>
              <input
                type="text"
                required
                value={newRouteCode}
                onChange={(e) => setNewRouteCode(e.target.value)}
                placeholder="Route Code (e.g. EXP1)"
                aria-label="Route code"
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 font-mono-tabular text-xs font-semibold"
              />
              <input
                type="text"
                required
                value={newRouteName}
                onChange={(e) => setNewRouteName(e.target.value)}
                placeholder="Piassa - Megenagna Express"
                aria-label="Route name"
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-xs font-semibold"
              />
              <input
                type="text"
                required
                value={newStopA}
                onChange={(e) => setNewStopA(e.target.value)}
                placeholder="Stop 1, lat, lng"
                aria-label="First stop name and coordinates"
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-xs"
              />
              <input
                type="text"
                required
                value={newStopB}
                onChange={(e) => setNewStopB(e.target.value)}
                placeholder="Stop 2, lat, lng"
                aria-label="Second stop name and coordinates"
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-xs"
              />
              <button
                type="submit"
                className="rounded-xl bg-[#111318] py-2.5 text-xs font-bold text-white hover:bg-[#2B313B] sm:col-span-2"
              >
                Create Route
              </button>
            </form>
            <MlGraphPanel
              section="routes"
              allStops={allStops}
              terminals={terminals}
              routes={routes}
              onRefreshData={onRefreshData}
            />
          </div>
        )}
      </div>

      {/* Photo Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-[1400] flex items-center justify-center bg-black/80 p-4"
        >
          <img
            src={lightboxUrl}
            alt="Full report attachment"
            className="max-h-[85vh] max-w-full rounded-2xl shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}
