const CACHE = 'lhs-v2';
const ASET = [
  '/style.css',
  '/app.js',
  '/img/logo.png',
  '/img/favicon.png',
  '/img/icon-192.png',
  '/manifest.webmanifest',
  '/beranda.html',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASET))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((kunci) => Promise.all(kunci.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/beranda.html')));
    return;
  }
  event.respondWith(
    caches.match(event.request).then((hasil) => hasil || fetch(event.request))
  );
});
