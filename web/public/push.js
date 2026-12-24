self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('DMEAS', {
    body: event.data?.text() || 'Open your inbox for an update.',
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/#inbox'));
});
