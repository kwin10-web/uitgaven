// Uitgaven: de app zelf meteen openen, ook zonder internet (je gegevens komen uit je sheet)
const C = 'uitgaven-7';
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(['./', 'manifest.webmanifest', 'icon-192.png']).catch(() => {}))); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // meteen uit de cache (snel openen), en op de achtergrond de nieuwste versie ophalen voor de volgende keer
  const net = fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; });
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(h => h || net).catch(() => net));
  e.waitUntil(net.catch(() => {}));
});
