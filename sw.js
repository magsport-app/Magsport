/* MAG SPORT — service worker
 *
 * Two jobs:
 *   1. keep the app itself on the device, so it opens with no connection
 *      (the whole app is one index.html, so the shell is small);
 *   2. keep the last answers the data sources gave us, so the scores,
 *      tables and match pages still render offline instead of a blank screen.
 *
 * Strategy:
 *   - navigation  : network first, fall back to the cached index.html
 *   - same origin : stale-while-revalidate
 *   - data hosts  : stale-while-revalidate in a separate, trimmed cache
 *   - as-goal.net : network first, cache only as the offline fallback
 *   - anything else: untouched (the browser handles it)
 */
const SHELL_CACHE = 'magsport-shell-v2';
const DATA_CACHE = 'magsport-data-v2';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

/* Where the live data comes from. Only these get their answers kept. */
const DATA_HOSTS = [
  'site.api.espn.com',
  'site.web.api.espn.com',
  'sports.core.api.espn.com',
  'webws.365scores.com',
  'a.espncdn.com',
  'imagecache.365scores.com',
  'as-goal.net',
  'www.as-goal.net',
];

/* Today's channel/commentator table. It is kept for offline use, but never
 * served ahead of the network: a cached table is only the fallback. */
const FRESH_HOSTS = ['as-goal.net', 'www.as-goal.net'];
const DATA_MAX = 400;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= max) return;
  const drop = keys.slice(0, keys.length - max);
  await Promise.all(drop.map((k) => cache.delete(k)));
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  const network = fetch(request).then((res) => {
    if (res && (res.ok || res.type === 'opaque')) {
      cache.put(request, res.clone()).then(() => trim(cacheName, DATA_MAX)).catch(() => {});
    }
    return res;
  }).catch(() => null);
  if (hit) {
    network.catch(() => {});
    return hit;
  }
  const fresh = await network;
  if (fresh) return fresh;
  return new Response(JSON.stringify({ offline: true }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (res && (res.ok || res.type === 'opaque')) {
      cache.put(request, res.clone()).then(() => trim(cacheName, DATA_MAX)).catch(() => {});
    }
    return res;
  } catch (e) {
    const hit = await cache.match(request);
    if (hit) return hit;
    return new Response(JSON.stringify({ offline: true }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try { url = new URL(request.url); } catch (e) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        const cache = await caches.open(SHELL_CACHE);
        cache.put('./index.html', fresh.clone()).catch(() => {});
        return fresh;
      } catch (e) {
        const cache = await caches.open(SHELL_CACHE);
        return (await cache.match('./index.html')) || (await cache.match('./')) ||
          new Response('<h1>MAG SPORT</h1>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
    return;
  }

  if (FRESH_HOSTS.indexOf(url.hostname) !== -1) {
    event.respondWith(networkFirst(request, DATA_CACHE));
    return;
  }

  if (DATA_HOSTS.indexOf(url.hostname) !== -1) {
    event.respondWith(staleWhileRevalidate(request, DATA_CACHE));
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || './#/alerts';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const client of list) {
      if ('focus' in client) { client.navigate(target).catch(() => {}); return client.focus(); }
    }
    return self.clients.openWindow(target);
  }));
});
