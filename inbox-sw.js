/* Elyashop chats app: shows push notifications and opens the right chat when one is tapped. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
    let d = {};
    try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Elyashop', body: e.data ? e.data.text() : '' }; }
    e.waitUntil((async () => {
        await self.registration.showNotification(d.title || 'Elyashop', {
            body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag, dir: 'rtl', lang: 'he',
            icon: '/images/favicon-192.png', badge: '/images/favicon-96.png', data: { url: d.url || 'inbox' }
        });
        const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        wins.forEach(w => w.postMessage({ refresh: true }));
    })());
});

self.addEventListener('notificationclick', e => {
    e.notification.close();
    const url = new URL(e.notification.data?.url || 'inbox', self.location.origin + '/');
    e.waitUntil((async () => {
        if (url.pathname.startsWith('/inbox')) {
            const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
            const w = wins.find(x => new URL(x.url).pathname.startsWith('/inbox'));
            if (w) { await w.focus(); w.postMessage({ open: url.hash.slice(1) }); return; }
        }
        await self.clients.openWindow(url.href);
    })());
});

// הדפדפן החליף את הרישום: לבקש מהאפליקציה הפתוחה לשמור את החדש (ובפתיחה הבאה היא תעשה זאת בעצמה)
self.addEventListener('pushsubscriptionchange', e => {
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => ws.forEach(w => w.postMessage({ resubscribe: true }))));
});

self.addEventListener('fetch', () => {});
