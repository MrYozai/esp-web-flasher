// Offline cache: the app shell plus the pinned CDN libraries and fonts.
// Bump VERSION whenever you change any file of the app.
const VERSION = 'ewf-v10';
const SHELL = [
  './',
  './index.html',
  './css/style.css',
  './js/app.js',
  './js/libs.js',
  './js/chips.js',
  './js/ports.js',
  './js/flasher.js',
  './js/monitor.js',
  './js/detect.js',
  './js/logparse.js',
  './js/plot.js',
  './js/history.js',
  './js/package.js',
  './js/drivers/cp210x.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
];
const CDN = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    // App files: network first, so an update shows up at once; the cache answers offline.
    e.respondWith(caches.open(VERSION).then(async (cache) => {
      try {
        const res = await fetch(req, { cache: 'no-cache' });
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        return (await cache.match(req, { ignoreSearch: true })) ?? Response.error();
      }
    }));
  } else if (CDN.includes(url.hostname)) {
    // Pinned library versions never change: cache first.
    e.respondWith(caches.open(VERSION).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
      return res;
    }));
  }
});
