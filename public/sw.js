const CACHE_NAME = 'vdown-shell-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Minimal pass-through fetch handler so Chromium/Android recognizes installable PWA
self.addEventListener('fetch', () => {
  // Let browser handle network requests directly (do not cache API/media streams)
});
