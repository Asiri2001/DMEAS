self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('DMEAS', {
    body: event.data?.text() || 'Open your inbox for an update.',
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/#inbox'));
});

// Cache only the static shell. Sessions, warnings, evidence and API responses stay network-only.
const shell = 'dmeas-shell-' + new URL(self.location.href).searchParams.get('v');
self.addEventListener('install', event => event.waitUntil((async () => {
  const page = await fetch('/', {cache: 'no-store'});
  if (!page.ok) throw Error('Shell unavailable');
  const html = await page.clone().text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[\w-]+\.(?:css|js))"/g)].map(m => m[1]);
  if (!assets.some(path => path.endsWith('.js'))) throw Error('Missing application script');
  const cache = await caches.open(shell);
  await cache.addAll(assets);
  await cache.put('/', page);
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (key.startsWith('dmeas-shell-') && key !== shell) await caches.delete(key);
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const page = request.mode === 'navigate' && url.pathname === '/';
  if (!page && !/^\/assets\/[\w-]+\.(js|css)$/.test(url.pathname)) return;
  event.respondWith(fetch(request).catch(async () => {
    const cache = await caches.open(shell);
    return (await cache.match(page ? '/' : url.pathname)) || Response.error();
  }));
});
