/* Elyashop — אפליקציה בטלפון והתראות (Web Push) */
(function () {
    'use strict';
    const A = window.ELYA_ADMIN;
    if (!A) return;
    const { db, $, esc, toast, busy } = A;
    const VAPID_PUBLIC = 'BGDrclNBxqhxkeJMMCO5kFMe1NB0X2_gKNHnciKCn7qVflDz4rSUzqyjSrOICIbyo4xmwIMYoSjNCYQLMynNF8M';
    const KINDS = [
        ['order', '🛒 הזמנה חדשה באתר'],
        ['paid', '💳 התקבל תשלום'],
        ['handoff', '🙋 הבוט מעביר אליך שיחה'],
        ['wa_msg', '💬 כל הודעה חדשה מלקוח בוואטסאפ']
    ];
    const HIDE_KEY = 'elya-push-hidden';

    const ua = navigator.userAgent;
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/.test(ua);
    const isMobile = isIOS || isAndroid;
    const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

    let reg = null, sub = null, row = null, installEvt = null, open = false;

    window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; render(); });
    window.addEventListener('appinstalled', () => { installEvt = null; render(); });

    // התראה שנלחצה כשהאפליקציה כבר פתוחה: לעבור ללשונית הנכונה
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.goto) A.goTab(e.data.goto); });
    }

    let started = false;
    const start = () => { if (!started) { started = true; init(); } };
    document.addEventListener('elya:ready', start);
    if (document.getElementById('app-view') && !document.getElementById('app-view').hidden) start();

    async function init() {
        if ('serviceWorker' in navigator) {
            try { reg = await navigator.serviceWorker.register('/admin-sw.js', { scope: '/admin' }); }
            catch (err) { console.warn('sw', err); }
        }
        if (reg && supported) {
            try { sub = await reg.pushManager.getSubscription(); } catch { sub = null; }
            if (sub) {
                const { data } = await db.from('push_subscriptions').select('*').eq('endpoint', sub.endpoint).maybeSingle();
                row = data;
                if (!row && window.Notification && Notification.permission === 'granted') await saveSub(sub); // נמחק בשרת, להירשם מחדש בשקט
            }
        }
        render();
    }

    const b64ToBytes = s => {
        const pad = '='.repeat((4 - s.length % 4) % 4);
        const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
        return Uint8Array.from(raw, c => c.charCodeAt(0));
    };
    const deviceName = () => isIOS ? 'iPhone' : isAndroid ? 'Android' : (/Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'מחשב');

    async function saveSub(s) {
        const j = s.toJSON();
        const { data: u } = await db.auth.getUser();
        const { data, error } = await db.from('push_subscriptions')
            .upsert({ user_id: u.user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, device: deviceName() }, { onConflict: 'endpoint' })
            .select('*').single();
        if (error) throw error;
        row = data;
    }

    async function enable() {
        if (!reg) throw new Error('הדפדפן הזה לא תומך בהתראות');
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
            toast(perm === 'denied' ? 'ההתראות חסומות בדפדפן. צריך לאשר אותן בהגדרות האתר.' : 'לא אושרו התראות', true);
            render(); return;
        }
        sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC) });
        await saveSub(sub);
        toast('ההתראות הופעלו במכשיר הזה');
        open = true;
        render();
        await test(true);
    }

    async function disable() {
        if (sub) { await db.from('push_subscriptions').delete().eq('endpoint', sub.endpoint); try { await sub.unsubscribe(); } catch { /* ignore */ } }
        sub = null; row = null;
        toast('ההתראות כובו במכשיר הזה');
        render();
    }

    async function test(quiet) {
        const { data, error } = await db.functions.invoke('push-send', { body: { action: 'test' } });
        const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : data?.error;
        if (msg) { toast(msg, true); return; }
        if (!quiet) toast(data.sent ? 'נשלחה התראת בדיקה' : 'ההתראה לא נשלחה. נסה לכבות ולהפעיל מחדש.', !data.sent);
    }

    async function setPref(kind, on) {
        const prefs = { ...(row?.prefs || {}), [kind]: on };
        const { error } = await db.from('push_subscriptions').update({ prefs }).eq('id', row.id);
        if (error) { toast('השמירה נכשלה', true); render(); return; }
        row.prefs = prefs;
    }

    function installHelp() {
        if (installed()) return '';
        if (isIOS) return `<ol class="push-steps">
            <li>פתח את הדף הזה ב-<b>Safari</b>.</li>
            <li>לחץ על כפתור השיתוף <span aria-hidden="true">⬆️</span> למטה.</li>
            <li>בחר <b>"הוסף למסך הבית"</b> ואז <b>"הוסף"</b>.</li>
            <li>פתח את Elyashop מהאייקון החדש, התחבר, ולחץ כאן "הפעל התראות".</li></ol>
            <p class="muted small">באייפון התראות עובדות רק מתוך האפליקציה שבמסך הבית.</p>`;
        if (installEvt) return `<button class="btn" data-push="install">📲 התקן כאפליקציה במסך הבית</button>`;
        if (isAndroid) return `<p class="muted small">להתקנה: בתפריט של Chrome (⋮) בחר <b>"התקנת אפליקציה"</b> או <b>"הוספה למסך הבית"</b>.</p>`;
        return `<p class="muted small">אפשר להתקין גם במחשב: בשורת הכתובת של Chrome או Edge לחץ על סמל ההתקנה. או פשוט להפעיל כאן התראות למחשב הזה.</p>`;
    }

    function render() {
        const card = $('#push-card');
        if (!card) return;
        const on = !!(sub && row);
        let hidden = false;
        try { hidden = localStorage.getItem(HIDE_KEY) === '1'; } catch { /* ignore */ }
        if (hidden && !on && !open) { card.hidden = true; return; }
        card.hidden = false;

        const needInstallFirst = isIOS && !installed();
        let body;
        const perm = window.Notification ? Notification.permission : 'default';
        if (needInstallFirst && !on) {
            body = installHelp();
        } else if (!supported) {
            body = `<p class="muted small">הדפדפן הזה לא תומך בהתראות. בטלפון: פתח את הניהול ב-Chrome (אנדרואיד) או ב-Safari (אייפון).</p>`;
        } else if (on) {
            body = `<div class="push-prefs">${KINDS.map(([k, label]) => `<label><input type="checkbox" data-pref="${k}" ${row.prefs?.[k] !== false ? 'checked' : ''}> ${label}</label>`).join('')}</div>
                <div class="push-actions"><button class="btn" data-push="test">🔔 שלח התראת בדיקה</button><button class="btn ghost" data-push="off">כבה במכשיר הזה</button></div>
                ${installHelp()}`;
        } else if (perm === 'denied') {
            body = `<p>ההתראות חסומות בדפדפן הזה. כדי לאפשר: לחץ על סמל המנעול ליד הכתובת, או בהגדרות הטלפון תחת Elyashop, ואשר התראות. אחר כך רענן את הדף.</p>`;
        } else {
            body = `<p class="muted small">קבל התראה לטלפון ברגע שנכנסת הזמנה, שמתקבל תשלום, או שלקוח בוואטסאפ מחכה לך. בנוסף למייל.</p>
                <div class="push-actions"><button class="btn primary" data-push="on">🔔 הפעל התראות במכשיר הזה</button></div>
                ${installHelp()}`;
        }

        const summary = on ? `<span class="push-ok">✓ התראות פעילות ב-${esc(row.device || 'מכשיר הזה')}</span>` : `<span class="muted small">${isMobile ? 'הניהול כאפליקציה בטלפון, עם התראות' : 'התראות להזמנות ולוואטסאפ'}</span>`;
        const collapsed = on && !open;
        card.innerHTML = `<div class="push-head">
                <h2>📱 אפליקציה והתראות</h2>${summary}
                <span class="push-head-btns">${on ? `<button class="btn ghost small" data-push="toggle">${collapsed ? 'הגדרות' : 'סגור'}</button>` : `<button class="btn ghost small" data-push="hide" title="הסתר">✕</button>`}</span>
            </div>${collapsed ? '' : `<div class="push-body">${body}</div>`}`;
    }

    document.addEventListener('click', e => {
        const b = e.target.closest('#push-card [data-push]');
        if (!b) return;
        const a = b.dataset.push;
        if (a === 'toggle') { open = !open; render(); return; }
        if (a === 'hide') { try { localStorage.setItem(HIDE_KEY, '1'); } catch { /* ignore */ } render(); toast('אפשר להפעיל התראות מאוחר יותר מ"הגדרות"'); return; }
        if (a === 'install' && installEvt) { installEvt.prompt(); installEvt.userChoice.finally(() => { installEvt = null; render(); }); return; }
        busy(b, async () => {
            try {
                if (a === 'on') await enable();
                else if (a === 'off') await disable();
                else if (a === 'test') await test(false);
            } catch (err) { toast(String(err?.message || err), true); }
        });
    });
    document.addEventListener('change', e => {
        const c = e.target.closest('#push-card [data-pref]');
        if (c && row) setPref(c.dataset.pref, c.checked);
    });

    // כפתור בהגדרות להחזרת הכרטיס אם הוסתר
    window.ELYA_PUSH = { show() { try { localStorage.removeItem(HIDE_KEY); } catch { /* ignore */ } open = true; A.goTab('dashboard'); render(); $('#push-card').scrollIntoView({ behavior: 'smooth' }); } };
})();
