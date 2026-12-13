export const DEFAULT_CORS_ORIGINS = ['http://localhost:3000', 'http://localhost:5173'];

/** Parse comma-separated CORS origins, falling back to local dev origins when unset. */
export function parseCorsOrigins(raw?: string): string[] {
  const origins = (raw ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  return origins.length > 0 ? origins : [...DEFAULT_CORS_ORIGINS];
}

/** Dynamic origin matcher for Socket.IO / Express CORS so runtime env config is respected. */
export function isCorsOriginAllowed(origin: string | undefined, raw?: string): boolean {
  if (!origin) return true;
  const allowed = parseCorsOrigins(raw);
  return allowed.includes('*') || allowed.includes(origin);
}
