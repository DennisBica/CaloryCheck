// openCalory Vanilla PWA Service Worker (Zero-dependency, Next.js 16 Turbopack compatible)
const CACHE_NAME = 'opencalory-v6';

const PRECACHE_ASSETS = [
  '/',
  '/log',
  '/trends',
  '/recipes',
  '/settings',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/data/catalog-manifest.json',
  '/wasm/sqlite3.wasm',
  '/wasm/fts-ranker.wasm',
  '/wasm/catalog-worker.js',
];

// Install: precache app shell and SQLite WASM binary (OPFS handles the 21MB catalog archive), immediately activate
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_ASSETS.map((url) => cache.add(url).catch(() => undefined))
        )
      )
      .then(() => self.skipWaiting())
  );
});

// Activate: clean up obsolete caches (including opencalory-v4's legacy 21MB catalog cache), claim active clients
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Fetch: strategy routing
self.addEventListener('fetch', (event) => {
  // Only handle GET requests
  if (event.request.method !== 'GET') {
    return;
  }

  const url = new URL(event.request.url);

  // Only handle same-origin requests
  if (url.origin !== self.location.origin) {
    return;
  }

  // 1. /api/* and the 21MB compressed catalog archive: Network-only (OPFS persists the unpacked SQLite DB;
  //    never duplicate 21MB into Cache Storage)
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/data/food-catalog.db.gz'
  ) {
    event.respondWith(fetch(event.request));
    return;
  }

  // 1b. HTML navigations: Network-first with offline cache fallback (prevents stale HTML referencing deleted JS chunks after deploy)
  if (event.request.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(event.request, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(() =>
            cache.match(event.request).then((cached) => cached || cache.match('/'))
          )
      )
    );
    return;
  }

  // 2. WASM binaries and versioned/hashed Web Worker scripts: Cache-first (matched by full URL including
  //    query/hash version so online deploys never load stale code, with precached pathname fallback offline)
  if (
    url.pathname.endsWith('.wasm') ||
    event.request.destination === 'worker' ||
    url.pathname === '/wasm/catalog-worker.js'
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(event.request).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          return fetch(event.request)
            .then((networkResponse) => {
              if (networkResponse && networkResponse.status === 200) {
                event.waitUntil(
                  cache.put(event.request, networkResponse.clone()).catch(() => undefined)
                );
              }
              return networkResponse;
            })
            .catch(() =>
              cache.match(url.pathname).then((fallbackResponse) => {
                if (fallbackResponse) {
                  return fallbackResponse;
                }
                throw new TypeError('Offline and resource not cached');
              })
            );
        })
      )
    );
    return;
  }

  // 3. Static assets and pages: Stale-While-Revalidate
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.match(event.request).then((cachedResponse) => {
        const fetchPromise = fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(event.request, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(() => {
            // Offline fallback: if navigation fails and page not cached, fallback to root
            if (event.request.mode === 'navigate' && !cachedResponse) {
              return cache.match('/');
            }
            return cachedResponse;
          });

        if (cachedResponse) {
          event.waitUntil(fetchPromise);
          return cachedResponse;
        }

        return fetchPromise;
      });
    })
  );
});
