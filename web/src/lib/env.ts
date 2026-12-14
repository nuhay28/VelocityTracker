const rawBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? '';

/** Empty string in local/same-origin mode; set to deployed NestJS API origin on Vercel. */
export const API_BASE_URL = rawBase.replace(/\/+$/, '');

export function isStaticVercelDeployment(): boolean {
  return (
    import.meta.env.PROD &&
    !API_BASE_URL &&
    typeof window !== 'undefined' &&
    window.location.hostname.endsWith('.vercel.app')
  );
}

export function apiUrl(path: string): string {
  if (!API_BASE_URL || /^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalized}`;
}
