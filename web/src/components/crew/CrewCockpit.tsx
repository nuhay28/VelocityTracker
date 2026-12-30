import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BatteryCharging,
  BatteryWarning,
  Bluetooth,
  BluetoothOff,
  CheckCircle2,
  Navigation,
  Play,
  Power,
  Radio,
  ShieldAlert,
  Signal,
  Square,
  Ticket,
  WifiOff,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import {
  ADDIS_MESKEL_SQ,
  getRouteShape,
  haversineMeters,
  routeCodesMatch,
  samplePointAlongPolyline,
} from '../../lib/geo';
import type { CrewPromoteEvent, VelocitySocketClient } from '../../lib/socket';
import { TELEMETRY_SOURCE_META } from '../../lib/telemetryMeta';
import type {
  AddisTerminal,
  Bus,
  BusDirection,
  BusPosition,
  BusRoute,
  CrowdLevel,
  PublicUser,
  SignalQuality,
} from '../../types/transit';
import { HealthBadge, TelemetryBadge } from '../common/BrandMark';
import { AddisMap } from '../map/AddisMap';
import { BlePairingModal } from './BlePairingModal';

interface CrewCockpitProps {
  user: PublicUser;
  buses: Bus[];
  routes: BusRoute[];
  terminals: AddisTerminal[];
  positions: BusPosition[];
  socketClient: VelocitySocketClient;
  promoteEvent: CrewPromoteEvent | null;
  onClearPromoteEvent: () => void;
  onPositionUpdate: (pos: BusPosition) => void;
}

type TelemetryInputMode = 'addis-drive-sim' | 'phone-gps';

interface BufferedPing {
  busId: string;
  lat: number;
  lng: number;
  speedMps: number;
  headingDeg: number;
  accuracyMeters: number;
  batteryPct?: number;
  crowdLevel?: CrowdLevel;
  signalQuality: SignalQuality;
  bleConnected: boolean;
  bleRssi?: number;
  clientTimestamp: string;
}

const MAX_BUFFER = 60;

export function CrewCockpit({
  user,
  buses,
  routes,
  terminals,
  positions,
  socketClient,
  promoteEvent,
  onClearPromoteEvent,
  onPositionUpdate,
}: CrewCockpitProps) {
  const assignedBuses = useMemo(
    () =>
      buses.filter((bus) =>
        user.role === 'ticketer' ? bus.ticketerId === user.id : bus.driverId === user.id,
      ),
    [buses, user.id, user.role],
  );
  const assignedBus = assignedBuses[0] ?? null;

  const [selectedBusId, setSelectedBusId] = useState<string>(assignedBus?.id ?? '');
  const activeBus = useMemo(
    () => assignedBuses.find((bus) => bus.id === selectedBusId) ?? assignedBus,
    [assignedBuses, selectedBusId, assignedBus],
  );

  const liveBusPos = useMemo(
    () => positions.find((p) => p.busId === activeBus?.id) ?? null,
    [positions, activeBus?.id],
  );

  const activeRoute = useMemo(() => {
    if (!activeBus) return null;
    return (
      routes.find(
        (r) =>
          r.id === activeBus.routeId ||
          (liveBusPos ? routeCodesMatch(r.code, liveBusPos.routeCode) : false),
      ) ??
      null
    );
  }, [activeBus, routes, liveBusPos]);

  const [direction, setDirection] = useState<BusDirection>(activeBus?.direction ?? 'outbound');
  const [inputMode, setInputMode] = useState<TelemetryInputMode>(
    user.role === 'ticketer' ? 'phone-gps' : 'addis-drive-sim',
  );
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const [standbyArmed, setStandbyArmed] = useState(user.role === 'ticketer');
  const [batteryPct, setBatteryPct] = useState<number | null>(null);
  const [simulateBattery, setSimulateBattery] = useState(false);
  const [testBatteryPct, setTestBatteryPct] = useState(82);
  const [signalQuality, setSignalQuality] = useState<SignalQuality>('good');
  const [crowdLevel, setCrowdLevel] = useState<CrowdLevel | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const reportedBatteryPct = simulateBattery ? testBatteryPct : batteryPct;

  const [bleOpen, setBleOpen] = useState(false);
  const [bleConnected, setBleConnected] = useState(false);
  const [bleBeaconId, setBleBeaconId] = useState<string | null>(null);
  const [bleRssi, setBleRssi] = useState<number>(-62);

  const [driveSpeedKmh, setDriveSpeedKmh] = useState(24);
  const [lastPingInfo, setLastPingInfo] = useState<{
    lat: number;
    lng: number;
    speedMps: number;
    accuracyM: number;
    cadenceMs: number;
    sentAt: string;
  } | null>(null);

  const [offlineBuffer, setOfflineBuffer] = useState<BufferedPing[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hysteresisRemainingSec, setHysteresisRemainingSec] = useState(0);

  const [liveGpsSample, setLiveGpsSample] = useState<{
    lat: number;
    lng: number;
    accuracyM: number;
    updatedAt: string;
  } | null>(null);

  const simProgressRef = useRef<number>(1200);
  const lastGpsSampleRef = useRef<{ lat: number; lng: number; ts: number } | null>(null);
  const liveGpsRef = useRef<{
    lat: number;
    lng: number;
    speedMps: number;
    headingDeg: number;
    accuracyM: number;
  } | null>(null);

  useEffect(() => {
    if (activeBus && !selectedBusId) {
      setSelectedBusId(activeBus.id);
      setDirection(activeBus.direction);
    }
  }, [activeBus, selectedBusId]);

  useEffect(() => {
    if (selectedBusId && !assignedBuses.some((bus) => bus.id === selectedBusId)) {
      setSelectedBusId(assignedBus?.id ?? '');
    }
  }, [assignedBuses, assignedBus, selectedBusId]);

  // Try reading real browser Battery Status API once if available
  useEffect(() => {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number; addEventListener?: (e: string, cb: () => void) => void }>;
    };
    if (typeof nav.getBattery === 'function') {
      nav
        .getBattery()
        .then((batt) => {
          setBatteryPct(Math.round(batt.level * 100));
        })
        .catch(() => {
          setBatteryPct(null);
        });
    }
  }, []);

  // Keep Screen Wake Lock active while broadcasting live GPS
  useEffect(() => {
    if (!isBroadcasting) {
      setWakeLockActive(false);
      return;
    }
    const nav = navigator as Navigator & {
      wakeLock?: {
        request: (type: 'screen') => Promise<{ release: () => Promise<void> }>;
      };
    };
    let sentinel: { release: () => Promise<void> } | null = null;
    let cancelled = false;

    if (nav.wakeLock?.request) {
      nav.wakeLock
        .request('screen')
        .then((s) => {
          if (cancelled) {
            void s.release().catch(() => {});
            return;
          }
          sentinel = s;
          setWakeLockActive(true);
        })
        .catch(() => {
          setWakeLockActive(false);
        });
    }

    return () => {
      cancelled = true;
      setWakeLockActive(false);
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [isBroadcasting]);

  // Register crew socket room
  useEffect(() => {
    if (activeBus?.id && socketClient.isConnected()) {
      socketClient.registerCrew(activeBus.id);
    }
  }, [activeBus?.id, socketClient]);

  // Countdown for 30s manual takeover lock
  useEffect(() => {
    if (hysteresisRemainingSec <= 0) return;
    const t = setInterval(() => {
      setHysteresisRemainingSec((s) => Math.max(0, s - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [hysteresisRemainingSec]);

  // Auto-promote the ticket collector when the server hands off telemetry.
  useEffect(() => {
    if (promoteEvent && activeBus && promoteEvent.busId === activeBus.id) {
      setIsBroadcasting(true);
      setStandbyArmed(false);
      setStatusNotice(`Auto-promoted to live telemetry (${promoteEvent.reason})`);
    }
  }, [promoteEvent, activeBus]);

  // Watch real Phone GPS when in phone-gps mode
  useEffect(() => {
    if (!isBroadcasting || inputMode !== 'phone-gps') {
      liveGpsRef.current = null;
      lastGpsSampleRef.current = null;
      setLiveGpsSample(null);
      return;
    }
    if (!('geolocation' in navigator)) {
      setErrorMsg('Browser Geolocation API is not available on this device.');
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (geo) => {
        const acc = Math.round(geo.coords.accuracy ?? 25);
        if (acc > 100) {
          setErrorMsg(`GPS accuracy ${acc}m > 100m gate — waiting for sharper fix.`);
          return;
        }
        const lat = geo.coords.latitude;
        const lng = geo.coords.longitude;
        const prev = lastGpsSampleRef.current;
        const now = Date.now();
        let computedSpeedMps = 0;

        if (prev) {
          const dt = Math.max(0.5, (now - prev.ts) / 1000);
          const dist = haversineMeters(prev, { lat, lng });
          if (dist / dt > 33.3) {
            setErrorMsg('Rejected implausible GPS jump (>120 km/h).');
            return;
          }
          computedSpeedMps = dist / dt;
        }

        const wasEmpty = liveGpsRef.current === null;
        lastGpsSampleRef.current = { lat, lng, ts: now };
        liveGpsRef.current = {
          lat,
          lng,
          speedMps:
            geo.coords.speed !== null && Number.isFinite(geo.coords.speed)
              ? geo.coords.speed
              : Number(computedSpeedMps.toFixed(2)),
          headingDeg:
            geo.coords.heading !== null && Number.isFinite(geo.coords.heading)
              ? geo.coords.heading
              : 0,
          accuracyM: acc,
        };
        setLiveGpsSample({
          lat,
          lng,
          accuracyM: acc,
          updatedAt: new Date(now).toLocaleTimeString(),
        });
        setErrorMsg(null);
        if (wasEmpty) {
          void latestDispatchRef.current();
        }
      },
      (geoErr) => {
        setErrorMsg(`GPS unavailable: ${geoErr.message}. Check phone Location permissions or use Road Sim.`);
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 },
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [isBroadcasting, inputMode]);

  const computeAdaptiveCadenceMs = useCallback(
    (speedMps: number): number => {
      if (reportedBatteryPct !== null && reportedBatteryPct <= 15) return 8000;
      if (speedMps >= 3.0) return 2000;
      if (speedMps >= 0.5) return 4000;
      return 10_000;
    },
    [reportedBatteryPct],
  );

  const dispatchTelemetryPing = useCallback(async () => {
    if (!activeBus || !activeRoute) return;
    if (signalQuality === 'offline') {
      // Buffer latest fix locally while offline
      const sampled =
        inputMode === 'phone-gps'
          ? liveGpsRef.current
          : (() => {
              const shape = getRouteShape(activeRoute, direction);
              const point = samplePointAlongPolyline(shape, simProgressRef.current);
              return {
                lat: point.lat,
                lng: point.lng,
                speedMps: 0,
                headingDeg: point.headingDeg,
                accuracyM: 12,
              };
            })();
      if (!sampled) return;
      const buffered: BufferedPing = {
        busId: activeBus.id,
        lat: sampled.lat,
        lng: sampled.lng,
        speedMps: sampled.speedMps,
        headingDeg: sampled.headingDeg,
        accuracyMeters: sampled.accuracyM,
        ...(reportedBatteryPct !== null ? { batteryPct: reportedBatteryPct } : {}),
        ...(crowdLevel ? { crowdLevel } : {}),
        signalQuality,
        bleConnected,
        bleRssi: bleConnected ? bleRssi : undefined,
        clientTimestamp: new Date().toISOString(),
      };
      setOfflineBuffer((prev) => [buffered, ...prev].slice(0, MAX_BUFFER));
      return;
    }

    let lat = ADDIS_MESKEL_SQ.lat;
    let lng = ADDIS_MESKEL_SQ.lng;
    let speedMps = driveSpeedKmh / 3.6;
    let headingDeg = 0;
    let accuracyMeters = 9;

    const currentCadence = computeAdaptiveCadenceMs(speedMps);

    if (inputMode === 'addis-drive-sim') {
      const shape = getRouteShape(activeRoute, direction);
      simProgressRef.current += speedMps * (currentCadence / 1000);
      const pt = samplePointAlongPolyline(shape, simProgressRef.current);
      lat = pt.lat;
      lng = pt.lng;
      headingDeg = pt.headingDeg;
      simProgressRef.current = pt.progressM;
    } else if (liveGpsRef.current) {
      lat = liveGpsRef.current.lat;
      lng = liveGpsRef.current.lng;
      speedMps = liveGpsRef.current.speedMps;
      headingDeg = liveGpsRef.current.headingDeg;
      accuracyMeters = liveGpsRef.current.accuracyM;
    } else {
      return;
    }

    // Flush latest offline buffered fix first on reconnect
    if (offlineBuffer.length > 0) {
      const [latest] = offlineBuffer;
      try {
        if (socketClient.isConnected()) {
          await socketClient.emitCrewPingWithAck({ ...latest, backfill: false });
        } else {
          await api.sendTelemetryPing({ ...latest, backfill: false });
        }
      } catch {
        /* continue with current fix */
      }
      setOfflineBuffer([]);
    }

    const payload = {
      busId: activeBus.id,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      speedMps: Number(speedMps.toFixed(2)),
      headingDeg: Math.round(headingDeg),
      accuracyMeters,
      ...(reportedBatteryPct !== null ? { batteryPct: reportedBatteryPct } : {}),
      signalQuality,
      bleConnected,
      bleRssi: bleConnected ? bleRssi : undefined,
      ...(crowdLevel ? { crowdLevel } : {}),
      clientTimestamp: new Date().toISOString(),
    };

    try {
      let acceptedPos: BusPosition | null = null;
      let rejectedReason: string | undefined;

      if (socketClient.isConnected()) {
        const sockRes = await socketClient.emitCrewPingWithAck(payload);
        if (sockRes.ok) {
          acceptedPos = sockRes.position ?? null;
          rejectedReason = sockRes.accepted === false ? sockRes.reason : undefined;
        } else {
          const restRes = await api.sendTelemetryPing(payload);
          acceptedPos = restRes.position;
          rejectedReason = restRes.accepted === false ? restRes.reason : undefined;
        }
      } else {
        const restRes = await api.sendTelemetryPing(payload);
        acceptedPos = restRes.position;
        rejectedReason = restRes.accepted === false ? restRes.reason : undefined;
      }

      if (acceptedPos) {
        onPositionUpdate(acceptedPos);
      }
      if (rejectedReason && rejectedReason.startsWith('FAILOVER_')) {
        setStatusNotice(`Failover triggered (${rejectedReason}) — ticket collector promoted.`);
      }

      setLastPingInfo({
        lat: payload.lat,
        lng: payload.lng,
        speedMps: payload.speedMps,
        accuracyM: accuracyMeters,
        cadenceMs: currentCadence,
        sentAt: new Date().toLocaleTimeString(),
      });
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Telemetry ping failed — buffering locally.',
      );
    }
  }, [
    activeBus,
    activeRoute,
    direction,
    signalQuality,
    driveSpeedKmh,
    inputMode,
    reportedBatteryPct,
    bleConnected,
    bleRssi,
    crowdLevel,
    offlineBuffer,
    socketClient,
    onPositionUpdate,
    computeAdaptiveCadenceMs,
  ]);

  const latestDispatchRef = useRef(dispatchTelemetryPing);
  latestDispatchRef.current = dispatchTelemetryPing;

  // Adaptive Live Broadcast Loop (stable interval — never restarts on state updates)
  const adaptiveCadenceMs = computeAdaptiveCadenceMs(
    inputMode === 'addis-drive-sim' ? driveSpeedKmh / 3.6 : 4.5,
  );
  useEffect(() => {
    if (!isBroadcasting) return;
    void latestDispatchRef.current();
    const timer = setInterval(() => {
      void latestDispatchRef.current();
    }, adaptiveCadenceMs);
    return () => clearInterval(timer);
  }, [isBroadcasting, adaptiveCadenceMs]);

  // Keep standby and paired BLE leases alive while waiting on GPS or a telemetry handoff.
  useEffect(() => {
    const waitingForFirstGpsFix = isBroadcasting && inputMode === 'phone-gps' && !liveGpsSample;
    const needsIdleBleLease = !isBroadcasting && bleConnected;
    if (!activeBus || (!standbyArmed && !needsIdleBleLease && !waitingForFirstGpsFix)) return;
    if (isBroadcasting && !waitingForFirstGpsFix) return;

    const sendHb = () => {
      const payload = {
        busId: activeBus.id,
        armed: standbyArmed,
        ...(reportedBatteryPct !== null ? { batteryPct: reportedBatteryPct } : {}),
        signalQuality,
        bleConnected,
      };
      if (socketClient.isConnected()) {
        socketClient.emitCrewHeartbeat(payload);
      } else {
        api.sendCrewHeartbeat(payload).catch(() => {
          /* non-fatal if backend offline */
        });
      }
    };
    sendHb();
    const timer = setInterval(sendHb, 8_000);
    return () => clearInterval(timer);
  }, [
    standbyArmed,
    isBroadcasting,
    inputMode,
    liveGpsSample,
    activeBus,
    reportedBatteryPct,
    signalQuality,
    bleConnected,
    socketClient,
  ]);

  const handleHandoverToTicketCollector = async () => {
    if (!activeBus) return;
    setErrorMsg(null);
    try {
      const res = await api.handoverCrew({
        busId: activeBus.id,
        lat: lastPingInfo?.lat ?? liveBusPos?.lat,
        lng: lastPingInfo?.lng ?? liveBusPos?.lng,
        bleConnected,
        reason: 'Driver manual handover',
      });
      setIsBroadcasting(false);
      setStatusNotice(`Handed over lease (${res.activeSource ?? 'TICKETER_FAILOVER'})`);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Handover request failed.');
    }
  };

  const handleTakeoverTracking = async () => {
    if (!activeBus || !activeRoute) return;
    setErrorMsg(null);
    try {
      const fallbackLat = liveBusPos?.lat ?? activeRoute.stops[0]?.lat ?? ADDIS_MESKEL_SQ.lat;
      const fallbackLng = liveBusPos?.lng ?? activeRoute.stops[0]?.lng ?? ADDIS_MESKEL_SQ.lng;
      const res = await api.takeoverCrew({
        busId: activeBus.id,
        lat: liveGpsRef.current?.lat ?? fallbackLat,
        lng: liveGpsRef.current?.lng ?? fallbackLng,
        bleConnected,
        reason: 'Ticket Collector one-tap takeover',
      });
      setIsBroadcasting(true);
      setStandbyArmed(false);
      setHysteresisRemainingSec(30);
      setStatusNotice(`Takeover active (${res.activeSource ?? 'TICKETER_FAILOVER'}) · 30s lock armed`);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Takeover rejected.');
    }
  };

  const handleSimulateBatteryDrop = () => {
    setSimulateBattery(true);
    setTestBatteryPct(8);
    setStatusNotice('Test battery set to 8% — server failover behavior is being simulated.');
  };

  const handleSimulateSignalDrop = () => {
    setSignalQuality('offline');
    setStatusNotice('Signal set to OFFLINE — driver pings halted & buffering locally.');
  };

  const handleRestoreSignalAndBattery = () => {
    setSimulateBattery(false);
    setSignalQuality('good');
    setStatusNotice('Simulation cleared; reporting device battery when available.');
  };

  const isTicketer = user.role === 'ticketer';
  const currentSource = liveBusPos?.source;

  if (!isTicketer) return null;

  return (
    <div className="h-full w-full overflow-y-auto thin-scroll bg-[#F4F5F7]">
      <div className="mx-auto max-w-6xl p-4 sm:p-6 space-y-4">
        <h1 className="font-display text-lg font-extrabold text-[#0F172A]">
          Ticket Collector Dashboard
        </h1>

        {/* Promoted Failover Banner */}
        {promoteEvent && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-400 bg-amber-50 px-4 py-3 shadow-sm">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500 text-white shrink-0">
                <ShieldAlert className="h-5 w-5" />
              </span>
              <div>
                <div className="text-xs font-extrabold uppercase tracking-wider text-amber-900">
                  Auto-Failover Triggered · Ticket Collector Promoted
                </div>
                <div className="text-xs text-amber-800">
                  {promoteEvent.reason} — sending telemetry every {(promoteEvent.targetCadenceMs / 1000).toFixed(1)}s.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onClearPromoteEvent}
              className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-bold text-white"
            >
              Acknowledge
            </button>
          </div>
        )}

        {/* Top Vehicle & Lease Summary Card */}
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 sm:p-5 shadow-xs">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-[#0F172A] px-2.5 py-0.5 font-mono-tabular text-[11px] font-bold text-[#38BDF8]">
                  Ticket Collector
                </span>
                {currentSource ? (
                  <TelemetryBadge source={currentSource} />
                ) : (
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                    Awaiting location
                  </span>
                )}
                {liveBusPos && <HealthBadge health={liveBusPos.connectionHealth} />}
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <select
                  value={activeBus?.id ?? ''}
                  onChange={(e) => setSelectedBusId(e.target.value)}
                  disabled={assignedBuses.length === 0}
                  className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 font-mono-tabular text-sm font-bold text-[#111318] focus:border-[#111318] focus:bg-white focus:outline-none"
                >
                  {assignedBuses.length === 0 && <option value="">No assigned vehicle</option>}
                  {assignedBuses.map((b) => {
                    const r = routes.find((rt) => rt.id === b.routeId);
                    return (
                      <option key={b.id} value={b.id}>
                        {b.plateNumber} · Line {r?.routeNumber ?? '—'} ({b.direction})
                      </option>
                    );
                  })}
                </select>

                <button
                  type="button"
                  onClick={() => setDirection((d) => (d === 'outbound' ? 'inbound' : 'outbound'))}
                  disabled={!activeBus}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-xs font-bold text-[#111318] hover:bg-[#F6F7F9]"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  {direction === 'outbound' ? 'Outbound' : 'Inbound'}
                </button>
              </div>
            </div>

            {/* Big Uber/Yango Go Online CTA */}
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setIsBroadcasting((v) => !v);
                  setStatusNotice(null);
                }}
                disabled={!activeBus || !activeRoute}
                className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white transition-all shadow-xs ${
                  isBroadcasting
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'vt-gradient vt-gradient-hover'
                }`}
              >
                {isBroadcasting ? (
                  <>
                    <Square className="h-4 w-4 fill-current" />
                    Stop Stream
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 fill-current" />
                    Go Online
                  </>
                )}
              </button>

              {isTicketer ? (
                <button
                  type="button"
                  onClick={() => void handleTakeoverTracking()}
                  disabled={!activeBus || !activeRoute}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#0F172A] hover:bg-slate-800 px-4 py-2.5 text-xs font-bold text-[#38BDF8] transition-colors"
                >
                  <Ticket className="h-4 w-4" />
                  Take Over
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleHandoverToTicketCollector()}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-[#F8FAFC] hover:border-[#2563EB] px-3.5 py-2.5 text-xs font-semibold text-[#0F172A] transition-colors"
                >
                  Hand Over
                </button>
              )}
            </div>
          </div>

          {statusNotice && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-900">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>{statusNotice}</span>
            </div>
          )}

          {errorMsg && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700">
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {!activeBus && (
          <div
            role="status"
            className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900"
          >
            No vehicle is assigned to this Ticket Collector account. Ask a fleet administrator for
            an assignment before reporting crowd levels or sending telemetry.
          </div>
        )}

        {/* Main Two-Column Ticket Collector Dashboard */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left Column: Telemetry Stream, Bluetooth, Standby & Failover Simulator */}
          <div className="lg:col-span-5 space-y-4">
            {/* Telemetry Source & Mode */}
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3.5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-[#111318]">
                  GPS Stream Source
                </h3>
                <span className="font-mono-tabular text-[11px] font-bold text-[#5C6472]">
                  {lastPingInfo ? `${(lastPingInfo.cadenceMs / 1000).toFixed(0)}s cadence` : 'Standby'}
                  {wakeLockActive ? ' · WakeLock' : ''}
                </span>
              </div>

              <div className={`grid ${isTicketer ? 'grid-cols-1' : 'grid-cols-2'} gap-2`}>
                {!isTicketer && (
                  <button
                    type="button"
                    onClick={() => setInputMode('addis-drive-sim')}
                    disabled={!activeBus}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      inputMode === 'addis-drive-sim'
                        ? 'border-[#0F172A] bg-[#0F172A] text-white'
                        : 'border-slate-200 bg-[#F8FAFC] text-[#0F172A]'
                    }`}
                  >
                    <Activity
                      className={`h-4 w-4 mb-1 ${
                        inputMode === 'addis-drive-sim' ? 'text-[#22D3EE]' : 'text-[#64748B]'
                      }`}
                    />
                    <div className="text-xs font-bold">Road Sim</div>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInputMode('phone-gps')}
                  disabled={!activeBus}
                  className={`rounded-xl border p-3 text-left transition-all ${
                    inputMode === 'phone-gps'
                      ? 'border-[#0F172A] bg-[#0F172A] text-white'
                      : 'border-slate-200 bg-[#F8FAFC] text-[#0F172A]'
                  }`}
                >
                  <Navigation
                    className={`h-4 w-4 mb-1 ${
                      inputMode === 'phone-gps' ? 'text-[#22D3EE]' : 'text-[#64748B]'
                    }`}
                  />
                  <div className="text-xs font-bold">Phone GPS</div>
                </button>
              </div>

              {isTicketer && (
                <details className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-3">
                  <summary className="cursor-pointer text-xs font-bold text-[#0F172A]">
                    Advanced · GPS simulation
                  </summary>
                  <button
                    type="button"
                    onClick={() =>
                      setInputMode((mode) =>
                        mode === 'addis-drive-sim' ? 'phone-gps' : 'addis-drive-sim',
                      )
                    }
                    disabled={!activeBus}
                    className="mt-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-[#0F172A]"
                  >
                    {inputMode === 'addis-drive-sim'
                      ? 'Use phone GPS'
                      : 'Use simulated route'}
                  </button>
                  {inputMode === 'addis-drive-sim' && (
                    <label className="mt-3 block space-y-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                      Simulated cruise speed · {driveSpeedKmh} km/h
                      <input
                        type="range"
                        min={0}
                        max={48}
                        step={2}
                        value={driveSpeedKmh}
                        onChange={(e) => setDriveSpeedKmh(Number(e.target.value))}
                        className="w-full accent-[#2563EB]"
                      />
                    </label>
                  )}
                  <p className="mt-2 text-[11px] text-[#64748B]">
                    Simulated positions are test data and are marked as simulated in fleet tracking.
                  </p>
                </details>
              )}

              {!isTicketer && inputMode === 'addis-drive-sim' && (
                <div className="rounded-xl bg-[#F6F7F9] p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#5C6472]">Simulated Cruise Speed</span>
                    <span className="font-mono-tabular font-bold text-[#111318]">
                      {driveSpeedKmh} km/h
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={48}
                    step={2}
                    value={driveSpeedKmh}
                    onChange={(e) => setDriveSpeedKmh(Number(e.target.value))}
                    className="w-full accent-[#111318]"
                  />
                </div>
              )}

              {inputMode === 'phone-gps' && (
                <div className="rounded-xl bg-[#F6F7F9] p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#5C6472]">Phone GPS Status</span>
                    <span
                      className={`font-mono-tabular font-bold ${
                        liveGpsSample
                          ? 'text-emerald-700'
                          : isBroadcasting
                            ? 'text-amber-700'
                            : 'text-[#5C6472]'
                      }`}
                    >
                      {liveGpsSample
                        ? `Locked (±${liveGpsSample.accuracyM}m)`
                        : isBroadcasting
                          ? 'Acquiring fix…'
                          : 'Tap Go Online to lock GPS'}
                    </span>
                  </div>
                  {liveGpsSample && (
                    <div className="font-mono-tabular text-[11px] text-[#111318]">
                      {liveGpsSample.lat.toFixed(5)}, {liveGpsSample.lng.toFixed(5)} · {liveGpsSample.updatedAt}
                    </div>
                  )}
                </div>
              )}

              {/* Live Readout Strip */}
              <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-2.5 text-center">
                <div>
                  <div className="font-mono-tabular text-xs font-bold text-[#111318]">
                    {lastPingInfo ? `${Math.round(lastPingInfo.speedMps * 3.6)} km/h` : '—'}
                  </div>
                  <div className="text-[10px] text-[#5C6472]">Speed</div>
                </div>
                <div>
                  <div className="font-mono-tabular text-xs font-bold text-[#111318]">
                    {lastPingInfo ? `±${lastPingInfo.accuracyM}m` : '—'}
                  </div>
                  <div className="text-[10px] text-[#5C6472]">Accuracy</div>
                </div>
                <div>
                  <div className="font-mono-tabular text-xs font-bold text-[#111318]">
                    {offlineBuffer.length}
                  </div>
                  <div className="text-[10px] text-[#5C6472]">Buffered</div>
                </div>
              </div>
            </div>

            {/* Vehicle Bluetooth Link Card */}
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Bluetooth
                    className={`h-4.5 w-4.5 ${bleConnected ? 'text-sky-600' : 'text-[#5C6472]'}`}
                  />
                  <h3 className="font-display text-sm font-bold text-[#111318]">
                    Vehicle Bluetooth Link
                  </h3>
                </div>
                <span
                  className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                    bleConnected
                      ? 'bg-sky-50 text-sky-800 border border-sky-200'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {bleConnected ? `PAIRED (${bleRssi} dBm)` : 'NOT LINKED'}
                </span>
              </div>

              <p className="text-xs text-[#5C6472]">
                Pair your phone with the bus Bluetooth beacon to prove onboard presence and elevate
                priority to <span className="font-mono-tabular font-semibold">BLE_VEHICLE_LINK</span>.
              </p>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBleOpen(true)}
                  disabled={!activeBus}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 px-3.5 py-2.5 text-xs font-bold text-white transition-colors"
                >
                  <Bluetooth className="h-3.5 w-3.5" />
                  {bleConnected ? `Linked (${bleBeaconId})` : 'Link Bus Bluetooth'}
                </button>
                {bleConnected && (
                  <button
                    type="button"
                    onClick={() => {
                      setBleConnected(false);
                      setStatusNotice(
                        'BLE disconnected — source degrades cleanly without dropping GPS stream.',
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2.5 text-xs font-bold text-[#111318] hover:bg-rose-50 hover:text-rose-700"
                  >
                    <BluetoothOff className="h-3.5 w-3.5" />
                    Drop BLE
                  </button>
                )}
              </div>
            </div>

            {/* Ticket Collector standby and device status */}
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3.5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-[#111318]">
                  Failover Readiness &amp; Device Health
                </h3>
                {hysteresisRemainingSec > 0 && (
                  <span className="font-mono-tabular rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                    Lock {hysteresisRemainingSec}s
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3.5 py-2.5">
                <div className="flex items-center gap-2.5">
                  <Radio
                    className={`h-4 w-4 ${standbyArmed ? 'text-amber-600' : 'text-[#5C6472]'}`}
                  />
                  <div>
                    <div className="text-xs font-bold text-[#111318]">
                      Standby Failover Heartbeat (10s)
                    </div>
                    <div className="text-[11px] text-[#5C6472]">
                      {standbyArmed
                        ? 'Standing by for Driver · Auto-failover armed'
                        : 'Arm to auto-promote if Driver drops'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setStandbyArmed((v) => !v)}
                  disabled={!activeBus}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                    standbyArmed
                      ? 'bg-amber-500 text-white'
                      : 'bg-white border border-[#E5E7EB] text-[#111318]'
                  }`}
                >
                  {standbyArmed ? 'Armed' : 'Arm'}
                </button>
              </div>

              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#5C6472]">
                  <BatteryCharging className="h-3.5 w-3.5" />
                  Device Battery
                </span>
                <span
                  className={`font-mono-tabular font-bold ${
                    reportedBatteryPct !== null && reportedBatteryPct <= 10
                      ? 'text-rose-600'
                      : 'text-[#111318]'
                  }`}
                >
                  {reportedBatteryPct === null
                    ? 'Unavailable'
                    : `${reportedBatteryPct}%${simulateBattery ? ' · test' : ''}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-[#111318]">
                    Passenger boarding · crowd report
                  </div>
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    Report observed bus load. Ticket issuance and payment are not connected.
                  </p>
                </div>
                <div className="inline-flex rounded-lg border border-[#E5E7EB] bg-[#F6F7F9] p-0.5">
                  {(['low', 'medium', 'full'] as CrowdLevel[]).map((cl) => (
                    <button
                      key={cl}
                      type="button"
                      onClick={() => setCrowdLevel(cl)}
                      disabled={!activeBus}
                      aria-pressed={crowdLevel === cl}
                      className={`rounded-md px-2.5 py-1 text-[10px] font-bold uppercase ${
                        crowdLevel === cl
                          ? cl === 'full'
                            ? 'bg-rose-600 text-white'
                            : 'bg-[#111318] text-white'
                          : 'text-[#5C6472]'
                      }`}
                    >
                      {cl}
                    </button>
                  ))}
                </div>
              </div>

              <details className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-3">
                <summary className="cursor-pointer text-xs font-bold text-[#0F172A]">
                  Advanced · Simulation &amp; offline testing
                </summary>
                <div className="mt-3 space-y-3">
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#111318]">
                    <input
                      type="checkbox"
                      checked={simulateBattery}
                      onChange={(e) => setSimulateBattery(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    Simulate battery status
                  </label>
                  {simulateBattery && (
                    <label className="block space-y-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                      Test battery · {testBatteryPct}%
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={testBatteryPct}
                        onChange={(e) => setTestBatteryPct(Number(e.target.value))}
                        className="w-full accent-[#2563EB]"
                      />
                    </label>
                  )}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5C6472]">
                          <Signal className="h-3.5 w-3.5" />
                          Simulated Signal
                        </span>
                        <div className="inline-flex rounded-lg border border-[#E5E7EB] bg-[#F6F7F9] p-0.5">
                          {(['good', 'fair', 'poor', 'offline'] as SignalQuality[]).map((sq) => (
                            <button
                              key={sq}
                              type="button"
                              onClick={() => setSignalQuality(sq)}
                              className={`rounded-md px-2 py-1 text-[10px] font-bold uppercase ${
                                signalQuality === sq
                                  ? sq === 'offline'
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-[#111318] text-white'
                                  : 'text-[#5C6472]'
                              }`}
                            >
                              {sq}
                            </button>
                          ))}
                        </div>
                      </div>

                  <div className="grid grid-cols-3 gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={handleSimulateBatteryDrop}
                      className="inline-flex items-center justify-center gap-1 rounded-xl border border-amber-200 bg-amber-50 hover:bg-amber-100 px-2 py-2 text-[11px] font-bold text-amber-900"
                    >
                      <BatteryWarning className="h-3.5 w-3.5" />
                      Batt &le;10%
                    </button>
                    <button
                      type="button"
                      onClick={handleSimulateSignalDrop}
                      className="inline-flex items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-2 py-2 text-[11px] font-bold text-rose-800"
                    >
                      <WifiOff className="h-3.5 w-3.5" />
                      Drop Signal
                    </button>
                    <button
                      type="button"
                      onClick={handleRestoreSignalAndBattery}
                      className="inline-flex items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 px-2 py-2 text-[11px] font-bold text-emerald-800"
                    >
                      <Power className="h-3.5 w-3.5" />
                      Restore
                    </button>
                  </div>
                </div>
              </details>
            </div>
          </div>

          {/* Right Column: Live Vehicle Map & Active Source Telemetry */}
          <div className="lg:col-span-7 flex flex-col gap-4">
            <div className="h-[420px] lg:h-[540px] rounded-2xl border border-[#E5E7EB] overflow-hidden shadow-xs relative">
              <AddisMap
                routes={routes}
                terminals={terminals}
                positions={liveBusPos ? [liveBusPos] : []}
                selectedRoute={activeRoute}
                selectedDirection={direction}
                selectedStop={null}
                selectedBusId={activeBus?.id ?? null}
                selectedItinerary={null}
                userLocation={lastPingInfo ? { lat: lastPingInfo.lat, lng: lastPingInfo.lng } : null}
              />

              {/* Live Telemetry Source Overlay inside Map */}
              <div className="pointer-events-none absolute top-3 left-3 z-[450]">
                <div className="rounded-xl border border-[#E5E7EB] bg-white/95 backdrop-blur-xs px-3 py-2 shadow-md space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
                    Active Lease Source
                  </div>
                  {currentSource ? (
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: TELEMETRY_SOURCE_META[currentSource].dotColor }}
                      />
                      <span className="text-xs font-extrabold text-[#111318]">
                        {TELEMETRY_SOURCE_META[currentSource].label}
                      </span>
                    </div>
                  ) : (
                    <span className="text-xs font-semibold text-[#5C6472]">Awaiting telemetry</span>
                  )}
                  {liveBusPos?.nextStop && (
                    <div className="text-[11px] text-[#5C6472]">
                      Next: <strong className="text-[#111318]">{liveBusPos.nextStop.name}</strong> (
                      {Math.round(liveBusPos.nextStop.distanceMeters)}m)
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {bleOpen && activeBus && (
        <BlePairingModal
          bus={activeBus}
          onPaired={(beaconId, rssi, meta) => {
            setBleConnected(true);
            setBleBeaconId(beaconId);
            setBleRssi(rssi);
            const label = meta?.deviceName ? `${meta.deviceName} (${beaconId})` : beaconId;
            setStatusNotice(`Bluetooth ${label} linked (${rssi} dBm)`);
          }}
          onClose={() => setBleOpen(false)}
        />
      )}
    </div>
  );
}
