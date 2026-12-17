// Bump the cache name whenever the HTML shell changes.
const prefix = 'wiim-picker-shell-' + self.registration.scope + '-';
const cacheName = prefix + '12';
const shell = new URL('./', self.registration.scope).href;
const index = new URL('index.html', shell).href;
const manifest = new URL('manifest.webmanifest', shell).href;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName)
    .then(cache => cache.addAll([shell, manifest].map(url => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const resource = url.origin + url.pathname;
  const key = event.request.mode === 'navigate' && (resource === shell || resource === index)
    ? shell
    : resource === manifest ? manifest : null;
  if (!key) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(key)) || fetch(event.request);
  })());
});
