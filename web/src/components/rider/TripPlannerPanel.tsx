import { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Bus as BusIcon,
  Clock,
  Footprints,
  Loader2,
  MapPin,
  Navigation,
  Search,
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
      label: userLocation ? 'My Current Location' : 'Meskel Square (Addis Center)',
      sublabel: userLocation
        ? `${userLocation.lat.toFixed(4)}, ${userLocation.lng.toFixed(4)}`
        : 'Default Addis origin',
      lat: userLocation?.lat ?? ADDIS_MESKEL_SQ.lat,
      lng: userLocation?.lng ?? ADDIS_MESKEL_SQ.lng,
    }),
    [userLocation],
  );

  const searchablePlaces: PlaceOption[] = useMemo(() => {
    const map = new Map<string, PlaceOption>();
    for (const t of terminals) {
      map.set(t.primaryStopId, {
        id: t.id,
        label: t.name,
        sublabel: `${t.routeCount} routes · ${t.corridor.split('(')[0].trim()}`,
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
            sublabel: `Route ${r.routeNumber} (${r.code})`,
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
      .filter(
        (p) =>
          p.label.toLowerCase().includes(q) || p.sublabel.toLowerCase().includes(q),
      )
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
      if (err instanceof ApiError && (err.statusCode === 404 || err.statusCode >= 500)) {
        const local = computeLocalFallbackPlans(
          routes,
          fromPlace,
          toPlace,
          livePositions,
          maxTransfers,
        );
        setItineraries(local);
        onSelectItinerary(local[0] ?? null);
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
        if (local.length === 0) {
          setError(err instanceof Error ? err.message : 'Unable to plan trip');
        }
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
    <div className="space-y-3.5">
      {/* Yango/Uber Dual Input Box */}
      <div className="relative rounded-2xl border border-[#E5E7EB] bg-[#F6F7F9] p-2.5 space-y-1.5">
        <div className="flex items-center gap-2.5 rounded-xl bg-white border border-[#E5E7EB] px-3 py-2">
          <span className="h-2.5 w-2.5 rounded-full bg-[#0F9D58] shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5C6472]">
              From
            </div>
            <input
              type="text"
              value={activeField === 'origin' ? originQuery : effectiveOrigin.label}
              onFocus={() => {
                setActiveField('origin');
                setOriginQuery('');
              }}
              onChange={(e) => setOriginQuery(e.target.value)}
              placeholder="Search Addis stop or terminal"
              className="w-full bg-transparent text-xs font-semibold text-[#111318] placeholder:text-[#8E96A4] focus:outline-none"
            />
          </div>
          {effectiveOrigin.id !== '__my_location__' && (
            <button
              type="button"
              onClick={() => {
                setOrigin(myLocationOption);
                if (destination) {
                  void runPlanSearch(myLocationOption, destination, allowTransfers ? 1 : 0);
                }
              }}
              className="text-[10px] font-bold text-[#1779C2] hover:underline shrink-0"
            >
              Use GPS
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5 rounded-xl bg-white border border-[#E5E7EB] px-3 py-2">
          <span className="h-2.5 w-2.5 rounded-sm bg-[#111318] shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5C6472]">
              Where to?
            </div>
            <input
              type="text"
              value={activeField === 'dest' ? destQuery : (destination?.label ?? '')}
              onFocus={() => {
                setActiveField('dest');
                setDestQuery('');
              }}
              onChange={(e) => {
                setActiveField('dest');
                setDestQuery(e.target.value);
              }}
              placeholder="Meskel Square, Megenagna, Bole, Merkato…"
              className="w-full bg-transparent text-xs font-semibold text-[#111318] placeholder:text-[#8E96A4] focus:outline-none"
            />
          </div>
          {destination && (
            <button
              type="button"
              onClick={() => {
                setDestination(null);
                setItineraries([]);
                setHasSearched(false);
                onSelectItinerary(null);
              }}
              className="p-1 text-[#5C6472] hover:text-[#111318]"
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
            title="Swap origin and destination"
            className="absolute right-4 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full border border-[#E5E7EB] bg-white text-[#111318] shadow-xs hover:bg-[#F6F7F9]"
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Autocomplete Suggestions Dropdown */}
      {activeField && (
        <div className="rounded-xl border border-[#E5E7EB] bg-white shadow-md divide-y divide-[#F0F2F5] max-h-56 overflow-y-auto thin-scroll">
          {activeField === 'origin' && (
            <button
              type="button"
              onClick={() => handlePickPlace(myLocationOption)}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-[#F6F7F9]"
            >
              <Navigation className="h-4 w-4 text-[#1779C2] shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-[#111318]">{myLocationOption.label}</div>
                <div className="text-[11px] text-[#5C6472]">{myLocationOption.sublabel}</div>
              </div>
            </button>
          )}
          {suggestions.map((place) => (
            <button
              key={place.id}
              type="button"
              onClick={() => handlePickPlace(place)}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-[#F6F7F9]"
            >
              <MapPin
                className={`h-4 w-4 shrink-0 ${
                  place.isTerminal ? 'text-[#D97706]' : 'text-[#5C6472]'
                }`}
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[#111318] truncate">{place.label}</div>
                <div className="text-[11px] text-[#5C6472] truncate">{place.sublabel}</div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Transfer Filter & Quick Hubs */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[#E5E7EB] bg-[#F6F7F9] p-0.5">
          <button
            type="button"
            onClick={() => {
              setAllowTransfers(true);
              if (destination) void runPlanSearch(effectiveOrigin, destination, 1);
            }}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              allowTransfers ? 'bg-white text-[#111318] shadow-xs' : 'text-[#5C6472]'
            }`}
          >
            Direct &amp; 1 Transfer
          </button>
          <button
            type="button"
            onClick={() => {
              setAllowTransfers(false);
              if (destination) void runPlanSearch(effectiveOrigin, destination, 0);
            }}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              !allowTransfers ? 'bg-white text-[#111318] shadow-xs' : 'text-[#5C6472]'
            }`}
          >
            Direct Only
          </button>
        </div>

        {destination && (
          <button
            type="button"
            onClick={() => void runPlanSearch(effectiveOrigin, destination, allowTransfers ? 1 : 0)}
            className="inline-flex items-center gap-1 rounded-lg bg-[#111318] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#2B313B]"
          >
            <Search className="h-3 w-3" />
            Refresh
          </button>
        )}
      </div>

      {/* Quick Addis Terminal Pills (when no destination yet) */}
      {!destination && !activeField && (
        <div className="space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
            Popular Addis Terminals
          </div>
          <div className="flex flex-wrap gap-1.5">
            {quickDestinations.map((term) => (
              <button
                key={term.id}
                type="button"
                onClick={() => {
                  const opt: PlaceOption = {
                    id: term.id,
                    label: term.name,
                    sublabel: `${term.routeCount} routes`,
                    lat: term.lat,
                    lng: term.lng,
                    isTerminal: true,
                    stopId: term.primaryStopId,
                  };
                  setDestination(opt);
                  void runPlanSearch(effectiveOrigin, opt, allowTransfers ? 1 : 0);
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E7EB] bg-white px-3 py-1.5 text-xs font-semibold text-[#111318] hover:border-[#111318] transition-colors"
              >
                <span className="h-2 w-2 rounded-xs bg-[#F5B800]" />
                {term.name.split('/')[0].replace(' Terminal', '').trim()}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Loading */}
      {loading && (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-[#E5E7EB] bg-white py-6 text-xs font-semibold text-[#5C6472]">
          <Loader2 className="h-4 w-4 animate-spin text-[#111318]" />
          Computing fastest Addis bus corridors…
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {/* Empty Search Result */}
      {!loading && hasSearched && itineraries.length === 0 && !error && (
        <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-4 text-center space-y-1">
          <div className="text-xs font-bold text-[#111318]">No direct or 1-transfer bus found</div>
          <p className="text-[11px] text-[#5C6472]">
            Try enabling 1-Transfer or picking a major hub like Megenagna, Piassa, or Mexico Square.
          </p>
        </div>
      )}

      {/* Ranked Trip Itineraries */}
      {!loading && itineraries.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
              Fastest Routes ({itineraries.length})
            </span>
            {itineraries[0]?.plannerSource === 'local-fallback' && (
              <span className="text-[10px] font-medium text-[#5C6472]">
                Offline graph preview
              </span>
            )}
          </div>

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
                className={`cursor-pointer rounded-2xl border p-3.5 transition-all ${
                  selected
                    ? 'border-[#111318] bg-white ring-2 ring-[#F5B800]/50 shadow-sm'
                    : 'border-[#E5E7EB] bg-white hover:border-[#9CA3AF]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {idx === 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-[#111318] px-2 py-0.5 text-[10px] font-bold text-[#F5B800]">
                        <Sparkles className="h-2.5 w-2.5" />
                        Fastest
                      </span>
                    )}
                    <span className="rounded-md bg-[#F6F7F9] border border-[#E5E7EB] px-2 py-0.5 text-[10px] font-bold text-[#111318]">
                      {it.transfers === 0 ? 'Direct' : `${it.transfers} Transfer`}
                    </span>
                    {busLegs.map((leg, bIdx) => {
                      const matched = routes.find(
                        (r) => leg.routeCode && routeCodesMatch(r.code, leg.routeCode),
                      );
                      const color = matched?.color ?? '#1779C2';
                      return (
                        <span
                          key={`${leg.routeCode}-${bIdx}`}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono-tabular text-[11px] font-bold text-white"
                          style={{ backgroundColor: color }}
                        >
                          <BusIcon className="h-3 w-3" />
                          {matched?.routeNumber ?? leg.routeCode}
                        </span>
                      );
                    })}
                  </div>

                  <div className="text-right shrink-0">
                    <div className="font-mono-tabular text-base font-extrabold text-[#111318]">
                      {it.totalDurationMinutes} min
                    </div>
                    <div className="text-[10px] font-medium text-[#5C6472]">
                      {formatDistance(it.totalDistanceMeters)}
                    </div>
                  </div>
                </div>

                {/* Step-by-step legs */}
                <div className="mt-3 space-y-2 border-t border-[#F0F2F5] pt-2.5">
                  {it.legs.map((leg, lIdx) => {
                    if (leg.type === 'WALK') {
                      if (leg.distanceMeters < 20) return null;
                      return (
                        <div
                          key={`walk-${lIdx}`}
                          className="flex items-center gap-2 text-[11px] text-[#5C6472]"
                        >
                          <Footprints className="h-3.5 w-3.5 shrink-0 text-[#111318]" />
                          <span>
                            Walk <strong className="text-[#111318]">{formatDistance(leg.distanceMeters)}</strong>{' '}
                            ({formatEta(leg.durationSeconds)})
                            {leg.toStop ? ` to ${leg.toStop.name}` : ''}
                          </span>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={`bus-${lIdx}`}
                        className="rounded-xl bg-[#F6F7F9] px-2.5 py-2 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-bold text-[#111318] truncate">
                            {leg.routeCode} · {leg.fromStop?.name} → {leg.toStop?.name}
                          </div>
                          {leg.routeCode && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onQuickSelectRoute(leg.routeCode as string);
                              }}
                              className="text-[10px] font-bold text-[#1779C2] hover:underline shrink-0"
                            >
                              Inspect Line
                            </button>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5C6472]">
                          <span>
                            {leg.intermediateStopsCount ?? 0} intermediate stops ·{' '}
                            <Clock className="inline h-3 w-3 -mt-0.5" />{' '}
                            {Math.max(1, Math.round(leg.durationSeconds / 60))} min ride
                          </span>
                          {leg.liveNextBus ? (
                            <span className="inline-flex items-center gap-1.5">
                              <span className="font-mono-tabular font-bold text-[#0F9D58]">
                                {leg.liveNextBus.plateNumber} in {leg.liveNextBus.etaMinutes}m
                              </span>
                              <TelemetryBadge source={leg.liveNextBus.source} compact />
                            </span>
                          ) : (
                            <span className="text-[10px] text-[#8E96A4]">Scheduled headway</span>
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
