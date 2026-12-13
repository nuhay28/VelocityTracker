import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Loader2, Trash2, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { Bus, ReportItem, ReportType } from '../../types/transit';

interface ReportIssueModalProps {
  buses: Bus[];
  initialBusId?: string | null;
  isAuthenticated: boolean;
  onRequireAuth: () => void;
  onClose: () => void;
}

const REPORT_CATEGORIES: Array<{ type: ReportType; label: string }> = [
  { type: 'delay', label: 'Heavy Delay' },
  { type: 'overcrowded', label: 'Overcrowded' },
  { type: 'breakdown', label: 'Breakdown' },
  { type: 'other', label: 'Other Issue' },
];

export function ReportIssueModal({
  buses,
  initialBusId,
  isAuthenticated,
  onRequireAuth,
  onClose,
}: ReportIssueModalProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busId, setBusId] = useState<string>(initialBusId ?? buses[0]?.id ?? '');
  const [type, setType] = useState<ReportType>('delay');
  const [description, setDescription] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<ReportItem | null>(null);
  const [myReports, setMyReports] = useState<ReportItem[]>([]);

  useEffect(() => {
    if (!busId && buses[0]?.id) setBusId(buses[0].id);
  }, [buses, busId]);

  useEffect(() => {
    if (!isAuthenticated) return;
    api
      .listMyReports()
      .then(setMyReports)
      .catch(() => {
        /* ignore initial history load error */
      });
  }, [isAuthenticated]);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) {
      setError('Only JPEG, PNG, or WebP images are supported.');
      return;
    }
    if (f.size > 4 * 1024 * 1024) {
      setError('Photo size must be under 4 MB.');
      return;
    }
    setError(null);
    setFile(f);
    setPreviewUrl(URL.createObjectURL(f));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }
    if (!busId) {
      setError('Select the bus involved.');
      return;
    }
    if (description.trim().length < 5) {
      setError('Please describe the issue (at least 5 characters).');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const created = await api.submitReport({
        busId,
        type,
        description: description.trim(),
        file,
      });
      setSubmitted(created);
      setMyReports((prev) => [created, ...prev]);
      setDescription('');
      setFile(null);
      setPreviewUrl(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to submit report');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[1250] flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-4">
      <div className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl bg-white border border-[#E5E7EB] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5E7EB]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-50 text-rose-600 border border-rose-200">
              <AlertTriangle className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold text-[#111318]">Report Bus Issue</h2>
              <p className="text-[11px] text-[#5C6472]">
                Send incident details &amp; optional photo to dispatch
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#F6F7F9] text-[#111318] hover:bg-[#E5E7EB]"
            aria-label="Close report dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto thin-scroll">
          {!isAuthenticated && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              <span>Sign in to submit an incident report with photo evidence.</span>
              <button
                type="button"
                onClick={onRequireAuth}
                className="shrink-0 rounded-lg bg-[#111318] px-3 py-1.5 text-[11px] font-bold text-white"
              >
                Sign In
              </button>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[#5C6472] mb-1">
                Vehicle / Plate
              </label>
              <select
                value={busId}
                onChange={(e) => setBusId(e.target.value)}
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2.5 text-xs font-semibold text-[#111318] focus:border-[#111318] focus:bg-white focus:outline-none"
              >
                {buses.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.plateNumber} ({b.direction})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[#5C6472] mb-1.5">
                Issue Category
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {REPORT_CATEGORIES.map((cat) => (
                  <button
                    key={cat.type}
                    type="button"
                    onClick={() => setType(cat.type)}
                    className={`rounded-xl border px-2.5 py-2 text-xs font-bold transition-colors ${
                      type === cat.type
                        ? 'border-[#111318] bg-[#111318] text-white'
                        : 'border-[#E5E7EB] bg-white text-[#5C6472] hover:text-[#111318]'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[#5C6472] mb-1">
                Description
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe where the bus stopped, traffic obstruction, or crowding level…"
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3 text-xs text-[#111318] placeholder:text-[#8E96A4] focus:border-[#111318] focus:bg-white focus:outline-none"
              />
            </div>

            {/* Optional Photo Upload */}
            <div>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFile}
                className="hidden"
              />

              {previewUrl ? (
                <div className="relative rounded-xl border border-[#E5E7EB] overflow-hidden bg-[#F6F7F9]">
                  <img
                    src={previewUrl}
                    alt="Report preview"
                    className="h-36 w-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setFile(null);
                      setPreviewUrl(null);
                    }}
                    className="absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
                    aria-label="Remove photo"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-[#C5CAD3] bg-[#F6F7F9] hover:border-[#111318] py-3 text-xs font-semibold text-[#5C6472] hover:text-[#111318] transition-colors"
                >
                  <Camera className="h-4 w-4" />
                  Attach Optional Photo (JPEG / PNG / WebP)
                </button>
              )}
            </div>

            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700">
                {error}
              </div>
            )}

            {submitted && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                Report #{submitted.id.slice(0, 6)} received by fleet dispatch.
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#111318] hover:bg-[#2B313B] px-4 py-3 text-xs font-bold text-white disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Submitting Report…
                </>
              ) : (
                'Submit Issue Report'
              )}
            </button>
          </form>

          {myReports.length > 0 && (
            <div className="pt-3 border-t border-[#E5E7EB] space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#5C6472]">
                My Recent Reports ({myReports.length})
              </div>
              {myReports.slice(0, 4).map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-bold uppercase text-[#111318] mr-1.5">{r.type}</span>
                    <span className="text-[#5C6472] truncate">{r.description}</span>
                  </div>
                  <span
                    className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                      r.status === 'resolved'
                        ? 'bg-emerald-100 text-emerald-800'
                        : r.status === 'reviewing'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
