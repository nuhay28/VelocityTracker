import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Bus as BusIcon,
  Clock,
  Loader2,
  MapPin,
  Radio,
  Search,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatDistance, formatEta, getRouteStopsForDirection } from '../../lib/geo';
import type {
  BusDirection,
  BusOperator,
  BusPosition,
  BusRoute,
  NearestBusResponse,
  Stop,
} from '../../types/transit';
import { TelemetryBadge } from '../common/BrandMark';

interface RoutesExplorerPanelProps {
  routes: BusRoute[];
  positions: BusPosition[];
  selectedRoute: BusRoute | null;
  selectedDirection: BusDirection;
  selectedStop: Stop | null;
  nearestData: NearestBusResponse | null;
  nearestLoading: boolean;
  nearestError: string | null;
  onSelectRoute: (route: BusRoute | null) => void;
  onChangeDirection: (dir: BusDirection) => void;
  onSelectStop: (stop: Stop) => void;
  onFindNearestForMe: (route: BusRoute, dir: BusDirection) => void;
  onSelectBusOnMap: (busId: string) => void;
}

export function RoutesExplorerPanel({
  routes,
  positions,
  selectedRoute,
  selectedDirection,
  selectedStop,
  nearestData,
  nearestLoading,
  nearestError,
  onSelectRoute,
  onChangeDirection,
  onSelectStop,
  onFindNearestForMe,
  onSelectBusOnMap,
}: RoutesExplorerPanelProps) {
  const [operatorFilter, setOperatorFilter] = useState<'ALL' | BusOperator>('ALL');
  const [search, setSearch] = useState('');
  const [routeEtaHorizon, setRouteEtaHorizon] = useState<{
    stopId: string;
    totalMinutes: number;
    remainingStops: number;
    modelUsed: 'ml' | 'ewma' | 'kinematic';
  } | null>(null);
  const detailTopRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selectedStop?.id) {
      detailTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [selectedStop?.id]);

  useEffect(() => {
    if (!selectedRoute || !selectedStop) {
      setRouteEtaHorizon(null);
      return;
    }
    let cancelled = false;
    const stopId = selectedStop.id;
    api
      .predictRouteEta({
        routeCode: selectedRoute.code,
        direction: selectedDirection,
        fromStopId: stopId,
      })
      .then((res) => {
        if (cancelled) return;
        const tailModel = res.stops[res.stops.length - 1]?.modelUsed ?? 'ml';
        setRouteEtaHorizon({
          stopId,
          totalMinutes: res.totalEtaMinutes,
          remainingStops: Math.max(0, res.stops.length - 1),
          modelUsed: tailModel,
        });
      })
      .catch(() => {
        if (!cancelled) setRouteEtaHorizon(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRoute?.code, selectedDirection, selectedStop?.id]);

  const counts = useMemo(() => {
    let anbessa = 0;
    let sheger = 0;
    let greenAddis = 0;
    for (const r of routes) {
      if (r.operator === 'Sheger') sheger += 1;
      else if (r.operator === 'Green Addis') greenAddis += 1;
      else anbessa += 1;
    }
    return { total: routes.length, anbessa, sheger, greenAddis };
  }, [routes]);

  const filteredRoutes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return routes.filter((r) => {
      if (operatorFilter !== 'ALL' && r.operator !== operatorFilter) return false;
      if (!q) return true;
      return (
        r.code.toLowerCase().includes(q) ||
        r.routeNumber.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        r.origin.toLowerCase().includes(q) ||
        r.destination.toLowerCase().includes(q) ||
        r.stops.some((s) => s.name.toLowerCase().includes(q))
      );
    });
  }, [routes, operatorFilter, search]);

  if (selectedRoute) {
    const stops = getRouteStopsForDirection(selectedRoute, selectedDirection);
    const activeDirMeta = selectedRoute.directions
      ? selectedDirection === 'outbound'
        ? selectedRoute.directions[0]
        : selectedRoute.directions[1]
      : null;

    const liveBusesOnLine = positions.filter(
      (p) =>
        p.routeCode.toUpperCase() === selectedRoute.code.toUpperCase() ||
        p.routeCode.replace(/^(AB|SH)/i, '') === selectedRoute.routeNumber,
    );

    return (
      <div ref={detailTopRef} className="space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectRoute(null)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-xs font-bold text-[#111318] hover:bg-[#F6F7F9]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All Routes
          </button>

          <button
            type="button"
            onClick={() =>
              onChangeDirection(selectedDirection === 'outbound' ? 'inbound' : 'outbound')
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#111318] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#2B313B]"
          >
            <ArrowLeftRight className="h-3.5 w-3.5 text-[#F5B800]" />
            Flip Direction
          </button>
        </div>

        {/* Route Header Card */}
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="flex h-10 min-w-[44px] items-center justify-center rounded-xl px-2 font-mono-tabular text-sm font-extrabold text-white shrink-0"
                style={{ backgroundColor: selectedRoute.color }}
              >
                {selectedRoute.routeNumber}
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
                    {selectedRoute.operator} · {selectedRoute.code}
                  </span>
                </div>
                <div className="font-display text-sm font-bold text-[#111318] truncate">
                  {activeDirMeta
                    ? `${activeDirMeta.origin} → ${activeDirMeta.destination}`
                    : selectedRoute.name}
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#F6F7F9] p-2.5 text-center">
            <div>
              <div className="font-mono-tabular text-xs font-bold text-[#111318]">
                {(activeDirMeta?.distanceKm ?? selectedRoute.distanceKm).toFixed(1)} km
              </div>
              <div className="text-[10px] text-[#5C6472]">Length</div>
            </div>
            <div>
              <div className="font-mono-tabular text-xs font-bold text-[#111318]">
                ~{selectedRoute.headwayMinutes} min
              </div>
              <div className="text-[10px] text-[#5C6472]">Headway</div>
            </div>
            <div>
              <div className="font-mono-tabular text-xs font-bold text-[#111318]">
                {selectedRoute.serviceWindow.start}–{selectedRoute.serviceWindow.end}
              </div>
              <div className="text-[10px] text-[#5C6472]">Hours</div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onFindNearestForMe(selectedRoute, selectedDirection)}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#F5B800] hover:bg-[#E5AC00] px-3.5 py-2 text-xs font-bold text-[#111318] transition-colors"
          >
            <Radio className="h-3.5 w-3.5" />
            Find Nearest Approaching Bus to Me
          </button>
        </div>

        {/* Nearest Approaching Buses Result */}
        {(nearestLoading || nearestData || nearestError) && (
          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
                Approaching {nearestData?.stop.name ?? selectedStop?.name ?? 'Stop'}
              </span>
              {nearestData?.stop.distanceFromYouMeters !== undefined && (
                <span className="text-[11px] font-medium text-[#5C6472]">
                  {formatDistance(nearestData.stop.distanceFromYouMeters)} walk
                </span>
              )}
            </div>

            {nearestLoading && (
              <div className="flex items-center gap-2 py-2 text-xs text-[#5C6472]">
                <Loader2 className="h-4 w-4 animate-spin" />
                Checking directional bus ETAs…
              </div>
            )}

            {nearestError && (
              <div className="text-xs font-medium text-rose-700 bg-rose-50 rounded-lg px-3 py-2">
                {nearestError}
              </div>
            )}

            {!nearestLoading && nearestData && nearestData.buses.length === 0 && (
              <div className="rounded-xl bg-[#F6F7F9] px-3 py-2.5 text-xs text-[#5C6472]">
                No approaching bus ahead of this stop right now (buses that already passed are
                filtered out).
              </div>
            )}

            {!nearestLoading &&
              nearestData &&
              nearestData.buses.map((bus) => {
                const effectiveEtaSec =
                  bus.etaModel === 'ml'
                    ? (bus.mlEtaSeconds ??
                      (bus.mlEtaMinutes !== undefined ? bus.mlEtaMinutes * 60 : bus.etaSeconds))
                    : bus.etaSeconds;
                return (
                  <button
                    key={bus.busId}
                    type="button"
                    onClick={() => onSelectBusOnMap(bus.busId)}
                    className="w-full flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] hover:border-[#111318] px-3 py-2 text-left transition-colors"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono-tabular text-xs font-bold text-[#111318]">
                          {bus.plateNumber}
                        </span>
                        <TelemetryBadge source={bus.source} compact />
                      </div>
                      <div className="text-[11px] text-[#5C6472]">
                        {formatDistance(bus.distanceMeters)} away ·{' '}
                        {bus.geofenceStatus === 'AT_STOP'
                          ? 'Boarding now'
                          : bus.geofenceStatus === 'APPROACHING'
                            ? 'Stopping soon'
                            : 'En route'}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="flex items-center justify-end gap-1.5">
                        {bus.etaModel === 'ml' && (
                          <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold text-emerald-800">
                            ML ETA
                          </span>
                        )}
                        {bus.etaModel === 'ewma' && (
                          <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold text-amber-800">
                            EWMA
                          </span>
                        )}
                        <span className="font-mono-tabular text-sm font-extrabold text-[#0F9D58]">
                          {formatEta(effectiveEtaSec)}
                        </span>
                      </div>
                      <div className="text-[10px] text-[#5C6472]">ETA</div>
                    </div>
                  </button>
                );
              })}
            {!nearestLoading &&
              nearestData &&
              routeEtaHorizon &&
              routeEtaHorizon.stopId === selectedStop?.id &&
              routeEtaHorizon.remainingStops > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-[11px]">
                  <span className="text-[#5C6472]">
                    Ride to terminus ({routeEtaHorizon.remainingStops} stops)
                  </span>
                  <span className="font-mono-tabular font-bold text-[#111318]">
                    ~{routeEtaHorizon.totalMinutes} min ·{' '}
                    <span className="uppercase text-[#0F9D58]">{routeEtaHorizon.modelUsed}</span>
                  </span>
                </div>
              )}
          </div>
        )}

        {/* Active Live Vehicles on Route */}
        {liveBusesOnLine.length > 0 && (
          <div className="text-[11px] font-medium text-[#5C6472] px-1">
            <span className="font-bold text-[#111318]">{liveBusesOnLine.length}</span> tracked{' '}
            {liveBusesOnLine.length === 1 ? 'bus' : 'buses'} active on corridor
            {!nearestLoading &&
              nearestData &&
              routeEtaHorizon &&
              routeEtaHorizon.stopId === selectedStop?.id &&
              routeEtaHorizon.remainingStops > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-[11px]">
                  <span className="text-[#5C6472]">
                    Ride to terminus ({routeEtaHorizon.remainingStops} stops)
                  </span>
                  <span className="font-mono-tabular font-bold text-[#111318]">
                    ~{routeEtaHorizon.totalMinutes} min ·{' '}
                    <span className="uppercase text-[#0F9D58]">{routeEtaHorizon.modelUsed}</span>
                  </span>
                </div>
              )}
          </div>
        )}

        {/* Stop-by-Stop Timeline */}
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472] mb-2.5">
            Stops ({stops.length}) — Tap any stop for live bus ETA
          </div>
          <div className="space-y-0">
            {stops.map((stop, idx) => {
              const isPicked = selectedStop?.id === stop.id;
              const isLast = idx === stops.length - 1;
              return (
                <button
                  key={`${stop.id}-${idx}`}
                  type="button"
                  onClick={() => onSelectStop(stop)}
                  className={`w-full flex items-stretch gap-3 text-left rounded-lg px-2 py-1.5 transition-colors ${
                    isPicked ? 'bg-[#F5B800]/20' : 'hover:bg-[#F6F7F9]'
                  }`}
                >
                  <div className="flex flex-col items-center pt-1">
                    <span
                      className={`h-2.5 w-2.5 rounded-full shrink-0 border-2 ${
                        isPicked
                          ? 'border-[#111318] bg-[#F5B800]'
                          : idx === 0
                            ? 'border-[#0F9D58] bg-[#0F9D58]'
                            : isLast
                              ? 'border-[#111318] bg-[#111318]'
                              : 'border-[#9CA3AF] bg-white'
                      }`}
                    />
                    {!isLast && <span className="w-[2px] flex-1 bg-[#E5E7EB] mt-1" />}
                  </div>
                  <div className="min-w-0 flex-1 pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs truncate ${
                          isPicked || idx === 0 || isLast
                            ? 'font-bold text-[#111318]'
                            : 'font-medium text-[#2B313B]'
                        }`}
                      >
                        {stop.name}
                      </span>
                      <span className="font-mono-tabular text-[10px] text-[#8E96A4] shrink-0">
                        #{idx + 1}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Search Bar */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#5C6472]" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search route 56, Shiromeda, Megenagna, Bole…"
          className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] pl-9 pr-3.5 py-2.5 text-xs font-medium text-[#111318] placeholder:text-[#8E96A4] focus:border-[#111318] focus:bg-white focus:outline-none"
        />
      </div>

      {/* Operator Filter Pills */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        <button
          type="button"
          onClick={() => setOperatorFilter('ALL')}
          className={`rounded-xl border px-2 py-1.5 text-[11px] font-bold transition-colors ${
            operatorFilter === 'ALL'
              ? 'border-[#111318] bg-[#111318] text-white'
              : 'border-[#E5E7EB] bg-white text-[#5C6472] hover:text-[#111318]'
          }`}
        >
          All ({counts.total})
        </button>
        <button
          type="button"
          onClick={() => setOperatorFilter('Anbessa')}
          className={`rounded-xl border px-2 py-1.5 text-[11px] font-bold transition-colors ${
            operatorFilter === 'Anbessa'
              ? 'border-[#1779C2] bg-[#1779C2] text-white'
              : 'border-[#E5E7EB] bg-white text-[#1779C2] hover:bg-[#EEF6FC]'
          }`}
        >
          Anbessa ({counts.anbessa})
        </button>
        <button
          type="button"
          onClick={() => setOperatorFilter('Sheger')}
          className={`rounded-xl border px-2 py-1.5 text-[11px] font-bold transition-colors ${
            operatorFilter === 'Sheger'
              ? 'border-[#E11D48] bg-[#E11D48] text-white'
              : 'border-[#E5E7EB] bg-white text-[#E11D48] hover:bg-[#FFF1F4]'
          }`}
        >
          Sheger ({counts.sheger})
        </button>
        <button
          type="button"
          onClick={() => setOperatorFilter('Green Addis')}
          className={`rounded-xl border px-2 py-1.5 text-[11px] font-bold transition-colors ${
            operatorFilter === 'Green Addis'
              ? 'border-[#059669] bg-[#059669] text-white'
              : 'border-[#E5E7EB] bg-white text-[#059669] hover:bg-[#ECFDF5]'
          }`}
        >
          Green ({counts.greenAddis})
        </button>
      </div>

      {/* Route List */}
      <div className="space-y-1.5">
        {filteredRoutes.slice(0, 80).map((route) => {
          const liveCount = positions.filter(
            (p) =>
              p.routeCode.toUpperCase() === route.code.toUpperCase() ||
              p.routeCode.replace(/^(AB|SH)/i, '') === route.routeNumber,
          ).length;
          return (
            <button
              key={route.id}
              type="button"
              onClick={() => onSelectRoute(route)}
              className="w-full flex items-center gap-3 rounded-xl border border-[#E5E7EB] bg-white hover:border-[#111318] p-2.5 text-left transition-all"
            >
              <span
                className="flex h-9 min-w-[42px] items-center justify-center rounded-lg px-1.5 font-mono-tabular text-xs font-extrabold text-white shrink-0"
                style={{ backgroundColor: route.color }}
              >
                {route.routeNumber}
              </span>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-[#111318] truncate">{route.name}</span>
                </div>
                <div className="flex items-center gap-2 mt-0.5 text-[11px] text-[#5C6472]">
                  <span className="font-mono-tabular">{route.code}</span>
                  <span>·</span>
                  <span>{route.distanceKm.toFixed(1)} km</span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-0.5">
                    <Clock className="h-3 w-3" /> {route.headwayMinutes}m
                  </span>
                </div>
              </div>

              {liveCount > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700 shrink-0">
                  <BusIcon className="h-3 w-3" />
                  {liveCount}
                </span>
              ) : (
                <MapPin className="h-4 w-4 text-[#9CA3AF] shrink-0" />
              )}
            </button>
          );
        })}

        {filteredRoutes.length > 80 && (
          <div className="py-2 text-center text-[11px] text-[#5C6472]">
            Showing top 80 of {filteredRoutes.length} routes. Refine search to narrow down.
            {!nearestLoading &&
              nearestData &&
              routeEtaHorizon &&
              routeEtaHorizon.stopId === selectedStop?.id &&
              routeEtaHorizon.remainingStops > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-[11px]">
                  <span className="text-[#5C6472]">
                    Ride to terminus ({routeEtaHorizon.remainingStops} stops)
                  </span>
                  <span className="font-mono-tabular font-bold text-[#111318]">
                    ~{routeEtaHorizon.totalMinutes} min ·{' '}
                    <span className="uppercase text-[#0F9D58]">{routeEtaHorizon.modelUsed}</span>
                  </span>
                </div>
              )}
          </div>
        )}

        {filteredRoutes.length === 0 && (
          <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-5 text-center text-xs text-[#5C6472]">
            No Addis Ababa bus route matches "{search}".
            {!nearestLoading &&
              nearestData &&
              routeEtaHorizon &&
              routeEtaHorizon.stopId === selectedStop?.id &&
              routeEtaHorizon.remainingStops > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-[11px]">
                  <span className="text-[#5C6472]">
                    Ride to terminus ({routeEtaHorizon.remainingStops} stops)
                  </span>
                  <span className="font-mono-tabular font-bold text-[#111318]">
                    ~{routeEtaHorizon.totalMinutes} min ·{' '}
                    <span className="uppercase text-[#0F9D58]">{routeEtaHorizon.modelUsed}</span>
                  </span>
                </div>
              )}
          </div>
        )}
      </div>
    </div>
  );
}
