import { useEffect, useMemo, useState } from 'react';
import { Bot, Loader2, Send, Sparkles, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { ADDIS_MESKEL_SQ, formatDistance, formatEta } from '../../lib/geo';
import type { AssistantResponse, BusDirection, BusRoute, Stop } from '../../types/transit';
import { TelemetryBadge } from '../common/BrandMark';

interface AssistantDrawerProps {
  routes: BusRoute[];
  selectedRoute: BusRoute | null;
  selectedDirection: BusDirection;
  selectedStop: Stop | null;
  userLocation: { lat: number; lng: number } | null;
  isAuthenticated: boolean;
  onRequireAuth: () => void;
  onClose: () => void;
}

const QUICK_PROMPTS = [
  'When is the next bus to my stop?',
  'How far away is the closest bus on route 56?',
  'Is any bus approaching Meskel Square right now?',
];

export function AssistantDrawer({
  routes,
  selectedRoute,
  selectedDirection,
  selectedStop,
  userLocation,
  isAuthenticated,
  onRequireAuth,
  onClose,
}: AssistantDrawerProps) {
  const defaultRoute =
    selectedRoute ??
    routes.find((r) => r.routeNumber === '56' || r.code === '56' || r.code === 'AB056') ??
    routes[0] ??
    null;

  const [routeCode, setRouteCode] = useState<string>(defaultRoute?.code ?? 'AB056');
  const [direction, setDirection] = useState<BusDirection>(selectedDirection);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<AssistantResponse | null>(null);

  useEffect(() => {
    if (selectedRoute?.code) {
      setRouteCode(selectedRoute.code);
    }
  }, [selectedRoute?.code]);

  useEffect(() => {
    setDirection(selectedDirection);
  }, [selectedDirection]);

  const selectableRoutes = useMemo(() => {
    const picked = new Map<string, BusRoute>();
    if (selectedRoute) picked.set(selectedRoute.code, selectedRoute);
    const r56 = routes.find((r) => r.routeNumber === '56' || r.code === 'AB056' || r.code === '56');
    if (r56) picked.set(r56.code, r56);
    for (const r of routes) {
      if (picked.size >= 80 && !r.code.startsWith('V-')) continue;
      if (!picked.has(r.code)) picked.set(r.code, r);
    }
    return [...picked.values()];
  }, [routes, selectedRoute]);

  const handleAsk = async (promptText?: string) => {
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }

    const q = (promptText ?? question).trim();
    if (q.length < 3) {
      setError('Ask a question of at least 3 characters.');
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const isUuid = (val?: string) =>
        Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

      const res = await api.askAssistant({
        routeCode,
        direction,
        question: q,
        stopId: isUuid(selectedStop?.id) ? selectedStop?.id : undefined,
        lat: selectedStop?.lat ?? userLocation?.lat ?? ADDIS_MESKEL_SQ.lat,
        lng: selectedStop?.lng ?? userLocation?.lng ?? ADDIS_MESKEL_SQ.lng,
      });
      setResponse(res);
      if (promptText) setQuestion(promptText);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Transit assistant could not reach server.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[1250] flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-4">
      <div className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl bg-white border border-[#E5E7EB] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5E7EB]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#111318] text-[#F5B800]">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold text-[#111318]">
                Addis Transit Assistant
              </h2>
              <p className="text-[11px] text-[#5C6472]">
                Grounded strictly in live bus telemetry &amp; timetable facts
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#F6F7F9] text-[#111318] hover:bg-[#E5E7EB]"
            aria-label="Close assistant"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto thin-scroll">
          {!isAuthenticated && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              <span>Sign in to ask the live Transit Assistant.</span>
              <button
                type="button"
                onClick={onRequireAuth}
                className="shrink-0 rounded-lg bg-[#111318] px-3 py-1.5 text-[11px] font-bold text-white"
              >
                Sign In
              </button>
            </div>
          )}

          {/* Context Selectors */}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-[#5C6472] mb-1">
                Bus Line
              </label>
              <select
                value={routeCode}
                onChange={(e) => setRouteCode(e.target.value)}
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-xs font-semibold text-[#111318] focus:border-[#111318] focus:bg-white focus:outline-none"
              >
                {selectableRoutes.map((r) => (
                  <option key={r.id} value={r.code}>
                    {r.routeNumber} ({r.code}) · {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-[#5C6472] mb-1">
                Direction
              </label>
              <select
                value={direction}
                onChange={(e) => setDirection(e.target.value as BusDirection)}
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-xs font-semibold text-[#111318] focus:border-[#111318] focus:bg-white focus:outline-none"
              >
                <option value="outbound">Outbound</option>
                <option value="inbound">Inbound</option>
              </select>
            </div>
          </div>

          {/* Quick Suggestion Chips */}
          <div className="flex flex-wrap gap-1.5">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => void handleAsk(q)}
                className="rounded-full border border-[#E5E7EB] bg-[#F6F7F9] hover:border-[#111318] hover:bg-white px-3 py-1.5 text-[11px] font-medium text-[#111318] transition-colors text-left"
              >
                {q}
              </button>
            ))}
          </div>

          {/* Input Box */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAsk();
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about next bus ETA or stop…"
              className="flex-1 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3.5 py-2.5 text-xs font-medium text-[#111318] placeholder:text-[#8E96A4] focus:border-[#111318] focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading}
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#F5B800] hover:bg-[#E5AC00] text-[#111318] disabled:opacity-60 shrink-0"
              aria-label="Send question"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </form>

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          {/* Grounded Answer Card */}
          {response && (
            <div className="rounded-2xl border border-[#E5E7EB] bg-[#F6F7F9] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#111318]">
                  <Sparkles className="h-3.5 w-3.5 text-[#D97706]" />
                  Live Response
                </span>
                <span className="rounded-md border border-[#E5E7EB] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#5C6472]">
                  {response.source === 'ai' ? 'AI Verified' : 'Live Timetable Fallback'}
                </span>
              </div>

              <p className="text-sm font-medium leading-relaxed text-[#111318]">
                {response.answer}
              </p>

              {response.data.buses.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-[#E5E7EB]">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#5C6472]">
                    Verified Bus Facts · {response.data.stop.name}
                  </div>
                  {response.data.buses.slice(0, 3).map((b) => (
                    <div
                      key={b.busId}
                      className="flex items-center justify-between rounded-xl bg-white border border-[#E5E7EB] px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono-tabular font-bold text-[#111318]">
                          {b.plateNumber}
                        </span>
                        {b.source && <TelemetryBadge source={b.source} compact />}
                        {b.etaModel === 'ml' && (
                          <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold text-emerald-800">
                            ML ETA
                          </span>
                        )}
                        {b.etaModel === 'ewma' && (
                          <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold text-amber-800">
                            EWMA
                          </span>
                        )}
                      </div>
                      <div className="font-mono-tabular font-bold text-[#0F9D58]">
                        {formatEta(
                          b.etaModel === 'ml'
                            ? (b.mlEtaSeconds ??
                              (b.mlEtaMinutes !== undefined ? b.mlEtaMinutes * 60 : b.etaSeconds))
                            : (b.etaSeconds ?? b.etaMinutes * 60),
                        )}{' '}
                        · {formatDistance(b.distanceMeters)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
