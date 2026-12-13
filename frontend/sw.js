const CACHE = 'lhs-v4';
const ASET = [
  '/style.css',
  '/app.js',
  '/img/logo.png',
  '/img/favicon.png',
  '/img/icon-192.png',
  '/manifest.webmanifest',
  '/login.html',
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
    event.respondWith(fetch(event.request).catch(() => caches.match('/login.html')));
    return;
  }
  const url = new URL(event.request.url);
  if (url.origin === location.origin && !url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.ok) {
            const salinan = res.clone();
            caches.open(CACHE).then((cache) => cache.put(event.request, salinan));
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then((hasil) => hasil || fetch(event.request))
  );
});
