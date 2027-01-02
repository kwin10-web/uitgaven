// Uitgaven: de app zelf meteen openen, ook zonder internet (je gegevens komen uit je sheet)
const C = 'uitgaven-24';
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(['./', 'manifest.webmanifest', 'app-192.png', 'montserrat.woff2', 'google.js'].map(u => new Request(u, { cache: 'reload' }))).catch(() => {}))); });
self.addEventListener('activate', e => e.waitUntil((async () => {
  // de oude bewaarde versie mag weg zodra de nieuwe er volledig is (enkel die van uitgaven: journal deelt dezelfde opslag)
  if (await (await caches.open(C)).match('./')) for (const k of await caches.keys()) if (k.startsWith('uitgaven-') && k !== C) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // naam en icoon van de app: altijd eerst de nieuwste, anders installeert Chrome nog het oude icoon
  if (u.pathname.endsWith('/manifest.webmanifest')) {
    e.respondWith(fetch(u.href, { cache: 'no-cache' }).then(r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(u.href, k)); } return r; }).catch(() => caches.match(u.href).then(h => h || Response.error())));
    return;
  }
  // meteen uit de cache (snel openen), en op de achtergrond de nieuwste versie ophalen voor de volgende keer
  const net = fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; });
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(h => h || net).catch(() => net));
  e.waitUntil(net.catch(() => {}));
});
