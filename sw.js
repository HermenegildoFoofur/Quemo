/* Quémo — service worker.

   Red primero, caché como red de seguridad. Antes era cache-first y por eso, al
   recargar, seguías viendo la versión vieja: el navegador servía del caché y no
   llegaba a pedir el archivo nuevo. Con cobertura siempre se ve lo último; sin
   cobertura se usa la copia guardada (que es para lo que existe la app). */
const CACHE_NAME = 'quemo-pub-v13';
const SHELL = [
  './', './index.html', './app.vue.js', './tailwind.css', './manifest.json',
  './icono.svg', './leaflet.js', './leaflet.css', './almacen.js', './textos.js', './cache.js', './solsdk.js', './almacen-solid.js', './red.js', './remotestorage.min.js', './remotestorage-widget.js',
  './vue.global.prod.js',
  './fuentes/cuprum-latin-600-normal.woff2', './fuentes/rajdhani-latin-500-normal.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((c) => c.addAll(SHELL).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.includes('/api/')) return;              // la API siempre en vivo
  if (event.request.method !== 'GET') return;

  event.respondWith((async () => {
    try {
      const res = await fetch(event.request, { cache: 'no-store' });
      if (res && res.ok) {
        const copia = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(event.request, copia)).catch(() => undefined);
      }
      return res;
    } catch {
      const hit = await caches.match(event.request);
      if (hit) return hit;
      if (event.request.mode === 'navigate') {
        const raiz = await caches.match('./index.html');
        if (raiz) return raiz;
      }
      throw new Error('sin red y sin copia');
    }
  })());
});
