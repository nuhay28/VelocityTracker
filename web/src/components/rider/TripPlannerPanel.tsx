import { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Bus as BusIcon,
  Clock,
  Footprints,
  Loader2,
  MapPin,
  Navigation,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import {
  ADDIS_MESKEL_SQ,
  computeLocalFallbackPlans,
  formatDistance,
  formatEta,
  routeCodesMatch,
} from '../../lib/geo';
import type {
  AddisRawStop,
  AddisTerminal,
  BusPosition,
  BusRoute,
  TripItinerary,
} from '../../types/transit';
import { TelemetryBadge } from '../common/BrandMark';

export interface PlaceOption {
  id: string;
  label: string;
  sublabel: string;
  lat: number;
  lng: number;
  isTerminal?: boolean;
  stopId?: string;
}

interface TripPlannerPanelProps {
  routes: BusRoute[];
  terminals: AddisTerminal[];
  allStops: AddisRawStop[];
  livePositions: BusPosition[];
  userLocation: { lat: number; lng: number } | null;
  selectedItinerary: TripItinerary | null;
  onSelectItinerary: (it: TripItinerary | null) => void;
  onQuickSelectRoute: (routeCode: string) => void;
}

export function TripPlannerPanel({
  routes,
  terminals,
  allStops,
  livePositions,
  userLocation,
  selectedItinerary,
  onSelectItinerary,
  onQuickSelectRoute,
}: TripPlannerPanelProps) {
  const myLocationOption: PlaceOption = useMemo(
    () => ({
      id: '__my_location__',
      label: userLocation ? 'Current Location' : 'Meskel Square',
      sublabel: userLocation
        ? `${userLocation.lat.toFixed(4)}, ${userLocation.lng.toFixed(4)}`
        : 'Addis Ababa center',
      lat: userLocation?.lat ?? ADDIS_MESKEL_SQ.lat,
      lng: userLocation?.lng ?? ADDIS_MESKEL_SQ.lng,
    }),
    [userLocation],
  );

  // O(1) route lookup index across trip leg rendering
  const routeLookupMap = useMemo(() => {
    const map = new Map<string, BusRoute>();
    for (const r of routes) {
      map.set(r.code.toUpperCase(), r);
      map.set(r.routeNumber.toUpperCase(), r);
    }
    return map;
  }, [routes]);

  const searchablePlaces: PlaceOption[] = useMemo(() => {
    const map = new Map<string, PlaceOption>();
    for (const t of terminals) {
      map.set(t.primaryStopId, {
        id: t.id,
        label: t.name,
        sublabel: `${t.routeCount} lines`,
        lat: t.lat,
        lng: t.lng,
        isTerminal: true,
        stopId: t.primaryStopId,
      });
    }
    for (const s of allStops) {
      if (!map.has(s.id)) {
        map.set(s.id, {
          id: s.id,
          label: s.name,
          sublabel: `${s.routesServing.slice(0, 3).join(', ')}${s.routesServing.length > 3 ? '…' : ''}`,
          lat: s.lat,
          lng: s.lng,
          isTerminal: s.isTerminal,
          stopId: s.id,
        });
      }
    }
    for (const r of routes) {
      for (const s of r.stops) {
        if (!map.has(s.id)) {
          map.set(s.id, {
            id: s.id,
            label: s.name,
            sublabel: `Line ${r.routeNumber}`,
            lat: s.lat,
            lng: s.lng,
            stopId: s.id,
          });
        }
      }
    }
    return [...map.values()];
  }, [terminals, allStops, routes]);

  const [origin, setOrigin] = useState<PlaceOption>(myLocationOption);
  const [destination, setDestination] = useState<PlaceOption | null>(null);
  const [originQuery, setOriginQuery] = useState('');
  const [destQuery, setDestQuery] = useState('');
  const [activeField, setActiveField] = useState<'origin' | 'dest' | null>(null);
  const [allowTransfers, setAllowTransfers] = useState(true);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [itineraries, setItineraries] = useState<TripItinerary[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  const effectiveOrigin = origin.id === '__my_location__' ? myLocationOption : origin;

  const suggestions = useMemo(() => {
    const q = (activeField === 'origin' ? originQuery : destQuery).trim().toLowerCase();
    if (!q) {
      return searchablePlaces.filter((p) => p.isTerminal).slice(0, 8);
    }
    return searchablePlaces
      .filter((p) => p.label.toLowerCase().includes(q) || p.sublabel.toLowerCase().includes(q))
      .slice(0, 10);
  }, [activeField, originQuery, destQuery, searchablePlaces]);

  const runPlanSearch = async (
    fromPlace: PlaceOption,
    toPlace: PlaceOption,
    maxTransfers: number,
  ) => {
    setLoading(true);
    setError(null);
    setHasSearched(true);

    try {
      const results = await api.planTrip({
        fromLat: fromPlace.lat,
        fromLng: fromPlace.lng,
        fromStopId: fromPlace.stopId,
        toLat: toPlace.lat,
        toLng: toPlace.lng,
        toStopId: toPlace.stopId,
        maxTransfers,
        maxWalkMeters: 900,
      });

      if (results.length > 0) {
        setItineraries(results);
        onSelectItinerary(results[0]);
      } else {
        const local = computeLocalFallbackPlans(
          routes,
          fromPlace,
          toPlace,
          livePositions,
          maxTransfers,
        );
        setItineraries(local);
        onSelectItinerary(local[0] ?? null);
      }
    } catch (err) {
      const local = computeLocalFallbackPlans(
        routes,
        fromPlace,
        toPlace,
        livePositions,
        maxTransfers,
      );
      setItineraries(local);
      onSelectItinerary(local[0] ?? null);
      if (local.length === 0 && !(err instanceof ApiError && err.statusCode >= 400)) {
        setError(err instanceof Error ? err.message : 'Unable to plan trip');
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePickPlace = (place: PlaceOption) => {
    if (activeField === 'origin') {
      setOrigin(place);
      setOriginQuery('');
      setActiveField(destination ? null : 'dest');
      if (destination) {
        void runPlanSearch(place, destination, allowTransfers ? 1 : 0);
      }
    } else {
      setDestination(place);
      setDestQuery('');
      setActiveField(null);
      void runPlanSearch(effectiveOrigin, place, allowTransfers ? 1 : 0);
    }
  };

  const handleSwap = () => {
    if (!destination) return;
    const prevOrigin = effectiveOrigin;
    const prevDest = destination;
    setOrigin(prevDest);
    setDestination(prevOrigin);
    void runPlanSearch(prevDest, prevOrigin, allowTransfers ? 1 : 0);
  };

  const quickDestinations = useMemo(() => terminals.slice(0, 6), [terminals]);

  return (
    <div className="space-y-3">
      {/* Compact Dual Destination Card */}
      <div className="relative rounded-2xl border border-slate-200/80 bg-[#F8FAFC] p-2 space-y-1.5">
        <div className="flex items-center gap-2.5 rounded-xl bg-white border border-slate-200/70 px-3 py-2 focus-within:border-[#06B6D4] transition-colors">
          <span className="h-2.5 w-2.5 rounded-full bg-[#06B6D4] ring-4 ring-cyan-50 shrink-0" />
          <input
            type="text"
            aria-label="Origin"
            value={activeField === 'origin' ? originQuery : effectiveOrigin.label}
            onFocus={() => {
              setActiveField('origin');
              setOriginQuery('');
            }}
            onChange={(e) => setOriginQuery(e.target.value)}
            placeholder="Origin"
            className="w-full bg-transparent text-xs font-semibold text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none"
          />
          {effectiveOrigin.id !== '__my_location__' && (
            <button
              type="button"
              onClick={() => {
                setOrigin(myLocationOption);
                if (destination) {
                  void runPlanSearch(myLocationOption, destination, allowTransfers ? 1 : 0);
                }
              }}
              title="Use my GPS"
              className="text-[#2563EB] hover:text-[#1D4ED8] shrink-0"
            >
              <Navigation className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5 rounded-xl bg-white border border-slate-200/70 px-3 py-2 focus-within:border-[#2563EB] transition-colors">
          <span className="h-2.5 w-2.5 rounded-sm bg-[#7C3AED] ring-4 ring-violet-50 shrink-0" />
          <input
            type="text"
            aria-label="Destination"
            value={activeField === 'dest' ? destQuery : (destination?.label ?? '')}
            onFocus={() => {
              setActiveField('dest');
              setDestQuery('');
            }}
            onChange={(e) => {
              setActiveField('dest');
              setDestQuery(e.target.value);
            }}
            placeholder="Where to?"
            className="w-full bg-transparent text-xs font-semibold text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none"
          />
          {destination && (
            <button
              type="button"
              onClick={() => {
                setDestination(null);
                setItineraries([]);
                setHasSearched(false);
                onSelectItinerary(null);
              }}
              className="p-0.5 text-[#94A3B8] hover:text-[#0F172A]"
              aria-label="Clear destination"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {destination && (
          <button
            type="button"
            onClick={handleSwap}
            title="Swap stops"
            className="absolute right-3.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 bg-white text-[#0F172A] shadow-xs hover:text-[#2563EB]"
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Autocomplete Suggestions */}
      {activeField && (
        <div className="rounded-xl border border-slate-200/90 bg-white shadow-md divide-y divide-slate-100 max-h-56 overflow-y-auto thin-scroll">
          {activeField === 'origin' && (
            <button
              type="button"
              onClick={() => handlePickPlace(myLocationOption)}
              className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-[#F8FAFC]"
            >
              <Navigation className="h-3.5 w-3.5 text-[#06B6D4] shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#0F172A]">{myLocationOption.label}</div>
                <div className="text-[10px] text-[#64748B]">{myLocationOption.sublabel}</div>
              </div>
            </button>
          )}
          {suggestions.map((place) => (
            <button
              key={place.id}
              type="button"
              onClick={() => handlePickPlace(place)}
              className="cv-auto w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-[#F8FAFC]"
            >
              <MapPin
                className={`h-3.5 w-3.5 shrink-0 ${
                  place.isTerminal ? 'text-[#2563EB]' : 'text-[#94A3B8]'
                }`}
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[#0F172A] truncate">{place.label}</div>
                <div className="text-[10px] text-[#64748B] truncate">{place.sublabel}</div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Compact Transfer Filter & Refresh */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-slate-200/80 bg-[#F8FAFC] p-0.5">
          <button
            type="button"
            onClick={() => {
              setAllowTransfers(true);
              if (destination) void runPlanSearch(effectiveOrigin, destination, 1);
            }}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              allowTransfers ? 'bg-white text-[#0F172A] shadow-xs' : 'text-[#64748B]'
            }`}
          >
            +1 Transfer
          </button>
          <button
            type="button"
            onClick={() => {
              setAllowTransfers(false);
              if (destination) void runPlanSearch(effectiveOrigin, destination, 0);
            }}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              !allowTransfers ? 'bg-white text-[#0F172A] shadow-xs' : 'text-[#64748B]'
            }`}
          >
            Direct
          </button>
        </div>

        {destination && (
          <button
            type="button"
            onClick={() => void runPlanSearch(effectiveOrigin, destination, allowTransfers ? 1 : 0)}
            title="Refresh routes"
            aria-label="Refresh trip options"
            className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200/80 bg-white text-[#64748B] hover:text-[#2563EB]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {/* Quick Addis Terminals */}
      {!destination && !activeField && (
        <div className="flex flex-wrap gap-1.5">
          {quickDestinations.map((term) => (
            <button
              key={term.id}
              type="button"
              onClick={() => {
                const opt: PlaceOption = {
                  id: term.id,
                  label: term.name,
                  sublabel: `${term.routeCount} lines`,
                  lat: term.lat,
                  lng: term.lng,
                  isTerminal: true,
                  stopId: term.primaryStopId,
                };
                setDestination(opt);
                void runPlanSearch(effectiveOrigin, opt, allowTransfers ? 1 : 0);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200/80 bg-white hover:border-[#2563EB]/50 hover:text-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-[#0F172A] transition-colors"
            >
              <MapPin className="h-3 w-3 text-[#06B6D4]" />
              {term.name.split('/')[0].replace(' Terminal', '').trim()}
            </button>
          ))}
        </div>
      )}

      {loading && (
        <div className="flex items-center justify-center py-6 text-[#2563EB]">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {!loading && hasSearched && itineraries.length === 0 && !error && (
        <div className="rounded-xl border border-slate-200/80 bg-[#F8FAFC] p-4 text-center text-xs text-[#64748B]">
          No routes found. Try enabling transfers.
        </div>
      )}

      {/* Ranked Itineraries */}
      {!loading && itineraries.length > 0 && (
        <div className="space-y-2">
          {itineraries.map((it, idx) => {
            const selected = selectedItinerary?.id === it.id;
            const busLegs = it.legs.filter((l) => l.type === 'BUS');
            return (
              <div
                key={it.id}
                onClick={() => onSelectItinerary(it)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') onSelectItinerary(it);
                }}
                className={`cursor-pointer rounded-2xl border p-3 transition-all ${
                  selected
                    ? 'border-[#2563EB] bg-white ring-2 ring-blue-500/15 shadow-sm'
                    : 'border-slate-200/80 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {idx === 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full vt-gradient px-2 py-0.5 text-[10px] font-bold text-white">
                        <Sparkles className="h-2.5 w-2.5" />
                        Fastest
                      </span>
                    )}
                    {busLegs.map((leg, bIdx) => {
                      const codeUpper = (leg.routeCode ?? '').toUpperCase();
                      const matched =
                        routeLookupMap.get(codeUpper) ??
                        routes.find(
                          (r) => leg.routeCode && routeCodesMatch(r.code, leg.routeCode),
                        );
                      const color = matched?.color ?? '#2563EB';
                      return (
                        <span
                          key={`${leg.routeCode}-${bIdx}`}
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-tabular text-[11px] font-bold text-white"
                          style={{ backgroundColor: color }}
                        >
                          <BusIcon className="h-3 w-3" />
                          {matched?.routeNumber ?? leg.routeCode}
                        </span>
                      );
                    })}
                    {it.transfers > 0 && (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-[#64748B]">
                        {it.transfers}x
                      </span>
                    )}
                  </div>

                  <div className="text-right shrink-0">
                    <div className="font-mono-tabular text-sm font-extrabold text-[#0F172A]">
                      {it.totalDurationMinutes}m
                    </div>
                    <div className="text-[10px] font-medium text-[#64748B]">
                      {formatDistance(it.totalDistanceMeters)}
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 space-y-1.5 border-t border-slate-100 pt-2">
                  {it.legs.map((leg, lIdx) => {
                    if (leg.type === 'WALK') {
                      if (leg.distanceMeters < 20) return null;
                      return (
                        <div
                          key={`walk-${lIdx}`}
                          className="flex items-center gap-1.5 text-[11px] text-[#64748B]"
                        >
                          <Footprints className="h-3 w-3 shrink-0 text-[#0F172A]" />
                          <span className="truncate">
                            {formatDistance(leg.distanceMeters)} ({formatEta(leg.durationSeconds)})
                            {leg.toStop ? ` → ${leg.toStop.name}` : ''}
                          </span>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={`bus-${lIdx}`}
                        className="rounded-xl bg-[#F8FAFC] px-2.5 py-1.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-semibold text-[#0F172A] truncate">
                            {leg.fromStop?.name} → {leg.toStop?.name}
                          </div>
                          {leg.routeCode && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onQuickSelectRoute(leg.routeCode as string);
                              }}
                              className="text-[10px] font-bold text-[#2563EB] hover:underline shrink-0"
                            >
                              Line
                            </button>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[10px] text-[#64748B]">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {Math.max(1, Math.round(leg.durationSeconds / 60))}m ·{' '}
                            {leg.intermediateStopsCount ?? 0} stops
                          </span>
                          {leg.liveNextBus && (
                            <span className="inline-flex items-center gap-1">
                              <span className="font-mono-tabular font-bold text-emerald-600">
                                {leg.liveNextBus.etaMinutes}m
                              </span>
                              <TelemetryBadge source={leg.liveNextBus.source} compact />
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
