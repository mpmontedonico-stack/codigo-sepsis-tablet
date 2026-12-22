// Código Sepsis · versión tablet: guarda la app en la tablet para que abra sin internet.
// Al cambiar cualquier archivo de la app, subir VERSION para que la tablet tome la nueva.
const VERSION = "codigo-sepsis-tablet-4";
const ARCHIVOS = ["index.html", "tablero.html", "indicadores.html", "logica.js", "api-local.js", "manifest.json", "icono-192.png", "icono-512.png"];
self.addEventListener("install", e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Primero la red (para recibir cambios); sin internet, la copia guardada.
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copia = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copia)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
