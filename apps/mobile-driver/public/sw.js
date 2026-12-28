/* One service worker per app: push notifications plus an offline page.
   Pages and API calls always go to the network; nothing but the offline page is cached. */
try {
  importScripts('/firebase-messaging-sw.js');
} catch {
  // Push is unavailable (Firebase blocked); the offline page still works.
}

const CACHE = 'gozipp-offline-v1';
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([OFFLINE_URL, '/icons/driver-192.png'])));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('gozipp-offline-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
  } else if (new URL(request.url).pathname === '/icons/driver-192.png') {
    event.respondWith(fetch(request).catch(() => caches.match(request)));
  }
});
