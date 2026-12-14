import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  GitFork,
  Navigation,
  Play,
  Power,
  Radio,
  Satellite,
  ShieldCheck,
  Square,
  Sun,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { getStoredToken } from '../lib/api';
import { getRouteShape } from '../lib/geo';
import {
  type DetourStateUpdate,
  OffRouteDetourMatcher,
} from '../lib/detourMapMatcher';
import {
  IndexedDbPingBackend,
  MemoryPingBackend,
  OfflinePingQueue,
  type QueuedDriverPing,
} from '../lib/offlinePingQueue';
import {
  type LngLat,
  RoutePolylineIndex,
} from '../lib/yangoRoadTracker';
import { perturbCoordinateMeters, toLngLatCoords } from '../components/map/mapStyles';
import type { Bus, BusOperator, BusPosition, BusRoute, PublicUser } from '../types/transit';

interface DriverBroadcasterProps {
  user: PublicUser | null;
  routes: BusRoute[];
  buses: Bus[];
  onPositionUpdate?: (pos: BusPosition) => void;
  onRequireSignIn?: () => void;
}

type WakeLockStatus = 'active' | 'standby' | 'unsupported';

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
}

const DEFAULT_DRIVER_CORRIDOR: LngLat[] = [
  [38.7613, 9.0618],
  [38.7618, 9.0542],
  [38.7634, 9.0468],
  [38.7631, 9.0394],
  [38.7637, 9.0332],
  [38.7615, 9.0265],
  [38.7616, 9.0191],
  [38.7612, 9.0105],
  [38.7582, 9.0052],
  [38.7596, 8.9978],
];

function computeApproxDistM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const cosLat = Math.cos(((lat1 + lat2) * 0.5 * Math.PI) / 180);
  const dx = (lon2 - lon1) * 111_320 * cosLat;
  const dy = (lat2 - lat1) * 111_320;
  return Math.hypot(dx, dy);
}

export function DriverBroadcaster({
  user,
  routes,
  buses,
  onPositionUpdate,
  onRequireSignIn,
}: DriverBroadcasterProps) {
  const assignedBus = useMemo(() => {
    if (user) {
      const direct = buses.find((b) => b.driverId === user.id || b.ticketerId === user.id);
      if (direct) return direct;
    }
    return buses[0] ?? null;
  }, [buses, user]);

  const initialRoute = useMemo(() => {
    if (assignedBus) {
      const found = routes.find((r) => r.id === assignedBus.routeId);
      if (found) return found;
    }
    return routes[0] ?? null;
  }, [assignedBus, routes]);

  const [plateNumber, setPlateNumber] = useState(assignedBus?.plateNumber ?? 'AA-56001');
  const [operator, setOperator] = useState<BusOperator>(initialRoute?.operator ?? 'Anbessa');
  const [selectedRouteCode, setSelectedRouteCode] = useState(initialRoute?.code ?? 'AB056');
  const [crowdLevel, setCrowdLevel] = useState<'low' | 'medium' | 'full'>('medium');
  const [batteryPct, setBatteryPct] = useState<number>(82);

  const [shiftActive, setShiftActive] = useState(false);
  const [wakeLockStatus, setWakeLockStatus] = useState<WakeLockStatus>(() =>
    typeof navigator !== 'undefined' && 'wakeLock' in navigator ? 'standby' : 'unsupported',
  );
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [simulatedDrive, setSimulatedDrive] = useState(false);

  const [queuedCount, setQueuedCount] = useState(0);
  const [sentTotal, setSentTotal] = useState(0);
  const [gpsAccuracyM, setGpsAccuracyM] = useState<number | null>(null);
  const [droppedLowAccuracy, setDroppedLowAccuracy] = useState(0);
  const [detourState, setDetourState] = useState<DetourStateUpdate | null>(null);
  const [detourPingsLeft, setDetourPingsLeft] = useState(0);
  const [statusLog, setStatusLog] = useState<string[]>([]);

  const operatorRoutes = useMemo(() => {
    const filtered = routes.filter((r) => r.operator === operator);
    return filtered.length > 0 ? filtered : routes;
  }, [routes, operator]);

  const activeRoute = useMemo(
    () =>
      routes.find((r) => r.code === selectedRouteCode) ??
      operatorRoutes[0] ??
      routes[0] ??
      null,
    [routes, operatorRoutes, selectedRouteCode],
  );

  // Sync defaults cleanly when buses/routes load async
  useEffect(() => {
    if (assignedBus && !plateNumber) {
      setPlateNumber(assignedBus.plateNumber);
    }
  }, [assignedBus, plateNumber]);

  useEffect(() => {
    if (operatorRoutes.length > 0 && !operatorRoutes.some((r) => r.code === selectedRouteCode)) {
      setSelectedRouteCode(operatorRoutes[0].code);
    }
  }, [operatorRoutes, selectedRouteCode]);

  const corridorPolyline = useMemo(() => {
    const raw = activeRoute ? toLngLatCoords(getRouteShape(activeRoute, 'outbound')) : [];
    return new RoutePolylineIndex(raw.length >= 2 ? raw : DEFAULT_DRIVER_CORRIDOR);
  }, [activeRoute]);

  const canPostToBackend = Boolean(
    user &&
      (user.role === 'driver' || user.role === 'ticketer' || user.role === 'admin') &&
      getStoredToken(),
  );

  const simulateOfflineRef = useRef(simulateOffline);
  simulateOfflineRef.current = simulateOffline;
  const browserOnlineRef = useRef(browserOnline);
  browserOnlineRef.current = browserOnline;
  const canPostRef = useRef(canPostToBackend);
  canPostRef.current = canPostToBackend;
  const activeBusIdRef = useRef(assignedBus?.id);
  activeBusIdRef.current = assignedBus?.id;
  const onPositionUpdateRef = useRef(onPositionUpdate);
  onPositionUpdateRef.current = onPositionUpdate;
  const shiftTripIdRef = useRef(`trip_${Date.now()}`);
  const detourRemainingRef = useRef(0);

  const pushLog = useCallback((entry: string) => {
    const stamp = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setStatusLog((prev) => [`[${stamp}] ${entry}`, ...prev].slice(0, 12));
  }, []);

  // Durable IndexedDB FIFO Queue (25-item batch upload on reconnect)
  const queueRef = useRef<OfflinePingQueue | null>(null);
  if (!queueRef.current) {
    const backend =
      typeof indexedDB !== 'undefined'
        ? new IndexedDbPingBackend('velocitytrack_driver_pwa_db', 'gps_pings')
        : new MemoryPingBackend();

    queueRef.current = new OfflinePingQueue({
      backend,
      batchSize: 25,
      maxBufferedPings: 2000,
      isOnline: () => !simulateOfflineRef.current && browserOnlineRef.current,
      onQueueCountChange: (count) => setQueuedCount(count),
      sendBatch: async (pings: QueuedDriverPing[]) => {
        if (simulateOfflineRef.current || !browserOnlineRef.current) {
          throw new Error('Network offline');
        }

        const token = getStoredToken();
        if (canPostRef.current && token) {
          const res = await fetch('/api/telemetry/batch', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              pings: pings.map((p) => ({
                ...p,
                busId: p.busId ?? activeBusIdRef.current,
              })),
            }),
          });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const json = (await res.json()) as {
            data?: { latestPosition?: BusPosition | null };
          };
          if (json?.data?.latestPosition) {
            onPositionUpdateRef.current?.(json.data.latestPosition);
          }
        } else {
          // Local PWA loopback acknowledgement when previewing without crew JWT
          await Promise.resolve();
        }
        setSentTotal((prev) => prev + pings.length);
      },
    });
  }

  // Reconcile persisted IndexedDB count on mount
  useEffect(() => {
    void queueRef.current?.getQueuedCount().then((c) => setQueuedCount(c));
  }, []);

  // Re-flush when returning online (both browser event & demo offline toggle)
  useEffect(() => {
    const onOnline = () => {
      setBrowserOnline(true);
      browserOnlineRef.current = true;
      void queueRef.current?.flush().then((res) => {
        if (res.flushedCount > 0) {
          pushLog(`Reconnected — flushed ${res.flushedCount} buffered GPS pings chronologically.`);
        }
      });
    };
    const onOffline = () => {
      setBrowserOnline(false);
      browserOnlineRef.current = false;
      pushLog('Cellular signal lost — queuing GPS packets to IndexedDB.');
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [pushLog]);

  useEffect(() => {
    if (!simulateOffline && browserOnline) {
      void queueRef.current?.flush().then((res) => {
        if (res.flushedCount > 0) {
          pushLog(`Back online — flushed ${res.flushedCount} queued pings in batch.`);
        }
      });
    }
  }, [simulateOffline, browserOnline, pushLog]);

  // Off-Route HMM Detour Matcher synchronized to selected route polyline
  const detourMatcherRef = useRef<OffRouteDetourMatcher>(new OffRouteDetourMatcher(corridorPolyline));
  useEffect(() => {
    detourMatcherRef.current = new OffRouteDetourMatcher(corridorPolyline, {
      provider: 'osrm',
      offRouteThresholdM: 85,
      rejoinThresholdM: 45,
      consecutiveOffRouteToTrigger: 3,
      consecutiveOnRouteToRejoin: 2,
    });
    setDetourState(null);
  }, [corridorPolyline]);

  // Screen Wake Lock manager + visibilitychange auto-reacquire
  const wakeLockSentinelRef = useRef<WakeLockSentinelLike | null>(null);
  const acquireWakeLock = useCallback(async () => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      setWakeLockStatus('unsupported');
      return;
    }
    try {
      const apiWakeLock = (
        navigator as unknown as {
          wakeLock: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
        }
      ).wakeLock;
      const sentinel = await apiWakeLock.request('screen');
      wakeLockSentinelRef.current = sentinel;
      setWakeLockStatus('active');
    } catch {
      setWakeLockStatus('unsupported');
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    const cur = wakeLockSentinelRef.current;
    wakeLockSentinelRef.current = null;
    if (cur && !cur.released) {
      void cur.release().catch(() => {});
    }
    setWakeLockStatus((prev) => (prev === 'unsupported' ? 'unsupported' : 'standby'));
  }, []);

  useEffect(() => {
    if (!shiftActive) {
      releaseWakeLock();
      return;
    }
    void acquireWakeLock();

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && shiftActive) {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      releaseWakeLock();
    };
  }, [shiftActive, acquireWakeLock, releaseWakeLock]);

  const crowdRef = useRef(crowdLevel);
  crowdRef.current = crowdLevel;
  const batteryRef = useRef(batteryPct);
  batteryRef.current = batteryPct;
  const plateRef = useRef(plateNumber);
  plateRef.current = plateNumber;
  const routeCodeRef = useRef(activeRoute?.code ?? selectedRouteCode);
  routeCodeRef.current = activeRoute?.code ?? selectedRouteCode;

  const submitGpsReading = useCallback(
    async (input: {
      lat: number;
      lon: number;
      speedKmh: number;
      headingDeg: number;
      accuracyM: number;
    }) => {
      const nowMs = Date.now();
      setGpsAccuracyM(Math.round(input.accuracyM));

      // Evaluate corridor adherence vs HMM detour fallback
      const detourUpdate = await detourMatcherRef.current.processFix({
        lat: input.lat,
        lon: input.lon,
        speedKmh: input.speedKmh,
        headingDeg: input.headingDeg,
        accuracyM: input.accuracyM,
        timestampMs: nowMs,
      });
      setDetourState(detourUpdate);
      if (detourUpdate.event === 'DETOUR_STARTED') {
        pushLog(
          `DETOUR_STARTED (${Math.round(detourUpdate.lateralErrorM)}m off corridor) — HMM street-matched.`,
        );
      } else if (detourUpdate.event === 'DETOUR_CLEARED') {
        pushLog('DETOUR_CLEARED — bus rejoined scheduled corridor.');
      }

      const [finalLon, finalLat] = detourUpdate.snappedCoord;
      const ping: QueuedDriverPing = {
        trip_id: shiftTripIdRef.current,
        busId: activeBusIdRef.current,
        bus_number: routeCodeRef.current,
        plate_number: plateRef.current.trim().toUpperCase() || 'AA-56001',
        lat: Number(finalLat.toFixed(6)),
        lon: Number(finalLon.toFixed(6)),
        speed_kmh: Number(input.speedKmh.toFixed(1)),
        heading: Math.round(input.headingDeg),
        accuracy_m: Math.round(input.accuracyM),
        crowd_level: crowdRef.current,
        battery_pct: batteryRef.current,
        recorded_at: new Date(nowMs).toISOString(),
      };

      const res = await queueRef.current?.enqueueAndSync(ping);
      if (res && !res.sent) {
        pushLog(`Offline buffer +1 -> ${res.queuedCount} queued in IndexedDB.`);
      }
    },
    [pushLog],
  );

  // Real Browser Geolocation Watcher (active shift & simulatedDrive off; filters >65m noise)
  useEffect(() => {
    if (!shiftActive || simulatedDrive) return;
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      pushLog('Browser geolocation unavailable — enable Simulated Drive Mode below to test.');
      return;
    }

    let lastSentAt = 0;
    let lastSentCoord: { lat: number; lon: number } | null = null;

    const watchId = navigator.geolocation.watchPosition(
      (geo) => {
        const acc = geo.coords.accuracy ?? 25;
        if (acc > 65) {
          setGpsAccuracyM(Math.round(acc));
          setDroppedLowAccuracy((c) => c + 1);
          return;
        }
        const now = Date.now();
        const movedM = lastSentCoord
          ? computeApproxDistM(
              lastSentCoord.lat,
              lastSentCoord.lon,
              geo.coords.latitude,
              geo.coords.longitude,
            )
          : Infinity;

        if (now - lastSentAt < 4000 && movedM <= 25) return;
        lastSentAt = now;
        lastSentCoord = { lat: geo.coords.latitude, lon: geo.coords.longitude };

        void submitGpsReading({
          lat: geo.coords.latitude,
          lon: geo.coords.longitude,
          speedKmh: Math.max(0, (geo.coords.speed ?? 0) * 3.6),
          headingDeg: geo.coords.heading ?? 0,
          accuracyM: acc,
        });
      },
      (err) => {
        pushLog(`GPS watch notice: ${err.message}`);
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 },
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [shiftActive, simulatedDrive, submitGpsReading, pushLog]);

  // Simulated 4-second Drive Streamer (with Force Detour Deviation offset)
  useEffect(() => {
    if (!shiftActive || !simulatedDrive) return;
    let simDistM = 0;

    const tick = () => {
      simDistM = (simDistM + 64) % Math.max(120, corridorPolyline.totalLengthM);
      const { coord, bearingDeg } = corridorPolyline.sampleAtDistance(simDistM, 15);
      let [lon, lat] = coord;

      if (detourRemainingRef.current > 0) {
        const shifted = perturbCoordinateMeters(lon, lat, bearingDeg, 140);
        lon = shifted.lon;
        lat = shifted.lat;
        detourRemainingRef.current -= 1;
        setDetourPingsLeft(detourRemainingRef.current);
      } else {
        // Mild natural +/-7m sensor jitter while staying well inside 85m corridor threshold
        const jitter = perturbCoordinateMeters(lon, lat, bearingDeg, (Math.random() - 0.5) * 14);
        lon = jitter.lon;
        lat = jitter.lat;
      }

      void submitGpsReading({
        lat,
        lon,
        speedKmh: 28,
        headingDeg: bearingDeg,
        accuracyM: 9,
      });
    };

    tick();
    const timer = setInterval(tick, 4000);
    return () => clearInterval(timer);
  }, [shiftActive, simulatedDrive, corridorPolyline, submitGpsReading]);

  const handleToggleShift = () => {
    if (!shiftActive) {
      shiftTripIdRef.current = `trip_${Date.now()}`;
      setShiftActive(true);
      pushLog(`Started shift on ${activeRoute?.code ?? selectedRouteCode} (${plateNumber}).`);
    } else {
      setShiftActive(false);
      setSimulatedDrive(false);
      pushLog('Ended driver shift cleanly.');
    }
  };

  const handleForceDetour = () => {
    if (!shiftActive || !simulatedDrive) {
      shiftTripIdRef.current = `trip_${Date.now()}`;
      setShiftActive(true);
      setSimulatedDrive(true);
    }
    detourRemainingRef.current = 5;
    setDetourPingsLeft(5);
    pushLog('Injecting ~140m parallel street detour for 5 GPS pings…');
  };

  const isEffectivelyOnline = browserOnline && !simulateOffline;
  const effectiveStatusOffline = !isEffectivelyOnline || queuedCount > 0;

  return (
    <div className="h-full w-full overflow-y-auto thin-scroll bg-[#F4F5F7]">
      <div className="mx-auto max-w-xl px-3.5 py-4 sm:py-6 space-y-3.5">
        {/* Top Connection + Wake Lock Status Header */}
        <div className="rounded-2xl bg-[#111318] text-white p-4 shadow-md space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-[#F5B800] px-2 py-0.5 font-mono-tabular text-[10px] font-extrabold text-[#111318]">
                  DRIVER PWA
                </span>
                <span className="text-[11px] font-medium text-[#D1D5DB]">
                  {canPostToBackend ? 'Live Fleet Link' : 'Sandbox Preview Mode'}
                </span>
              </div>
              <h1 className="font-display text-lg font-extrabold mt-1">
                Offline-Resilient GPS Broadcaster
              </h1>
            </div>

            {!canPostToBackend && onRequireSignIn && (
              <button
                type="button"
                onClick={onRequireSignIn}
                className="rounded-xl border border-white/20 bg-white/10 hover:bg-white/20 px-3 py-1.5 text-[11px] font-bold text-[#F5B800] transition-colors"
              >
                Sign In Crew
              </button>
            )}
          </div>

          {/* Prominent Online / Buffering + Wake Lock + GPS Accuracy Strip */}
          <div className="flex flex-wrap items-center gap-2">
            {effectiveStatusOffline ? (
              <span
                data-testid="driver-status-pill"
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 border border-amber-400/50 px-3 py-1 font-mono-tabular text-xs font-extrabold text-amber-200"
              >
                <WifiOff className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                OFFLINE · BUFFERING ({queuedCount} {queuedCount === 1 ? 'ping' : 'pings'} saved)
              </span>
            ) : (
              <span
                data-testid="driver-status-pill"
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 px-3 py-1 font-mono-tabular text-xs font-extrabold text-emerald-200"
              >
                <Wifi className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
                ONLINE · LIVE
              </span>
            )}

            <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white">
              <Sun className="h-3 w-3 text-[#F5B800]" />
              Screen Awake:{' '}
              <strong>
                {wakeLockStatus === 'active'
                  ? 'ON'
                  : wakeLockStatus === 'unsupported'
                    ? 'Unsupported'
                    : 'Standby'}
              </strong>
            </span>

            <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 font-mono-tabular text-[11px] font-semibold text-[#D1D5DB]">
              <Satellite className="h-3 w-3 text-sky-300" />
              {gpsAccuracyM !== null ? `GPS ±${gpsAccuracyM}m` : 'GPS ready'}
            </span>
          </div>
        </div>

        {/* Shift Setup Card */}
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3.5 shadow-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
                Plate Number
              </span>
              <input
                type="text"
                disabled={shiftActive}
                value={plateNumber}
                onChange={(e) => setPlateNumber(e.target.value)}
                placeholder="AA-03-48291"
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2.5 font-mono-tabular text-sm font-bold text-[#111318] focus:border-[#111318] focus:bg-white focus:outline-none disabled:opacity-60"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
                Operator
              </span>
              <select
                disabled={shiftActive}
                value={operator}
                onChange={(e) => setOperator(e.target.value as BusOperator)}
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2.5 text-sm font-bold text-[#111318] focus:border-[#111318] focus:bg-white focus:outline-none disabled:opacity-60"
              >
                <option value="Anbessa">Anbessa City Bus</option>
                <option value="Sheger">Sheger Mass Transit</option>
                <option value="Green Addis">Green Addis (Velocity)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="sm:col-span-2 block space-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
                Bus Number / Corridor
              </span>
              <select
                disabled={shiftActive}
                value={selectedRouteCode}
                onChange={(e) => setSelectedRouteCode(e.target.value)}
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2.5 text-xs font-bold text-[#111318] focus:border-[#111318] focus:bg-white focus:outline-none disabled:opacity-60"
              >
                {operatorRoutes.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.routeNumber} ({r.code}) · {r.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
                <BatteryCharging className="h-3.5 w-3.5 text-emerald-600" />
                EV SoC %
              </span>
              <input
                type="number"
                min={0}
                max={100}
                value={batteryPct}
                onChange={(e) =>
                  setBatteryPct(Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                }
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 font-mono-tabular text-sm font-bold text-[#111318]"
              />
            </label>
          </div>

          {/* Large Driver Tap Crowd Pills */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
              Cabin Occupancy
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'low', label: 'Low', hint: 'Seats open' },
                  { id: 'medium', label: 'Medium', hint: 'Standing room' },
                  { id: 'full', label: 'Full', hint: 'At capacity' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCrowdLevel(opt.id)}
                  className={`rounded-xl border px-3 py-2.5 text-center transition-colors ${
                    crowdLevel === opt.id
                      ? 'border-[#111318] bg-[#111318] text-[#F5B800]'
                      : 'border-[#E5E7EB] bg-[#F6F7F9] text-[#111318] hover:border-[#9CA3AF]'
                  }`}
                >
                  <div className="text-xs font-extrabold">{opt.label}</div>
                  <div
                    className={`text-[10px] ${
                      crowdLevel === opt.id ? 'text-[#D1D5DB]' : 'text-[#5C6472]'
                    }`}
                  >
                    {opt.hint}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Primary Shift Action Button */}
          <button
            type="button"
            onClick={handleToggleShift}
            className={`w-full flex items-center justify-center gap-2 rounded-2xl py-3.5 text-sm font-extrabold transition-colors shadow-sm ${
              shiftActive
                ? 'bg-rose-600 hover:bg-rose-700 text-white'
                : 'bg-[#F5B800] hover:bg-[#E5AC00] text-[#111318]'
            }`}
          >
            {shiftActive ? (
              <>
                <Square className="h-4 w-4" />
                End Shift
              </>
            ) : (
              <>
                <Power className="h-4 w-4" />
                Start Shift
              </>
            )}
          </button>
        </div>

        {/* Live Map-Match & Telemetry Counters */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-xl border border-[#E5E7EB] bg-white p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Sent Batched
            </div>
            <div className="font-mono-tabular text-lg font-extrabold text-[#111318] mt-0.5">
              {sentTotal}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-white p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              IDB Queued
            </div>
            <div
              data-testid="queued-count-value"
              className={`font-mono-tabular text-lg font-extrabold mt-0.5 ${
                queuedCount > 0 ? 'text-amber-600' : 'text-emerald-700'
              }`}
            >
              {queuedCount}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-white p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Route Lock
            </div>
            <div className="mt-0.5">
              {detourState?.mode === 'detour' ? (
                <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 font-mono-tabular text-[10px] font-extrabold text-amber-900">
                  <AlertTriangle className="h-3 w-3" />
                  DETOUR HMM
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 font-mono-tabular text-[10px] font-extrabold text-emerald-800">
                  <ShieldCheck className="h-3 w-3" />
                  CORRIDOR
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Live Verification Controls (Simulated Drive, Offline Toggle, Detour Test) */}
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#111318]" />
              <span className="text-xs font-extrabold uppercase tracking-wider text-[#111318]">
                Live Verification &amp; Demo Controls
              </span>
            </div>
            {droppedLowAccuracy > 0 && (
              <span className="font-mono-tabular text-[10px] font-semibold text-[#5C6472]">
                Filtered {droppedLowAccuracy} noisy (&gt;65m)
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => {
                if (!simulatedDrive && !shiftActive) {
                  shiftTripIdRef.current = `trip_${Date.now()}`;
                  setShiftActive(true);
                }
                setSimulatedDrive((v) => !v);
                pushLog(
                  !simulatedDrive
                    ? 'Simulated 4s Drive Mode enabled.'
                    : 'Simulated Drive Mode paused.',
                );
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-bold transition-colors ${
                simulatedDrive
                  ? 'border-[#111318] bg-[#111318] text-[#F5B800]'
                  : 'border-[#E5E7EB] bg-[#F6F7F9] text-[#111318] hover:border-[#111318]'
              }`}
            >
              {simulatedDrive ? <Navigation className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {simulatedDrive ? 'Simulated Drive: ON' : 'Simulated Drive Mode'}
            </button>

            <button
              type="button"
              onClick={handleForceDetour}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-bold transition-colors ${
                detourPingsLeft > 0 || detourState?.mode === 'detour'
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-[#E5E7EB] bg-[#F6F7F9] text-[#111318] hover:border-[#111318]'
              }`}
            >
              <GitFork className="h-3.5 w-3.5" />
              {detourPingsLeft > 0 ? `Detouring (${detourPingsLeft})` : 'Force Detour Deviation'}
            </button>

            <button
              type="button"
              onClick={() => {
                setSimulateOffline((v) => {
                  const next = !v;
                  pushLog(
                    next
                      ? 'Simulated Network Offline ON — buffering pings in IndexedDB.'
                      : 'Network restored — triggering FIFO batch flush.',
                  );
                  return next;
                });
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-bold transition-colors ${
                simulateOffline
                  ? 'border-amber-400 bg-amber-500 text-[#111318]'
                  : 'border-[#E5E7EB] bg-[#F6F7F9] text-[#111318] hover:border-[#111318]'
              }`}
            >
              {simulateOffline ? <WifiOff className="h-3.5 w-3.5" /> : <Radio className="h-3.5 w-3.5" />}
              {simulateOffline ? 'Network Offline: ON' : 'Simulate Network Offline'}
            </button>
          </div>

          {/* Detour & Stream Log */}
          {statusLog.length > 0 && (
            <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-2.5 space-y-1 max-h-36 overflow-y-auto thin-scroll">
              {statusLog.map((line, i) => (
                <div
                  key={`${i}-${line.slice(0, 14)}`}
                  className="flex items-start gap-1.5 font-mono-tabular text-[11px] text-[#111318]"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{line}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
