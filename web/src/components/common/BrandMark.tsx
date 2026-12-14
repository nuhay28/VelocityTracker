import type { ConnectionHealth, Role, TelemetrySource } from '../../types/transit';
import { HEALTH_META, ROLE_LABEL, TELEMETRY_SOURCE_META } from '../../lib/telemetryMeta';

export function BrandMark({
  size = 32,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  return (
    <img
      src="/brand-mark.png"
      alt="Velocity Tracker"
      width={size}
      height={size}
      decoding="async"
      className={`object-contain select-none shrink-0 ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

export function BrandLockup({
  size = 30,
  invert = false,
  compact = false,
}: {
  size?: number;
  invert?: boolean;
  compact?: boolean;
}) {
  return (
    <div className="inline-flex items-center gap-2 shrink-0 select-none">
      <BrandMark size={size} />
      <div className={`leading-none ${compact ? 'hidden sm:flex flex-col' : 'flex flex-col'}`}>
        <span
          className={`font-display text-[13px] font-extrabold tracking-[0.06em] ${
            invert ? 'text-white' : 'text-[#0F172A]'
          }`}
        >
          VELOCITY
        </span>
        <span
          className={`text-[8.5px] font-semibold tracking-[0.26em] mt-0.5 ${
            invert ? 'text-slate-400' : 'text-[#64748B]'
          }`}
        >
          TRACKER
        </span>
      </div>
    </div>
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
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-tight ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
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
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
    >
      {meta.label}
    </span>
  );
}

export function RoleBadge({ role }: { role: Role }) {
  const styles: Record<Role, string> = {
    passenger: 'bg-slate-100 text-slate-700 border-slate-200',
    driver: 'bg-sky-50 text-sky-700 border-sky-200',
    ticketer: 'bg-violet-50 text-violet-700 border-violet-200',
    admin: 'bg-[#0F172A] text-[#38BDF8] border-[#0F172A]',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${styles[role]}`}
    >
      {ROLE_LABEL[role]}
    </span>
  );
}
