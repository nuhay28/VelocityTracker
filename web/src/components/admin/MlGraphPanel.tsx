import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  GitBranch,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { formatDistance, haversineMeters } from '../../lib/geo';
import type {
  AddisRawStop,
  AddisTerminal,
  BusOperator,
  BusRoute,
  CongestionLevel,
  CorridorSegmentSummary,
  GraphStatsResponse,
  MlHeatmapResponse,
  MlHeatmapSlot,
  MlStatusResponse,
} from '../../types/transit';

interface MlGraphPanelProps {
  section: 'analytics' | 'routes';
  allStops: AddisRawStop[];
  terminals: AddisTerminal[];
  routes: BusRoute[];
  onRefreshData: () => Promise<void>;
}

interface CanonicalStopOption {
  id: string;
  name: string;
  lat: number;
  lng: number;
  corridor: string;
  isTerminal: boolean;
  routeCount: number;
}

const CONGESTION_BAR_CLASS: Record<CongestionLevel, string> = {
  free: 'bg-emerald-500 hover:bg-emerald-600',
  moderate: 'bg-amber-400 hover:bg-amber-500',
  heavy: 'bg-orange-500 hover:bg-orange-600',
  severe: 'bg-rose-600 hover:bg-rose-700',
};

const CONGESTION_PILL_CLASS: Record<CongestionLevel, string> = {
  free: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  moderate: 'bg-amber-50 text-amber-800 border-amber-200',
  heavy: 'bg-orange-50 text-orange-800 border-orange-200',
  severe: 'bg-rose-50 text-rose-800 border-rose-200',
};

export function MlGraphPanel({
  section,
  allStops,
  terminals,
  routes,
  onRefreshData,
}: MlGraphPanelProps) {
  const [graphStats, setGraphStats] = useState<GraphStatsResponse | null>(null);
  const [segments, setSegments] = useState<CorridorSegmentSummary[]>([]);
  const [mlStatus, setMlStatus] = useState<MlStatusResponse | null>(null);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string>('');
  const [heatmap, setHeatmap] = useState<MlHeatmapResponse | null>(null);
  const [hoveredSlot, setHoveredSlot] = useState<MlHeatmapSlot | null>(null);

  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingHeatmap, setLoadingHeatmap] = useState(false);
  const [retraining, setRetraining] = useState(false);
  const [replaying, setReplaying] = useState(false);

  const [panelMessage, setPanelMessage] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  // Route Composer State
  const [stopQuery, setStopQuery] = useState('');
  const [stopFilterMode, setStopFilterMode] = useState<'all' | 'terminals'>('all');
  const [selectedStops, setSelectedStops] = useState<CanonicalStopOption[]>([]);
  const [routeCode, setRouteCode] = useState('');
  const [routeName, setRouteName] = useState('');
  const [operator, setOperator] = useState<BusOperator>('Velocity Express');
  const [headwayMinutes, setHeadwayMinutes] = useState('12');
  const [composing, setComposing] = useState(false);
  const [composeResultMsg, setComposeResultMsg] = useState<string | null>(null);

  const loadMlAndGraph = useCallback(async () => {
    setLoadingInitial(true);
    setPanelError(null);
    const [statsRes, segsRes, mlRes] = await Promise.allSettled([
      api.getGraphStats(),
      api.getGraphSegments(),
      section === 'analytics' ? api.getMlStatus() : Promise.resolve(null),
    ]);

    if (statsRes.status === 'fulfilled') {
      setGraphStats(statsRes.value);
    }

    let nextSegments: CorridorSegmentSummary[] = [];
    if (segsRes.status === 'fulfilled') {
      nextSegments = [...segsRes.value].sort((a, b) => b.routeCount - a.routeCount);
      setSegments(nextSegments);
    } else if (statsRes.status === 'fulfilled') {
      nextSegments = statsRes.value.topSharedSegments;
      setSegments(nextSegments);
    }

    if (mlRes.status === 'fulfilled' && mlRes.value) {
      setMlStatus(mlRes.value);
    } else if (section === 'analytics') {
      setPanelError('ML status endpoint unavailable — verify backend ML module is running.');
    }
    if (
      section === 'routes' &&
      statsRes.status === 'rejected' &&
      segsRes.status === 'rejected'
    ) {
      setPanelError('Canonical route graph is unavailable. Check the API connection and try again.');
    }

    setSelectedSegmentId((prev) => {
      if (prev && nextSegments.some((s) => s.id === prev)) return prev;
      const preferred =
        nextSegments.find((s) => s.routeCount >= 2) ??
        (statsRes.status === 'fulfilled' ? statsRes.value.topSharedSegments[0] : undefined) ??
        nextSegments[0];
      return preferred?.id ?? '';
    });

    setLoadingInitial(false);
  }, [section]);

  useEffect(() => {
    void loadMlAndGraph();
  }, [loadMlAndGraph]);

  const loadHeatmapForSegment = useCallback(async (segId: string) => {
    if (!segId) {
      setHeatmap(null);
      return;
    }
    setLoadingHeatmap(true);
    try {
      const data = await api.getMlHeatmap(segId);
      setHeatmap(data);
      const peakSlot =
        data.slots24h.find((s) => s.hour === 8) ??
        data.slots24h.find((s) => s.congestion === 'severe' || s.congestion === 'heavy') ??
        data.slots24h[0] ??
        null;
      setHoveredSlot(peakSlot);
    } catch {
      setHeatmap(null);
    } finally {
      setLoadingHeatmap(false);
    }
  }, []);

  useEffect(() => {
    if (section === 'analytics' && selectedSegmentId) {
      void loadHeatmapForSegment(selectedSegmentId);
    } else if (section !== 'analytics') {
      setHeatmap(null);
    }
  }, [section, selectedSegmentId, loadHeatmapForSegment]);

  const handleRetrain = async () => {
    setRetraining(true);
    setPanelError(null);
    setPanelMessage(null);
    try {
      const updated = await api.retrainMl();
      if (updated) {
        setMlStatus(updated);
      }
      await loadMlAndGraph();
      if (selectedSegmentId) await loadHeatmapForSegment(selectedSegmentId);
      setPanelMessage('ML model retrain & validation completed.');
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.message : 'ML retrain failed.');
    } finally {
      setRetraining(false);
    }
  };

  const handleReplayWeek = async () => {
    setReplaying(true);
    setPanelError(null);
    setPanelMessage(null);
    try {
      const res = await api.replayMlWeek();
      if (res.status) {
        setMlStatus(res.status);
      }
      await loadMlAndGraph();
      if (selectedSegmentId) await loadHeatmapForSegment(selectedSegmentId);
      setPanelMessage(res.message ?? '7-day Addis rush-hour replay ingested and learned.');
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.message : '7-day replay failed.');
    } finally {
      setReplaying(false);
    }
  };

  // Build deduplicated canonical stop catalog
  const canonicalStops = useMemo<CanonicalStopOption[]>(() => {
    const map = new Map<string, CanonicalStopOption>();

    for (const s of allStops) {
      map.set(s.id, {
        id: s.id,
        name: s.name,
        lat: s.lat,
        lng: s.lng,
        corridor: s.corridor || 'Addis Corridor',
        isTerminal: s.isTerminal,
        routeCount: s.routesServing?.length ?? 0,
      });
    }

    for (const t of terminals) {
      const existing = map.get(t.primaryStopId);
      if (existing) {
        existing.isTerminal = true;
        existing.routeCount = Math.max(existing.routeCount, t.routeCount);
      } else {
        map.set(t.primaryStopId, {
          id: t.primaryStopId,
          name: t.name,
          lat: t.lat,
          lng: t.lng,
          corridor: t.corridor,
          isTerminal: true,
          routeCount: t.routeCount,
        });
      }
    }

    for (const r of routes) {
      for (const st of r.stops) {
        if (!map.has(st.id)) {
          map.set(st.id, {
            id: st.id,
            name: st.name,
            lat: st.lat,
            lng: st.lng,
            corridor: st.corridor || r.name,
            isTerminal: Boolean(st.isTerminal),
            routeCount: 1,
          });
        }
      }
    }

    return [...map.values()].sort((a, b) => {
      if (a.isTerminal !== b.isTerminal) return a.isTerminal ? -1 : 1;
      if (a.routeCount !== b.routeCount) return b.routeCount - a.routeCount;
      return a.name.localeCompare(b.name);
    });
  }, [allStops, terminals, routes]);

  const filteredStopOptions = useMemo(() => {
    const q = stopQuery.trim().toLowerCase();
    return canonicalStops
      .filter((st) => {
        if (stopFilterMode === 'terminals' && !st.isTerminal) return false;
        if (!q) return true;
        return (
          st.name.toLowerCase().includes(q) ||
          st.id.toLowerCase().includes(q) ||
          st.corridor.toLowerCase().includes(q)
        );
      })
      .slice(0, 60);
  }, [canonicalStops, stopQuery, stopFilterMode]);

  // Index canonical segments by fromStopId->toStopId for O(1) reuse preview
  const segmentPairMap = useMemo(() => {
    const map = new Map<string, CorridorSegmentSummary>();
    for (const seg of segments) {
      map.set(`${seg.fromStopId}::${seg.toStopId}`, seg);
    }
    return map;
  }, [segments]);

  const composerLinks = useMemo(() => {
    const links: Array<{
      from: CanonicalStopOption;
      to: CanonicalStopOption;
      existingSegment: CorridorSegmentSummary | null;
      approxDistM: number;
    }> = [];

    for (let i = 0; i < selectedStops.length - 1; i += 1) {
      const from = selectedStops[i];
      const to = selectedStops[i + 1];
      const existingSegment = segmentPairMap.get(`${from.id}::${to.id}`) ?? null;
      links.push({
        from,
        to,
        existingSegment,
        approxDistM: existingSegment?.distanceMeters ?? Math.round(haversineMeters(from, to)),
      });
    }
    return links;
  }, [selectedStops, segmentPairMap]);

  const reusedCount = useMemo(
    () => composerLinks.filter((l) => l.existingSegment !== null).length,
    [composerLinks],
  );
  const newLinkCount = composerLinks.length - reusedCount;

  const handleAddStop = (stop: CanonicalStopOption) => {
    const last = selectedStops[selectedStops.length - 1];
    if (last && last.id === stop.id) return;
    setSelectedStops((prev) => [...prev, stop]);
    setComposeResultMsg(null);
  };

  const handleMoveStop = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= selectedStops.length) return;
    setSelectedStops((prev) => {
      const copy = [...prev];
      const tmp = copy[idx];
      copy[idx] = copy[nextIdx];
      copy[nextIdx] = tmp;
      return copy;
    });
  };

  const handleComposeRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedStops.length < 2) {
      setPanelError('Select at least 2 canonical stops in sequence.');
      return;
    }
    setComposing(true);
    setPanelError(null);
    setComposeResultMsg(null);

    try {
      const parsedHeadway = Number.parseInt(headwayMinutes, 10);
      const res = await api.composeRoute({
        code: routeCode.trim().toUpperCase(),
        name: routeName.trim(),
        operator,
        headwayMinutes:
          Number.isFinite(parsedHeadway) && parsedHeadway >= 2 && parsedHeadway <= 120
            ? parsedHeadway
            : undefined,
        orderedStopIds: selectedStops.map((s) => s.id),
      });

      setComposeResultMsg(
        `Published ${res.route.code} (${res.route.name}) · Reused ${res.reusedSegmentsCount} shared segments, created ${res.newSegmentsCount} new links.`,
      );
      setRouteCode('');
      setRouteName('');
      setSelectedStops([]);
      await Promise.all([onRefreshData(), loadMlAndGraph()]);
    } catch (err) {
      setPanelError(err instanceof ApiError ? err.message : 'Failed to compose canonical route.');
    } finally {
      setComposing(false);
    }
  };

  const maxSlotSeconds = useMemo(() => {
    if (!heatmap || heatmap.slots24h.length === 0) return 120;
    return Math.max(
      60,
      ...heatmap.slots24h.map((s) => Math.max(s.mlSeconds, s.ewmaSeconds)),
    );
  }, [heatmap]);

  const peakSample = mlStatus?.peakVsMiddaySample;
  const activeRun = mlStatus?.model;
  const sharedCount =
    mlStatus?.sharedSegmentsCount || graphStats?.sharedMultiRouteSegments || 0;

  return (
    <div className="space-y-4">
      {panelMessage && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            {panelMessage}
          </span>
        </div>
      )}

      {panelError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
          {panelError}
        </div>
      )}

      {section === 'analytics' && (
      <>
      {/* SECTION 1: ML ETA INTELLIGENCE & CONGESTION HEATMAP */}
      <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-[#0F172A] px-2.5 py-0.5 font-mono-tabular text-[10px] font-bold text-[#38BDF8]">
                ML ETA
              </span>
              {activeRun && (
                <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono-tabular text-[10px] font-bold text-emerald-800">
                  Active {activeRun.version}
                </span>
              )}
            </div>
            <h2 className="font-display text-base font-extrabold text-[#111318] mt-1">
              ML ETA Intelligence &amp; 24-Hour Corridor Congestion
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={replaying}
              onClick={() => void handleReplayWeek()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] hover:border-[#111318] hover:bg-white px-3.5 py-2 text-xs font-bold text-[#111318] disabled:opacity-60 transition-colors"
            >
              {replaying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5 text-[#D97706]" />
              )}
              Replay 7-Day Rush Week
            </button>

            <button
              type="button"
              disabled={retraining}
              onClick={() => void handleRetrain()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#111318] hover:bg-[#2B313B] px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60 transition-colors"
            >
              {retraining ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#22D3EE]" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-[#22D3EE]" />
              )}
              Retrain ML
            </button>
          </div>
        </div>

        {/* 4-KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Recorded Stop Observations
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-[#111318] mt-1">
              {loadingInitial && !mlStatus ? '…' : (mlStatus?.observationCount ?? 0).toLocaleString()}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Active Model MAE (sec)
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-emerald-700 mt-1">
              {activeRun ? `${activeRun.maeSeconds.toFixed(2)}s` : '—'}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Model RMSE (sec)
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-[#111318] mt-1">
              {activeRun ? `${activeRun.rmseSeconds.toFixed(2)}s` : '—'}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
              Shared Corridor Segments
            </div>
            <div className="font-mono-tabular text-xl font-extrabold text-[#1779C2] mt-1">
              {sharedCount.toLocaleString()}
            </div>
          </div>
        </div>

        {/* Peak vs Midday Proof Banner */}
        {peakSample && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-[#0F172A] px-4 py-3 text-white">
            <div className="flex items-start sm:items-center gap-3">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg vt-gradient text-white shrink-0">
                <TrendingUp className="h-4 w-4" />
              </span>
              <div>
                <div className="text-xs font-bold text-[#38BDF8]">
                  {peakSample.peakTimeLabel} vs {peakSample.middayTimeLabel}:{' '}
                  <span className="font-mono-tabular">
                    {peakSample.slowerPct >= 0 ? `+${peakSample.slowerPct}%` : `${peakSample.slowerPct}%`} slower
                  </span>
                </div>
                <div className="text-[11px] text-[#D1D5DB]">
                  {peakSample.segmentLabel ??
                    (peakSample.fromStopName && peakSample.toStopName
                      ? `${peakSample.fromStopName} → ${peakSample.toStopName}`
                      : 'Learned corridor traversal comparison')}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 font-mono-tabular text-xs shrink-0">
              <span className="rounded-md bg-rose-500/20 border border-rose-400/40 px-2.5 py-1 font-bold text-rose-200">
                Peak {peakSample.peakDurationSeconds}s
              </span>
              <span className="text-[#8E96A4]">vs</span>
              <span className="rounded-md bg-emerald-500/20 border border-emerald-400/40 px-2.5 py-1 font-bold text-emerald-200">
                Midday {peakSample.middayDurationSeconds}s
              </span>
            </div>
          </div>
        )}

        {/* 24-Hour Segment Congestion Heatmap */}
        <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3.5 space-y-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-[#111318]" />
              <span className="text-xs font-bold text-[#111318]">
                24-Hour Segment Congestion Heatmap
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedSegmentId}
                onChange={(e) => setSelectedSegmentId(e.target.value)}
                className="max-w-full sm:max-w-[340px] rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#111318] focus:border-[#111318] focus:outline-none"
              >
                {segments.length === 0 && <option value="">No shared segments available</option>}
                {segments.slice(0, 80).map((seg) => (
                  <option key={seg.id} value={seg.id}>
                    {seg.fromStopName} → {seg.toStopName} ({seg.routeCount} routes ·{' '}
                    {Math.round(seg.distanceMeters)}m)
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-2 text-[10px] font-semibold text-[#5C6472]">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-[#0F9D58]" /> Free
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-amber-400" /> Moderate
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-[#EA580C]" /> Heavy
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-[#E11D48]" /> Severe
                </span>
              </div>
            </div>
          </div>

          {heatmap?.segment && heatmap.segment.routeCodes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
              <span className="font-bold text-[#5C6472]">Shared by routes:</span>
              {heatmap.segment.routeCodes.slice(0, 12).map((code) => (
                <span
                  key={code}
                  className="rounded border border-[#E5E7EB] bg-white px-1.5 py-0.5 font-mono-tabular font-bold text-[#111318]"
                >
                  {code}
                </span>
              ))}
            </div>
          )}

          {loadingHeatmap ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#5C6472]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading 24h segment travel profile…
            </div>
          ) : !heatmap || heatmap.slots24h.length === 0 ? (
            <div className="rounded-lg border border-[#E5E7EB] bg-white py-6 text-center text-xs text-[#5C6472]">
              Select a shared corridor segment or run 7-day replay to inspect hourly predictions.
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* 24-Hour Interactive Bar Strip */}
              <div className="rounded-xl border border-[#E5E7EB] bg-white p-3">
                <div className="grid grid-cols-12 sm:grid-cols-24 gap-1 items-end h-28">
                  {heatmap.slots24h.map((slot) => {
                    const heightPct = Math.max(
                      16,
                      Math.round((slot.mlSeconds / maxSlotSeconds) * 100),
                    );
                    const active = hoveredSlot?.hour === slot.hour;
                    return (
                      <button
                        key={slot.hour}
                        type="button"
                        onMouseEnter={() => setHoveredSlot(slot)}
                        onFocus={() => setHoveredSlot(slot)}
                        onClick={() => setHoveredSlot(slot)}
                        title={`${slot.label} · ML: ${Math.round(slot.mlSeconds)}s vs EWMA: ${Math.round(slot.ewmaSeconds)}s (${slot.congestion})`}
                        className="group flex flex-col items-center justify-end h-full gap-1 focus:outline-none"
                      >
                        <div className="w-full flex-1 flex items-end">
                          <div
                            className={`w-full rounded-t-sm transition-all ${CONGESTION_BAR_CLASS[slot.congestion]} ${
                              active ? 'ring-2 ring-[#111318] ring-offset-1' : ''
                            }`}
                            style={{ height: `${heightPct}%` }}
                          />
                        </div>
                        <span
                          className={`font-mono-tabular text-[9px] leading-none ${
                            active ? 'font-extrabold text-[#111318]' : 'text-[#8E96A4]'
                          }`}
                        >
                          {String(slot.hour).padStart(2, '0')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Hover/Focus Inspector Bar */}
              {hoveredSlot && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E7EB] bg-white px-3 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono-tabular font-extrabold text-[#111318]">
                      {hoveredSlot.label}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${CONGESTION_PILL_CLASS[hoveredSlot.congestion]}`}
                    >
                      {hoveredSlot.congestion}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 font-mono-tabular text-xs">
                    <span className="text-[#5C6472]">
                      EWMA Baseline: <strong className="text-[#111318]">{Math.round(hoveredSlot.ewmaSeconds)}s</strong>
                    </span>
                    <span className="text-[#5C6472]">
                      ML Predicted:{' '}
                      <strong className="text-[#0F9D58]">{Math.round(hoveredSlot.mlSeconds)}s</strong>
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Model Run Registry Table */}
        <div className="rounded-xl border border-[#E5E7EB] overflow-hidden">
          <div className="bg-[#F6F7F9] px-3.5 py-2 border-b border-[#E5E7EB] flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
              Model Validation Run Registry
            </span>
            <span className="font-mono-tabular text-[11px] font-semibold text-[#5C6472]">
              {mlStatus?.history.length ?? 0} runs
            </span>
          </div>

          {!mlStatus || mlStatus.history.length === 0 ? (
            <div className="p-4 text-center text-xs text-[#5C6472]">
              No validation runs recorded yet. Replay a rush-hour week and trigger retrain above.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-white text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
                    <th className="py-2 px-3">Version</th>
                    <th className="py-2 px-3">MAE (s)</th>
                    <th className="py-2 px-3">RMSE (s)</th>
                    <th className="py-2 px-3">MAPE (%)</th>
                    <th className="py-2 px-3">Samples</th>
                    <th className="py-2 px-3">Gate Status</th>
                    <th className="py-2 px-3">Trained</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0F2F5] text-xs">
                  {mlStatus.history.map((run, idx) => (
                    <tr key={`${run.version}-${idx}`} className="hover:bg-[#F9FAFB]">
                      <td className="py-2 px-3 font-mono-tabular font-bold text-[#111318]">
                        {run.version}
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-[#111318]">
                        {run.maeSeconds.toFixed(1)}s
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-[#111318]">
                        {run.rmseSeconds.toFixed(1)}s
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-[#5C6472]">
                        {run.mapePct.toFixed(1)}%
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-[#5C6472]">
                        {run.sampleCount !== undefined ? run.sampleCount.toLocaleString() : '—'}
                      </td>
                      <td className="py-2 px-3">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                            run.promoted
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border-rose-200 bg-rose-50 text-rose-700'
                          }`}
                        >
                          {run.promoted ? 'Promoted' : 'Rejected'}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-[11px] text-[#5C6472]">
                        {new Date(run.trainedAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      </>
      )}

      {section === 'routes' && (
      <>
      {/* SECTION 2: SHARED CANONICAL ROUTE COMPOSER */}
      <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-[#0F172A] px-2.5 py-0.5 font-mono-tabular text-[10px] font-bold text-[#38BDF8]">
                CANONICAL GRAPH
              </span>
              {graphStats && (
                <span className="text-xs font-medium text-[#5C6472]">
                  {graphStats.totalStops.toLocaleString()} stops ·{' '}
                  {graphStats.totalSegments.toLocaleString()} directed links ·{' '}
                  {graphStats.sharedMultiRouteSegments.toLocaleString()} shared
                </span>
              )}
            </div>
            <h2 className="font-display text-base font-extrabold text-[#111318] mt-1">
              Shared Canonical Route Composer
            </h2>
          </div>

          {selectedStops.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSelectedStops([]);
                setComposeResultMsg(null);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] bg-[#F6F7F9] px-2.5 py-1.5 text-xs font-bold text-[#111318] hover:bg-rose-50 hover:text-rose-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Clear Sequence
            </button>
          )}
        </div>

        {composeResultMsg && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900">
            <Sparkles className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>{composeResultMsg}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Canonical Stop Search */}
          <div className="lg:col-span-5 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#111318]">
                1. Pick Canonical Stops in Order
              </span>
              <div className="inline-flex rounded-lg border border-[#E5E7EB] bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setStopFilterMode('all')}
                  className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                    stopFilterMode === 'all' ? 'bg-[#111318] text-white' : 'text-[#5C6472]'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setStopFilterMode('terminals')}
                  className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                    stopFilterMode === 'terminals' ? 'bg-[#111318] text-white' : 'text-[#5C6472]'
                  }`}
                >
                  Terminals
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#5C6472]" />
              <input
                type="text"
                value={stopQuery}
                onChange={(e) => setStopQuery(e.target.value)}
                placeholder="Search Ayertena, Meskel Square, 4 Kilo…"
                className="w-full rounded-xl border border-[#E5E7EB] bg-white pl-8 pr-3 py-2 text-xs font-medium text-[#111318] focus:border-[#111318] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5 max-h-[340px] overflow-y-auto thin-scroll pr-1">
              {filteredStopOptions.map((st) => {
                const isLast = selectedStops[selectedStops.length - 1]?.id === st.id;
                return (
                  <div
                    key={st.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {st.isTerminal && (
                          <span className="h-2 w-2 rounded-xs bg-[#2563EB] shrink-0" />
                        )}
                        <span className="text-xs font-bold text-[#111318] truncate">{st.name}</span>
                      </div>
                      <div className="text-[10px] text-[#5C6472] truncate">
                        {st.routeCount} routes · <span className="font-mono-tabular">{st.id}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isLast}
                      onClick={() => handleAddStop(st)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#111318] hover:bg-[#2B313B] disabled:opacity-40 px-2.5 py-1.5 text-[11px] font-bold text-white shrink-0"
                    >
                      <Plus className="h-3 w-3" />
                      Add
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Sequence + Segment Reuse Preview + Publish Form */}
          <form
            onSubmit={(e) => void handleComposeRoute(e)}
            className="lg:col-span-7 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3.5 space-y-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#111318]">
                2. Route Metadata &amp; Segment Reuse Preview
              </span>
              {composerLinks.length > 0 && (
                <div className="flex items-center gap-1.5 text-[11px] font-bold">
                  <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-emerald-800">
                    {reusedCount} reused
                  </span>
                  <span className="rounded-md bg-slate-200 px-2 py-0.5 text-slate-800">
                    {newLinkCount} new
                  </span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="text"
                required
                value={routeCode}
                onChange={(e) => setRouteCode(e.target.value)}
                placeholder="Code (EXP-2)"
                className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 font-mono-tabular text-xs font-bold text-[#111318]"
              />
              <input
                type="text"
                required
                value={routeName}
                onChange={(e) => setRouteName(e.target.value)}
                placeholder="Route Name (Ayertena ↔ Bole)"
                className="sm:col-span-2 rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-xs font-semibold text-[#111318]"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={operator}
                  onChange={(e) => setOperator(e.target.value as BusOperator)}
                  className="rounded-xl border border-[#E5E7EB] bg-white px-2 py-2 text-[11px] font-bold text-[#111318]"
                >
                  <option value="Velocity Express">Velocity Express</option>
                </select>
                <input
                  type="number"
                  min={2}
                  max={120}
                  value={headwayMinutes}
                  onChange={(e) => setHeadwayMinutes(e.target.value)}
                  placeholder="Min"
                  title="Headway in minutes"
                  className="rounded-xl border border-[#E5E7EB] bg-white px-2.5 py-2 font-mono-tabular text-xs font-bold text-[#111318]"
                />
              </div>
            </div>

            {/* Ordered Stops + Adjacent Segment Reuse Connectors */}
            {selectedStops.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#C5CAD3] bg-white p-6 text-center space-y-1">
                <GitBranch className="h-5 w-5 text-[#5C6472] mx-auto" />
                <div className="text-xs font-bold text-[#111318]">
                  Build a corridor from existing Addis stops
                </div>
                <p className="text-[11px] text-[#5C6472]">
                  Add stops from the left picker. Adjacent pairs that match existing{' '}
                  <span className="font-mono-tabular">corridor_segments</span> automatically inherit
                  learned Day-1 ML travel speeds.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[260px] overflow-y-auto thin-scroll pr-1">
                {selectedStops.map((stop, idx) => {
                  const link = idx < composerLinks.length ? composerLinks[idx] : null;
                  return (
                    <div key={`${stop.id}-${idx}`} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 py-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#111318] font-mono-tabular text-[10px] font-bold text-white shrink-0">
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-[#111318] truncate">
                              {stop.name}
                            </div>
                            <div className="font-mono-tabular text-[10px] text-[#5C6472] truncate">
                              {stop.id}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveStop(idx, -1)}
                            className="p-1 rounded-md border border-[#E5E7EB] text-[#5C6472] hover:text-[#111318] disabled:opacity-30"
                            aria-label="Move stop up"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === selectedStops.length - 1}
                            onClick={() => handleMoveStop(idx, 1)}
                            className="p-1 rounded-md border border-[#E5E7EB] text-[#5C6472] hover:text-[#111318] disabled:opacity-30"
                            aria-label="Move stop down"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedStops((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="p-1 rounded-md border border-[#E5E7EB] text-rose-600 hover:bg-rose-50"
                            aria-label="Remove stop"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      {link && (
                        <div className="ml-4 pl-3 border-l-2 border-[#D1D5DB] py-0.5 flex flex-wrap items-center gap-2 text-[11px]">
                          {link.existingSegment ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">
                              <Layers className="h-3 w-3" />
                              Reuses segment ({link.existingSegment.routeCount} routes ·{' '}
                              {formatDistance(link.approxDistM)}) · Inherits ML speeds
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-600">
                              <Activity className="h-3 w-3" />
                              New canonical link (~{formatDistance(link.approxDistM)})
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="submit"
              disabled={composing || selectedStops.length < 2}
              className="w-full flex items-center justify-center gap-2 rounded-xl vt-gradient vt-gradient-hover disabled:opacity-50 py-2.5 text-xs font-bold text-white transition-all"
            >
              {composing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Composing Canonical Route…
                </>
              ) : (
                <>
                  <GitBranch className="h-4 w-4" />
                  Compose &amp; Publish Route ({selectedStops.length} stops)
                </>
              )}
            </button>
          </form>
        </div>
      </div>
      </>
      )}
    </div>
  );
}
