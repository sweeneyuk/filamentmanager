// Shows alerts sent by the server. It deliberately has no fetch handler and caches nothing, so it can
// never serve an old copy of the app.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let message = {};
  try { message = event.data.json(); } catch { /* show the plain alert below */ }
  event.waitUntil(self.registration.showNotification(message.title || 'Filament Manager', {
    body: message.body || '',
    tag: message.tag,
    renotify: Boolean(message.tag),
    image: message.image,
    icon: '/pwa-192x192.png',
    data: { url: message.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((w) => new URL(w.url).origin === target.origin);
    if (!open) return self.clients.openWindow(target.href);
    await open.focus();
    return new URL(open.url).pathname === target.pathname ? undefined : open.navigate(target.href).catch(() => {});
  })());
});
