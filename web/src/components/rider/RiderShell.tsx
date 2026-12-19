import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  Flag,
  Gauge,
  Route as RouteIcon,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { formatDistance, formatEta, routeCodesMatch } from '../../lib/geo';
import type {
  AddisRawStop,
  AddisTerminal,
  Bus,
  BusDirection,
  BusPosition,
  BusRoute,
  NearestBusResponse,
  Stop,
  StopApproachEvent,
  TripItinerary,
} from '../../types/transit';
import { TelemetryBadge } from '../common/BrandMark';
import { AddisMap } from '../map/AddisMap';
import { RoutesExplorerPanel } from './RoutesExplorerPanel';
import { TripPlannerPanel } from './TripPlannerPanel';

const AssistantDrawer = lazy(() =>
  import('./AssistantDrawer').then((m) => ({ default: m.AssistantDrawer })),
);
const ReportIssueModal = lazy(() =>
  import('./ReportIssueModal').then((m) => ({ default: m.ReportIssueModal })),
);

type SheetSnap = 'peek' | 'half' | 'full';
type RiderTab = 'plan' | 'routes';

interface RiderShellProps {
  routes: BusRoute[];
  terminals: AddisTerminal[];
  allStops: AddisRawStop[];
  buses: Bus[];
  positions: BusPosition[];
  selectedRoute: BusRoute | null;
  selectedDirection: BusDirection;
  selectedStop: Stop | null;
  nearestData: NearestBusResponse | null;
  nearestLoading: boolean;
  nearestError: string | null;
  stopApproachEvent: StopApproachEvent | null;
  userLocation: { lat: number; lng: number } | null;
  isAuthenticated: boolean;
  onSelectRoute: (route: BusRoute | null) => void;
  onChangeDirection: (dir: BusDirection) => void;
  onSelectStop: (stop: Stop) => void;
  onFindNearestForMe: (route: BusRoute, dir: BusDirection) => void;
  onRequestLocate: () => void;
  onRequireAuth: () => void;
  onDismissStopBanner: () => void;
}

export function RiderShell({
  routes,
  terminals,
  allStops,
  buses,
  positions,
  selectedRoute,
  selectedDirection,
  selectedStop,
  nearestData,
  nearestLoading,
  nearestError,
  stopApproachEvent,
  userLocation,
  isAuthenticated,
  onSelectRoute,
  onChangeDirection,
  onSelectStop,
  onFindNearestForMe,
  onRequestLocate,
  onRequireAuth,
  onDismissStopBanner,
}: RiderShellProps) {
  const [activeTab, setActiveTab] = useState<RiderTab>('plan');
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>('half');
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [selectedItinerary, setSelectedItinerary] = useState<TripItinerary | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  const touchStartY = useRef<number | null>(null);

  // A selected bus only counts while it belongs to the selected route, so switching
  // routes never leaves a bus from the previous route in the banner or detail card.
  const selectedBus = useMemo(() => {
    const bus = positions.find((p) => p.busId === selectedBusId) ?? null;
    if (bus && selectedRoute && !routeCodesMatch(selectedRoute.code, bus.routeCode)) {
      return null;
    }
    return bus;
  }, [positions, selectedBusId, selectedRoute]);

  const activeBanner = useMemo(() => {
    if (stopApproachEvent) {
      return {
        plateNumber: stopApproachEvent.plateNumber,
        stopName: stopApproachEvent.stopName,
        status: stopApproachEvent.status,
        distanceMeters: stopApproachEvent.distanceMeters,
        etaSeconds: stopApproachEvent.etaSeconds,
        text: stopApproachEvent.bannerText,
      };
    }

    const candidate =
      selectedBus ??
      positions.find(
        (p) =>
          (p.geofenceStatus === 'APPROACHING' || p.geofenceStatus === 'AT_STOP') &&
          p.nextStop &&
          (!selectedRoute || routeCodesMatch(selectedRoute.code, p.routeCode)),
      );

    if (
      candidate?.nextStop &&
      (candidate.geofenceStatus === 'APPROACHING' || candidate.geofenceStatus === 'AT_STOP')
    ) {
      return {
        plateNumber: candidate.plateNumber,
        stopName: candidate.nextStop.name,
        status: candidate.geofenceStatus,
        distanceMeters: candidate.nextStop.distanceMeters,
        etaSeconds: candidate.nextStop.etaSeconds,
        text:
          candidate.geofenceStatus === 'AT_STOP'
            ? `At ${candidate.nextStop.name}`
            : `Next · ${candidate.nextStop.name}`,
      };
    }
    return null;
  }, [stopApproachEvent, selectedBus, positions, selectedRoute]);

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartY.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartY.current === null) return;
    const endY = e.changedTouches[0]?.clientY ?? touchStartY.current;
    const dy = endY - touchStartY.current;
    touchStartY.current = null;

    if (dy < -40) {
      setSheetSnap((s) => (s === 'peek' ? 'half' : 'full'));
    } else if (dy > 40) {
      setSheetSnap((s) => (s === 'full' ? 'half' : 'peek'));
    }
  };

  const cycleMobileSnap = () => {
    setSheetSnap((s) => (s === 'peek' ? 'half' : s === 'half' ? 'full' : 'peek'));
  };

  const handleSelectRouteFromAnywhere = (route: BusRoute | null) => {
    setSelectedItinerary(null);
    onSelectRoute(route);
    if (route) {
      setActiveTab('routes');
      setSheetSnap('half');
    }
  };

  const handleQuickSelectRouteCode = (routeCode: string) => {
    const found = routes.find((r) => routeCodesMatch(r.code, routeCode));
    if (found) {
      handleSelectRouteFromAnywhere(found);
    }
  };

  const handleSelectTerminal = (terminal: AddisTerminal) => {
    setActiveTab('routes');
    const firstCode = terminal.routesServing[0];
    const found = firstCode ? routes.find((r) => routeCodesMatch(r.code, firstCode)) : null;
    if (found) {
      handleSelectRouteFromAnywhere(found);
    }
  };

  const sheetHeightClass =
    sheetSnap === 'peek'
      ? 'h-[136px]'
      : sheetSnap === 'half'
        ? 'h-[50vh]'
        : 'h-[86vh]';

  const railContent = (
    <div className="flex flex-col h-full">
      {/* Compact Icon-First Navigation + Utility Bar */}
      <div className="flex items-center gap-2 px-3.5 pt-2.5 pb-2 border-b border-slate-100 shrink-0">
        <div className="flex-1 grid grid-cols-2 rounded-xl bg-[#F8FAFC] p-0.5 border border-slate-200/70">
          <button
            type="button"
            onClick={() => {
              setActiveTab('plan');
              if (sheetSnap === 'peek') setSheetSnap('half');
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-bold transition-all ${
              activeTab === 'plan'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <Compass className="h-3.5 w-3.5 text-[#06B6D4]" />
            Trips
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('routes');
              if (sheetSnap === 'peek') setSheetSnap('half');
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-bold transition-all ${
              activeTab === 'routes'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <RouteIcon className="h-3.5 w-3.5 text-[#2563EB]" />
            Lines
          </button>
        </div>

        <button
          type="button"
          onClick={() => setAssistantOpen(true)}
          title="Transit AI Assistant"
          aria-label="Open Transit Assistant"
          className="flex h-8 w-8 items-center justify-center rounded-xl vt-gradient text-white shadow-xs hover:opacity-95 shrink-0 transition-opacity"
        >
          <Sparkles className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => setReportOpen(true)}
          title="Report issue"
          aria-label="Report issue"
          className="flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200/80 bg-white text-[#64748B] hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 shrink-0 transition-colors"
        >
          <Flag className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto thin-scroll p-3.5">
        {activeTab === 'plan' ? (
          <TripPlannerPanel
            routes={routes}
            terminals={terminals}
            allStops={allStops}
            livePositions={positions}
            userLocation={userLocation}
            selectedItinerary={selectedItinerary}
            onSelectItinerary={(it) => {
              setSelectedItinerary(it);
              if (it) setSheetSnap('half');
            }}
            onQuickSelectRoute={handleQuickSelectRouteCode}
          />
        ) : (
          <RoutesExplorerPanel
            routes={routes}
            positions={positions}
            selectedRoute={selectedRoute}
            selectedDirection={selectedDirection}
            selectedStop={selectedStop}
            nearestData={nearestData}
            nearestLoading={nearestLoading}
            nearestError={nearestError}
            onSelectRoute={handleSelectRouteFromAnywhere}
            onChangeDirection={onChangeDirection}
            onSelectStop={(stop) => {
              onSelectStop(stop);
              setSheetSnap('half');
            }}
            onFindNearestForMe={onFindNearestForMe}
            onSelectBusOnMap={(id) => {
              setSelectedBusId(id);
              setSheetSnap('peek');
            }}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="relative h-full w-full overflow-hidden">
      <AddisMap
        routes={routes}
        terminals={terminals}
        positions={positions}
        selectedRoute={selectedRoute}
        selectedDirection={selectedDirection}
        selectedStop={selectedStop}
        selectedBusId={selectedBusId}
        selectedItinerary={selectedItinerary}
        userLocation={userLocation}
        hasLeftRailOffset={true}
        onSelectBus={(bus) => setSelectedBusId(bus.busId)}
        onSelectStop={onSelectStop}
        onSelectTerminal={handleSelectTerminal}
        onRequestLocate={onRequestLocate}
      />

      {/* Live Next-Stop Approach Banner */}
      {activeBanner && (
        <div className="pointer-events-auto absolute top-3 left-3 right-3 md:left-[404px] md:right-16 z-[500] flex justify-center">
          <div className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-[#0F172A]/95 backdrop-blur-md text-white px-3.5 py-2 shadow-xl max-w-md w-full">
            <span
              className={`flex h-7 w-7 items-center justify-center rounded-xl shrink-0 ${
                activeBanner.status === 'AT_STOP'
                  ? 'bg-emerald-500 text-white'
                  : 'vt-gradient text-white'
              }`}
            >
              <BellRing className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-[#38BDF8] font-mono-tabular">
                <span>{activeBanner.plateNumber}</span>
                <span>·</span>
                <span>{formatDistance(activeBanner.distanceMeters)}</span>
                <span>·</span>
                <span>{formatEta(activeBanner.etaSeconds)}</span>
              </div>
              <div className="text-xs font-semibold text-white truncate">{activeBanner.text}</div>
            </div>
            <button
              type="button"
              onClick={onDismissStopBanner}
              className="p-1 text-white/60 hover:text-white"
              aria-label="Dismiss alert"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Selected Bus Minimal Telemetry Pill */}
      {selectedBus && (
        <div className="pointer-events-auto absolute right-3 left-3 md:left-auto md:w-[300px] bottom-[152px] md:bottom-6 md:right-16 z-[490]">
          <div className="rounded-2xl border border-slate-200/90 bg-white/95 backdrop-blur-md p-3 shadow-xl space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono-tabular text-sm font-extrabold text-[#0F172A]">
                  {selectedBus.plateNumber}
                </span>
                <TelemetryBadge source={selectedBus.source} compact />
              </div>
              <button
                type="button"
                onClick={() => setSelectedBusId(null)}
                className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-[#64748B] hover:text-[#0F172A]"
                aria-label="Close bus card"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[#F8FAFC] p-2 text-center">
              <div className="flex flex-col items-center">
                <Gauge className="h-3 w-3 text-[#06B6D4] mb-0.5" />
                <div className="font-mono-tabular text-xs font-bold text-[#0F172A]">
                  {Math.round((selectedBus.smoothedSpeedMps || selectedBus.speedMps) * 3.6)} km/h
                </div>
              </div>
              <div className="flex flex-col items-center min-w-0">
                <Clock className="h-3 w-3 text-[#2563EB] mb-0.5" />
                <div className="font-mono-tabular text-xs font-bold text-[#0F172A]">
                  {selectedBus.nextStop ? formatEta(selectedBus.nextStop.etaSeconds) : 'Live'}
                </div>
              </div>
              <div className="flex flex-col items-center">
                <ShieldCheck className="h-3 w-3 text-emerald-500 mb-0.5" />
                <div className="font-mono-tabular text-xs font-bold text-emerald-600">
                  {selectedBus.deviationStatus === 'ON_ROUTE'
                    ? 'Locked'
                    : `${Math.round(selectedBus.offRouteMeters)}m`}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleQuickSelectRouteCode(selectedBus.routeCode)}
                className="flex-1 rounded-xl vt-gradient vt-gradient-hover px-3 py-2 text-xs font-bold text-white"
              >
                Line {selectedBus.routeCode}
              </button>
              <button
                type="button"
                onClick={() => setReportOpen(true)}
                title="Report bus issue"
                className="flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-[#64748B] hover:text-rose-600 hover:bg-rose-50"
              >
                <Flag className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Desktop Left Floating Command Rail */}
      <aside className="hidden md:flex flex-col absolute left-4 top-4 bottom-4 w-[376px] z-[510] rounded-2xl border border-slate-200/80 bg-white/95 backdrop-blur-md shadow-[0_12px_40px_rgba(15,23,42,0.1)] overflow-hidden">
        {railContent}
      </aside>

      {/* Mobile Draggable Bottom Sheet */}
      <section
        className={`md:hidden absolute left-0 right-0 bottom-0 z-[510] flex flex-col rounded-t-3xl border-t border-slate-200/90 bg-white/98 backdrop-blur-md shadow-[0_-10px_32px_rgba(15,23,42,0.12)] transition-[height] duration-300 ease-out ${sheetHeightClass}`}
      >
        <div
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onClick={cycleMobileSnap}
          className="flex items-center justify-between px-4 pt-2 pb-1 cursor-pointer select-none shrink-0"
        >
          <span className="w-6" />
          <div className="h-1 w-10 rounded-full bg-slate-300" />
          <span className="text-[#94A3B8]">
            {sheetSnap === 'full' ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronUp className="h-4 w-4" />
            )}
          </span>
        </div>

        <div className="flex-1 min-h-0">{railContent}</div>
      </section>

      {assistantOpen && (
        <Suspense fallback={null}>
          <AssistantDrawer
            routes={routes}
            selectedRoute={selectedRoute}
            selectedDirection={selectedDirection}
            selectedStop={selectedStop}
            userLocation={userLocation}
            isAuthenticated={isAuthenticated}
            onRequireAuth={onRequireAuth}
            onClose={() => setAssistantOpen(false)}
          />
        </Suspense>
      )}

      {reportOpen && (
        <Suspense fallback={null}>
          <ReportIssueModal
            buses={buses}
            initialBusId={selectedBus?.busId}
            isAuthenticated={isAuthenticated}
            onRequireAuth={onRequireAuth}
            onClose={() => setReportOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
