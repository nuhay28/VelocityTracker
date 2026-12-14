const CACHE_NAME = 'velocitytrack-shell-v1';

const SKIP_PREFIXES = [
  '/socket.io/',
  '/api/',
  '/auth/',
  '/tracking/',
  '/ml/',
  '/uploads/',
  '/reports',
  '/users',
  '/buses',
  '/routes',
  '/graph',
  '/assistant',
  '/health',
  '/docs',
];

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.png',
  '/brand-mark.png',
  '/brand-logo.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

function shouldBypass(request, url) {
  if (request.method !== 'GET') return true;
  if (url.origin !== self.location.origin) return true;
  return SKIP_PREFIXES.some(
    (prefix) => url.pathname === prefix || url.pathname.startsWith(prefix),
  );
}

function isImmutableAsset(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname === '/data/addis_transit_data.json' ||
    pathname === '/favicon.png' ||
    pathname === '/manifest.webmanifest' ||
    pathname.startsWith('/brand-')
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (shouldBypass(request, url)) return;

  // SPA navigation: network-first with cached /index.html offline fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            void caches.open(CACHE_NAME).then((c) => c.put('/index.html', copy));
          }
          return resp;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          return cached || Response.error();
        }),
    );
    return;
  }

  // Static app shell, hashed Vite bundles, MapLibre worker & Addis GTFS catalog
  if (isImmutableAsset(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            void caches.open(CACHE_NAME).then((c) => c.put(request, copy));
          }
          return resp;
        });
      }),
    );
  }
});
