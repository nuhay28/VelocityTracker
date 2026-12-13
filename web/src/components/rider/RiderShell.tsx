import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Bot,
  ChevronDown,
  ChevronUp,
  Compass,
  Route as RouteIcon,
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
import { AssistantDrawer } from './AssistantDrawer';
import { ReportIssueModal } from './ReportIssueModal';
import { RoutesExplorerPanel } from './RoutesExplorerPanel';
import { TripPlannerPanel } from './TripPlannerPanel';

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

  const selectedBus = useMemo(
    () => positions.find((p) => p.busId === selectedBusId) ?? null,
    [positions, selectedBusId],
  );

  // Compute an active next-stop alert from Socket event OR selected/tracked bus geofence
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
      const text =
        candidate.geofenceStatus === 'AT_STOP'
          ? `Stopping now at ${candidate.nextStop.name}`
          : `Next stop: ${candidate.nextStop.name} · Stopping soon`;
      return {
        plateNumber: candidate.plateNumber,
        stopName: candidate.nextStop.name,
        status: candidate.geofenceStatus,
        distanceMeters: candidate.nextStop.distanceMeters,
        etaSeconds: candidate.nextStop.etaSeconds,
        text,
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
      ? 'h-[156px]'
      : sheetSnap === 'half'
        ? 'h-[52vh]'
        : 'h-[86vh]';

  const railContent = (
    <div className="flex flex-col h-full">
      {/* Segmented Switcher + Action Icons */}
      <div className="flex items-center gap-2 px-4 pt-3 pb-2.5 border-b border-[#E5E7EB] shrink-0">
        <div className="flex-1 grid grid-cols-2 rounded-xl bg-[#F6F7F9] p-1 border border-[#E5E7EB]">
          <button
            type="button"
            onClick={() => {
              setActiveTab('plan');
              if (sheetSnap === 'peek') setSheetSnap('half');
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-bold transition-all ${
              activeTab === 'plan'
                ? 'bg-white text-[#111318] shadow-xs'
                : 'text-[#5C6472] hover:text-[#111318]'
            }`}
          >
            <Compass className="h-3.5 w-3.5" />
            Where to?
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('routes');
              if (sheetSnap === 'peek') setSheetSnap('half');
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-bold transition-all ${
              activeTab === 'routes'
                ? 'bg-white text-[#111318] shadow-xs'
                : 'text-[#5C6472] hover:text-[#111318]'
            }`}
          >
            <RouteIcon className="h-3.5 w-3.5" />
            Routes ({routes.length})
          </button>
        </div>

        <button
          type="button"
          onClick={() => setAssistantOpen(true)}
          title="Ask Transit Assistant"
          className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#111318] text-[#F5B800] hover:bg-[#2B313B] shrink-0 transition-colors"
        >
          <Bot className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setReportOpen(true)}
          title="Report Bus Issue"
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#E5E7EB] bg-white text-[#111318] hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 shrink-0 transition-colors"
        >
          <AlertTriangle className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto thin-scroll p-4">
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
      {/* Full-bleed Addis Ababa Cartographic Map */}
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
        <div className="pointer-events-auto absolute top-3 left-3 right-3 md:left-[432px] md:right-16 z-[500] flex justify-center">
          <div className="flex items-center gap-3 rounded-2xl border border-[#111318] bg-[#111318] text-white px-4 py-2.5 shadow-xl max-w-xl w-full">
            <span
              className={`flex h-8 w-8 items-center justify-center rounded-xl shrink-0 ${
                activeBanner.status === 'AT_STOP'
                  ? 'bg-[#0F9D58] text-white'
                  : 'bg-[#F5B800] text-[#111318]'
              }`}
            >
              <BellRing className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[11px] font-bold text-[#F5B800]">
                <span className="font-mono-tabular">Bus {activeBanner.plateNumber}</span>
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
              aria-label="Dismiss announcement"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Selected Bus Floating Telemetry Pill (Top-Right / Bottom-Center above sheet) */}
      {selectedBus && (
        <div className="pointer-events-auto absolute right-3 left-3 md:left-auto md:w-[330px] bottom-[170px] md:bottom-6 md:right-16 z-[490]">
          <div className="rounded-2xl border border-[#E5E7EB] bg-white/98 backdrop-blur-xs p-3.5 shadow-xl space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono-tabular text-sm font-extrabold text-[#111318]">
                    {selectedBus.plateNumber}
                  </span>
                  <TelemetryBadge source={selectedBus.source} compact />
                </div>
                <div className="text-[11px] font-medium text-[#5C6472] mt-0.5">
                  Line {selectedBus.routeCode} · {selectedBus.direction}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBusId(null)}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-[#F6F7F9] text-[#111318] hover:bg-[#E5E7EB]"
                aria-label="Close bus card"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#F6F7F9] p-2 text-center">
              <div>
                <div className="font-mono-tabular text-xs font-bold text-[#111318]">
                  {Math.round((selectedBus.smoothedSpeedMps || selectedBus.speedMps) * 3.6)} km/h
                </div>
                <div className="text-[10px] text-[#5C6472]">Speed</div>
              </div>
              <div>
                <div className="font-mono-tabular text-xs font-bold text-[#111318]">
                  {selectedBus.nextStop ? formatEta(selectedBus.nextStop.etaSeconds) : 'Live'}
                </div>
                <div className="text-[10px] text-[#5C6472] truncate px-1">
                  {selectedBus.nextStop?.name ?? 'On Corridor'}
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-xs font-bold text-[#0F9D58]">
                  {selectedBus.deviationStatus === 'ON_ROUTE'
                    ? 'On Route'
                    : `${Math.round(selectedBus.offRouteMeters)}m off`}
                </div>
                <div className="text-[10px] text-[#5C6472]">Alignment</div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleQuickSelectRouteCode(selectedBus.routeCode)}
                className="flex-1 rounded-xl bg-[#111318] px-3 py-2 text-xs font-bold text-white hover:bg-[#2B313B]"
              >
                Open Route {selectedBus.routeCode}
              </button>
              <button
                type="button"
                onClick={() => setReportOpen(true)}
                className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-xs font-bold text-[#111318] hover:bg-rose-50 hover:text-rose-700"
              >
                Report
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Desktop Left Floating Command Rail (400px) */}
      <aside className="hidden md:flex flex-col absolute left-4 top-4 bottom-4 w-[400px] z-[510] rounded-2xl border border-[#E5E7EB] bg-white shadow-xl overflow-hidden">
        {railContent}
      </aside>

      {/* Mobile Draggable Snap Bottom Sheet */}
      <section
        className={`md:hidden absolute left-0 right-0 bottom-0 z-[510] flex flex-col rounded-t-3xl border-t border-[#E5E7EB] bg-white shadow-[0_-10px_32px_rgba(17,19,24,0.16)] transition-[height] duration-300 ease-out ${sheetHeightClass}`}
      >
        <div
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onClick={cycleMobileSnap}
          className="flex items-center justify-between px-4 pt-2.5 pb-1 cursor-pointer select-none shrink-0"
        >
          <span className="w-8" />
          <div className="h-1.5 w-11 rounded-full bg-[#D1D5DB]" />
          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold uppercase tracking-wide text-[#5C6472]">
            {sheetSnap === 'full' ? (
              <>
                Min <ChevronDown className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                {sheetSnap === 'peek' ? 'Expand' : 'More'} <ChevronUp className="h-3.5 w-3.5" />
              </>
            )}
          </span>
        </div>

        <div className="flex-1 min-h-0">{railContent}</div>
      </section>

      {assistantOpen && (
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
      )}

      {reportOpen && (
        <ReportIssueModal
          buses={buses}
          initialBusId={selectedBus?.busId}
          isAuthenticated={isAuthenticated}
          onRequireAuth={onRequireAuth}
          onClose={() => setReportOpen(false)}
        />
      )}
    </div>
  );
}
