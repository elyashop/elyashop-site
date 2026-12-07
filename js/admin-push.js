/* ההתראות עברו לאפליקציית הצ'אטים (inbox). כאן רק מנקים רישום ישן של עמוד הניהול, כדי שלא יגיעו התראות כפולות. */
(function () {
    'use strict';
    const A = window.ELYA_ADMIN;
    if (!A || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.getRegistrations().then(async regs => {
        for (const r of regs) {
            if (!new URL(r.scope).pathname.startsWith('/admin')) continue;
            try {
                const sub = await r.pushManager?.getSubscription();
                if (sub) { await A.db.from('push_subscriptions').delete().eq('endpoint', sub.endpoint); await sub.unsubscribe(); }
            } catch { /* ignore */ }
            await r.unregister();
        }
    }).catch(() => {});
})();
