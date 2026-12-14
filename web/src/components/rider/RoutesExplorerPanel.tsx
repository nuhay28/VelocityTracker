import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Bus as BusIcon,
  Clock,
  Loader2,
  MapPin,
  Radio,
  Route as RouteIcon,
  Search,
  Sun,
} from 'lucide-react';
import { api } from '../../lib/api';
import {
  formatDistance,
  formatEta,
  getRouteStopsForDirection,
  routeCodesMatch,
} from '../../lib/geo';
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
  const nearestCardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selectedStop?.id) {
      nearestCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedStop?.id, nearestLoading, nearestData?.stop.id]);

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

  // Precompute active bus counts once per position tick instead of O(N*M) scans inside the route list
  const liveCountByRouteCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of routes) {
      let c = 0;
      for (const p of positions) {
        if (routeCodesMatch(p.routeCode, r.code)) c += 1;
      }
      if (c > 0) map.set(r.code, c);
    }
    return map;
  }, [routes, positions]);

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

    const liveBusesCount = liveCountByRouteCode.get(selectedRoute.code) ?? 0;

    return (
      <div ref={detailTopRef} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectRoute(null)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Lines
          </button>

          <button
            type="button"
            onClick={() =>
              onChangeDirection(selectedDirection === 'outbound' ? 'inbound' : 'outbound')
            }
            title="Switch direction"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <ArrowLeftRight className="h-3.5 w-3.5 text-[#22D3EE]" />
            {selectedDirection === 'outbound' ? 'Outbound' : 'Inbound'}
          </button>
        </div>

        {/* Route Header Card */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3 space-y-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="flex h-9 min-w-[40px] items-center justify-center rounded-xl px-2 font-mono-tabular text-xs font-extrabold text-white shrink-0"
              style={{ backgroundColor: selectedRoute.color }}
            >
              {selectedRoute.routeNumber}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                {selectedRoute.operator} · {liveBusesCount} live
              </div>
              <div className="font-display text-xs font-bold text-[#0F172A] truncate">
                {activeDirMeta
                  ? `${activeDirMeta.origin} → ${activeDirMeta.destination}`
                  : selectedRoute.name}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[#F8FAFC] px-2 py-2 text-center font-mono-tabular text-[11px] font-semibold text-[#0F172A]">
            <span className="inline-flex items-center justify-center gap-1">
              <RouteIcon className="h-3 w-3 text-[#06B6D4]" />
              {(activeDirMeta?.distanceKm ?? selectedRoute.distanceKm).toFixed(1)} km
            </span>
            <span className="inline-flex items-center justify-center gap-1">
              <Clock className="h-3 w-3 text-[#2563EB]" />
              {selectedRoute.headwayMinutes}m
            </span>
            <span className="inline-flex items-center justify-center gap-1">
              <Sun className="h-3 w-3 text-[#7C3AED]" />
              {selectedRoute.serviceWindow.start}
            </span>
          </div>

          <button
            type="button"
            onClick={() => onFindNearestForMe(selectedRoute, selectedDirection)}
            className="w-full flex items-center justify-center gap-1.5 rounded-xl vt-gradient vt-gradient-hover px-3.5 py-2 text-xs font-bold text-white shadow-xs transition-all"
          >
            <Radio className="h-3.5 w-3.5" />
            Nearest Bus
          </button>
        </div>

        {/* Sticky Approaching Buses Result */}
        {(nearestLoading || nearestData || nearestError) && (
          <div
            ref={nearestCardRef}
            className="sticky top-0 z-10 rounded-2xl border border-slate-200/90 bg-white/98 backdrop-blur-md p-3 space-y-2 shadow-sm"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-[#0F172A] truncate">
                {nearestData?.stop.name ?? selectedStop?.name ?? 'Stop'}
              </span>
              {nearestData?.stop.distanceFromYouMeters !== undefined && (
                <span className="font-mono-tabular text-[10px] font-semibold text-[#64748B] shrink-0">
                  {formatDistance(nearestData.stop.distanceFromYouMeters)}
                </span>
              )}
            </div>

            {nearestLoading && (
              <div className="flex items-center gap-2 py-1 text-xs text-[#64748B]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#2563EB]" />
                Calculating ETAs…
              </div>
            )}

            {nearestError && (
              <div className="text-xs font-medium text-rose-700 bg-rose-50 rounded-lg px-2.5 py-1.5">
                {nearestError}
              </div>
            )}

            {!nearestLoading && nearestData && nearestData.buses.length === 0 && (
              <div className="rounded-xl bg-[#F8FAFC] px-2.5 py-2 text-[11px] text-[#64748B]">
                No bus ahead on this direction yet.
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
                    className="w-full flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-[#F8FAFC] hover:border-[#2563EB] px-2.5 py-2 text-left transition-colors"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono-tabular text-xs font-bold text-[#0F172A]">
                          {bus.plateNumber}
                        </span>
                        <TelemetryBadge source={bus.source} compact />
                      </div>
                      <div className="text-[10px] text-[#64748B]">
                        {formatDistance(bus.distanceMeters)} ·{' '}
                        {bus.geofenceStatus === 'AT_STOP'
                          ? 'At stop'
                          : bus.geofenceStatus === 'APPROACHING'
                            ? 'Arriving'
                            : 'En route'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {bus.etaModel === 'ml' && (
                        <span className="rounded-full bg-violet-50 border border-violet-200 px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold text-[#7C3AED]">
                          ML
                        </span>
                      )}
                      {bus.etaModel === 'ewma' && (
                        <span className="rounded-full bg-cyan-50 border border-cyan-200 px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold text-cyan-700">
                          EWMA
                        </span>
                      )}
                      <span className="font-mono-tabular text-sm font-extrabold text-[#2563EB]">
                        {formatEta(effectiveEtaSec)}
                      </span>
                    </div>
                  </button>
                );
              })}

            {!nearestLoading &&
              nearestData &&
              routeEtaHorizon &&
              routeEtaHorizon.stopId === selectedStop?.id &&
              routeEtaHorizon.remainingStops > 0 && (
                <div className="flex items-center justify-between rounded-xl border border-slate-100 bg-[#F8FAFC] px-2.5 py-1.5 text-[10px]">
                  <span className="text-[#64748B]">
                    To terminus ({routeEtaHorizon.remainingStops} stops)
                  </span>
                  <span className="font-mono-tabular font-bold text-[#0F172A]">
                    ~{routeEtaHorizon.totalMinutes}m ·{' '}
                    <span className="uppercase text-[#7C3AED]">{routeEtaHorizon.modelUsed}</span>
                  </span>
                </div>
              )}
          </div>
        )}

        {/* Stop Timeline */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3">
          <div className="space-y-0">
            {stops.map((stop, idx) => {
              const isPicked = selectedStop?.id === stop.id;
              const isLast = idx === stops.length - 1;
              return (
                <button
                  key={`${stop.id}-${idx}`}
                  type="button"
                  onClick={() => onSelectStop(stop)}
                  className={`cv-auto w-full flex items-stretch gap-3 text-left rounded-lg px-2 py-1 transition-colors ${
                    isPicked ? 'bg-blue-50/80' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="flex flex-col items-center pt-1.5">
                    <span
                      className={`h-2.5 w-2.5 rounded-full shrink-0 border-2 ${
                        isPicked
                          ? 'border-[#2563EB] bg-[#22D3EE]'
                          : idx === 0
                            ? 'border-emerald-500 bg-emerald-500'
                            : isLast
                              ? 'border-[#0F172A] bg-[#0F172A]'
                              : 'border-slate-300 bg-white'
                      }`}
                    />
                    {!isLast && <span className="w-[2px] flex-1 bg-slate-200/80 mt-1" />}
                  </div>
                  <div className="min-w-0 flex-1 pb-2 flex items-center justify-between gap-2">
                    <span
                      className={`text-xs truncate ${
                        isPicked || idx === 0 || isLast
                          ? 'font-bold text-[#0F172A]'
                          : 'font-medium text-slate-700'
                      }`}
                    >
                      {stop.name}
                    </span>
                    <span className="font-mono-tabular text-[10px] text-[#94A3B8] shrink-0">
                      {idx + 1}
                    </span>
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
    <div className="space-y-2.5">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#94A3B8]" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search bus line or stop…"
          className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] pl-8.5 pr-3 py-2 text-xs font-medium text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white focus:outline-none"
        />
      </div>

      {/* Minimal Operator Filter Chips */}
      <div className="grid grid-cols-4 gap-1">
        {(
          [
            { key: 'ALL', label: `All ${counts.total}` },
            { key: 'Anbessa', label: `Anb ${counts.anbessa}` },
            { key: 'Sheger', label: `Shg ${counts.sheger}` },
            { key: 'Green Addis', label: `Grn ${counts.greenAddis}` },
          ] as const
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setOperatorFilter(item.key)}
            className={`rounded-xl border px-1.5 py-1.5 text-[10px] font-bold transition-colors truncate ${
              operatorFilter === item.key
                ? 'border-[#0F172A] bg-[#0F172A] text-white'
                : 'border-slate-200/80 bg-white text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Virtualized Route List */}
      <div className="space-y-1.5">
        {filteredRoutes.slice(0, 80).map((route) => {
          const liveCount = liveCountByRouteCode.get(route.code) ?? 0;
          return (
            <button
              key={route.id}
              type="button"
              onClick={() => onSelectRoute(route)}
              className="cv-auto w-full flex items-center gap-2.5 rounded-xl border border-slate-200/80 bg-white hover:border-[#2563EB]/60 p-2 text-left transition-colors"
            >
              <span
                className="flex h-8 min-w-[38px] items-center justify-center rounded-lg px-1.5 font-mono-tabular text-xs font-extrabold text-white shrink-0"
                style={{ backgroundColor: route.color }}
              >
                {route.routeNumber}
              </span>

              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-[#0F172A] truncate">{route.name}</div>
                <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-[#64748B] font-mono-tabular">
                  <span>{route.distanceKm.toFixed(1)} km</span>
                  <span>·</span>
                  <span>{route.headwayMinutes}m</span>
                </div>
              </div>

              {liveCount > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200/80 px-2 py-0.5 font-mono-tabular text-[10px] font-bold text-emerald-700 shrink-0">
                  <BusIcon className="h-3 w-3" />
                  {liveCount}
                </span>
              ) : (
                <MapPin className="h-3.5 w-3.5 text-slate-300 shrink-0" />
              )}
            </button>
          );
        })}

        {filteredRoutes.length === 0 && (
          <div className="rounded-xl border border-slate-200/80 bg-[#F8FAFC] p-4 text-center text-xs text-[#64748B]">
            No line matches "{search}".
          </div>
        )}
      </div>
    </div>
  );
}
