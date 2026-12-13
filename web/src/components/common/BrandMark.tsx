import type { ConnectionHealth, Role, TelemetrySource } from '../../types/transit';
import { HEALTH_META, ROLE_LABEL, TELEMETRY_SOURCE_META } from '../../lib/telemetryMeta';

export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="9" fill="#111318" />
      <path
        d="M8.5 11.5H20.5C24.09 11.5 27 14.41 27 18C27 21.59 24.09 24.5 20.5 24.5H12.5"
        stroke="#F5B800"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <circle cx="11" cy="24.5" r="3" fill="#FFFFFF" />
      <circle cx="24" cy="18" r="2.2" fill="#0F9D58" />
    </svg>
  );
}

export function TelemetryBadge({
  source,
  compact = false,
}: {
  source: TelemetrySource;
  compact?: boolean;
}) {
  const meta = TELEMETRY_SOURCE_META[source];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold tracking-tight ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
    >
      <span
        className="h-1.5 w-1.5 rounded-full shrink-0"
        style={{ backgroundColor: meta.dotColor }}
      />
      {compact ? meta.shortLabel : meta.label}
    </span>
  );
}

export function HealthBadge({ health }: { health: ConnectionHealth }) {
  const meta = HEALTH_META[health];
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
    >
      {meta.label}
    </span>
  );
}

export function RoleBadge({ role }: { role: Role }) {
  const styles: Record<Role, string> = {
    passenger: 'bg-slate-100 text-slate-800 border-slate-200',
    driver: 'bg-sky-50 text-sky-800 border-sky-200',
    ticketer: 'bg-amber-50 text-amber-800 border-amber-200',
    admin: 'bg-[#111318] text-[#F5B800] border-[#111318]',
  };
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${styles[role]}`}
    >
      {ROLE_LABEL[role]}
    </span>
  );
}
