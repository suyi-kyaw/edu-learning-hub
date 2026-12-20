/* JiedeEdu lightweight Service Worker for offline fallback */
const CACHE_NAME = 'jiedeedu-shell-v1';
const PRECACHE_URLS = [
  'offline.html',
  'manifest.json',
  'assets/images/pwa-192x192.png',
  'assets/images/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Never intercept cross-origin requests or API endpoints.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Navigation requests: network first, fall back to offline.html when unreachable.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const offlineRes = await cache.match('offline.html');
        return offlineRes || Response.error();
      })
    );
    return;
  }

  // Serve precached shell assets cache-first for fast low-bandwidth rendering.
  const pathname = url.pathname.replace(/^\/+/, '');
  if (PRECACHE_URLS.includes(pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req))
    );
  }
});
