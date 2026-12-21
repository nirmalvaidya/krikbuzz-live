// Krikbuzz service worker (bonus: offline scorecard + wicket push notifications).
// - App shell: cache-first, refreshed in the background.
// - GET /api/matches* : network-first, falling back to the last cached copy when offline,
//   so the scorecard still opens on a dead network.
const SHELL = 'kb-shell-v1';
const DATA = 'kb-data-v1';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/icon.svg', '/manifest.webmanifest'])));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => ![SHELL, DATA].includes(k)).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/matches')) {
    e.respondWith(
      fetch(e.request)
        .then((res) => { const copy = res.clone(); caches.open(DATA).then((c) => c.put(e.request, copy)); return res; })
        .catch(() => caches.match(e.request).then((r) => r || new Response(JSON.stringify({ error: { code: 'OFFLINE', message: 'Offline' } }), { status: 503, headers: { 'content-type': 'application/json' } }))),
    );
    return;
  }
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;
  // Page navigations: network-first so a new deploy shows up immediately; cached shell when offline.
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then((res) => {
      const copy = res.clone(); caches.open(SHELL).then((c) => c.put('/', copy)); return res;
    }).catch(() => caches.match('/')));
    return;
  }
  // App shell + static assets.
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
        return res;
      }).catch(() => hit || caches.match('/'));
      return hit || net;
    }),
  );
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data.json(); } catch { data = { title: 'Krikbuzz', body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(data.title || 'Krikbuzz Live', {
    body: data.body, icon: '/icon.svg', tag: data.tag, data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.openWindow(e.notification.data?.url || '/'));
});
