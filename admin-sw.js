/* Elyashop admin app: shows push notifications and opens the right page when one is tapped. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
    let d = {};
    try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Elyashop', body: e.data ? e.data.text() : '' }; }
    e.waitUntil(self.registration.showNotification(d.title || 'Elyashop', {
        body: d.body || '',
        tag: d.tag || undefined,
        renotify: !!d.tag,
        dir: 'rtl',
        lang: 'he',
        icon: '/images/favicon-192.png',
        badge: '/images/favicon-96.png',
        data: { url: d.url || 'admin' }
    }));
});

self.addEventListener('notificationclick', e => {
    e.notification.close();
    const url = new URL(e.notification.data?.url || 'admin', self.location.origin + '/').href;
    e.waitUntil((async () => {
        const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const w of wins) {
            if (new URL(w.url).pathname.startsWith('/admin')) {
                await w.focus();
                try { await w.navigate(url); } catch { w.postMessage({ goto: new URL(url).hash.slice(1) }); }
                return;
            }
        }
        await self.clients.openWindow(url);
    })());
});

// A network pass-through so browsers treat the admin as an installable app; nothing is cached.
self.addEventListener('fetch', () => {});
