/*
 * Service Worker des Kiosks (PWA).
 * - Seite (index.html): zuerst Netz, offline aus dem Cache → neue Deploys kommen sofort an
 * - Dateien unter /_next/static/ (Name mit Hash): aus dem Cache, sonst Netz
 * - Fremde Dienste (Karte, Wetter, Preise, Backend) werden nie zwischengespeichert
 */
const CACHE = 'oekovolt-kiosk-v1';
const SHELL = ['./', './manifest.webmanifest', './icon-192.png', './icon-512.png', './favicon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('./', copy));
          return res;
        })
        .catch(() => caches.match('./')),
    );
    return;
  }

  if (url.pathname.startsWith('/_next/static/') || SHELL.some((p) => url.pathname === new URL(p, self.location).pathname)) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});
