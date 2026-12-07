/*
 * Service Worker des Kiosks (PWA).
 * - Seite (index.html): zuerst Netz, offline aus dem Cache → neue Deploys kommen sofort an
 * - Dateien unter /_next/static/ (Name mit Hash): aus dem Cache, sonst Netz
 * - Fremde Dienste (Karte, Wetter, Preise, Backend) werden nie zwischengespeichert
 * - Neuer Deploy (index.html hat sich geändert) → alte /_next/static/-Dateien werden gelöscht,
 *   sonst wächst der Cache mit jedem Deploy (v1 hatte so ~65 MB angesammelt)
 */
// v2: beim Aktivieren wird der alte, angewachsene Cache „oekovolt-kiosk-v1“ gelöscht
const CACHE = 'oekovolt-kiosk-v2';

/** Neue Seite speichern; hat sie sich geändert (neuer Deploy), die alten gehashten Dateien verwerfen */
async function refreshShell(res) {
  const cache = await caches.open(CACHE);
  const html = await res.clone().text();
  const old = await cache.match('./');
  if (old && (await old.text()) !== html) {
    const keys = await cache.keys();
    await Promise.all(
      keys.filter((k) => new URL(k.url).pathname.startsWith('/_next/static/')).map((k) => cache.delete(k)),
    );
  }
  await cache.put('./', res);
}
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
          if (res.ok) event.waitUntil(refreshShell(res.clone()).catch(() => {}));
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
