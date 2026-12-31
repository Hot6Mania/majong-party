// Jakyeon (작연 · Mahjong Party) Lightweight PWA Service Worker
// - Enables native PC (Windows/macOS Chrome/Edge) & Mobile (Android/iOS) App install + fullscreen launch
// - Never interferes with `/api/*` proxies or large ONNX weights (cached in OPFS/IndexedDB Vault)
// - Network-first for HTML navigation so fresh Cloudflare Pages deployments load immediately

const CACHE_NAME = 'jakyeon-pwa-shell-v3';
const PRECACHE_URLS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/icons/icon-192.png?v=2',
  '/icons/icon-512.png?v=2',
  '/icons/apple-touch-icon.png?v=2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept Cloudflare Functions API or large ML weights
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.endsWith('.onnx') ||
    url.pathname.endsWith('.npz')
  ) {
    return;
  }

  // HTML navigation: network-first with offline cache fallback
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/') || caches.match(req)),
    );
    return;
  }

  // Static app assets (tiles, brand images, icons, audio, hashed JS/CSS): stale-while-revalidate
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/tiles/') ||
    url.pathname.startsWith('/brand/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/audio/')
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const netPromise = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);
        return cached || netPromise;
      }),
    );
  }
});
