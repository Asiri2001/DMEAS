self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('DMEAS', {
    body: event.data?.text() || 'Open your inbox for an update.',
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/#inbox'));
});

// Only replace failed document navigations. Never cache or replay reports,
// personal data, map tiles or emergency warnings.
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.mode !== 'navigate' || request.method !== 'GET' ||
      url.origin !== self.location.origin || url.pathname !== '/') return;
  event.respondWith(fetch(request).catch(() => new Response(`<!doctype html>
    <html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>DMEAS unavailable</title>
    <style>body{font:17px/1.5 system-ui;color:#102136;background:#f0f5f8;margin:12vh auto;padding:24px;max-width:440px}
    button{font:inherit;color:white;background:#075ca8;padding:12px 24px;border:0;border-radius:8px}</style>
    <strong>DMEAS</strong><h1>Unable to connect</h1>
    <p>Live warnings and reporting require a connection. Check your network and try again.</p>
    <button onclick="location.reload()">Try again</button></html>`,
    {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})));
});
