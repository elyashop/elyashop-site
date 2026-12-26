/* Elyashop ניהול — כניסות והזמנות לפי פרסום, מהמונה של האתר עצמו (campaign_visits). לא תלוי ב-Google Analytics ולא משנה בו כלום.
   התקופה הולכת לפי בחירת התקופה של הדשבורד (admin-range.js). */
(function () {
    'use strict';
    const A = () => window.ELYA_ADMIN;
    const box = document.getElementById('camp-body');
    if (!A() || !box) return;
    const esc = A().esc;
    // פרסומים מוכרים מוצגים בשמם, גם כשעוד אין מהם כניסות. פרסום חדש מופיע לבד בשם שבקישור
    const NAMES = { promo_card: '📇 כרטיס מודפס', mibarosh: '🔗 מי בראש', meta: '📣 מטא', whatsapp: '💬 ווטסאפ' };
    const ALWAYS = ['promo_card', 'mibarosh'];
    const START = '2026-12-26'; // המונה התחיל לעבוד
    const group = s => /^meta(\.|$)/.test(s) ? 'meta' : s;
    let want = 0, ready = false;

    async function load() {
        if (!ready) return;
        const r = window.ElyaRange.get('dash', '30'), my = ++want;
        const from = new Date(r.from + 'T00:00:00'), to = new Date(r.to + 'T00:00:00');
        to.setDate(to.getDate() + 1);
        const { data, error } = await A().db.rpc('campaign_report', { p_from: from.toISOString(), p_to: to.toISOString() });
        if (my !== want) return;
        document.getElementById('camp-note').textContent = r.label;
        if (error) { box.innerHTML = '<p class="muted">לא הצלחתי לטעון את הכניסות. נסו לרענן את הדף.</p>'; return; }
        const m = new Map(ALWAYS.map(k => [k, { visits: 0, people: 0, orders: 0 }]));
        const at = k => { if (!m.has(k)) m.set(k, { visits: 0, people: 0, orders: 0 }); return m.get(k); };
        for (const x of data || []) { const t = at(group(x.source)); t.visits += Number(x.visits); t.people += Number(x.people); }
        for (const o of A().state().orders || []) {
            const d = new Date(o.created_at);
            if (o.source && o.status !== 'cancelled' && d >= from && d < to) at(group(String(o.source))).orders++;
        }
        const list = [...m].sort((a, b) => b[1].visits - a[1].visits || b[1].orders - a[1].orders), max = Math.max(1, ...list.map(x => x[1].visits));
        const visits = n => n === 1 ? 'כניסה אחת' : n + ' כניסות', orders = n => n === 1 ? 'הזמנה אחת' : n + ' הזמנות';
        box.innerHTML = list.map(([k, t]) => `<div class="rank"><span>${esc(NAMES[k] || k)}</span><b>${visits(t.visits)} · ${orders(t.orders)}</b>
                <small class="muted">${t.people === 1 ? 'מבקר חדש אחד' : t.people + ' מבקרים חדשים'} מהפרסום</small><div class="meter"><i style="width:${Math.round(t.visits / max * 100)}%"></i></div></div>`).join('') +
            `<p class="muted small">נספר באתר עצמו, מיד עם הכניסה${r.from < START ? ', החל מ-26.12.26' : ''}. כמה כניסות מאותו פרסום ומאותו דפדפן בתוך חצי שעה נספרות כאחת. המספרים לא יהיו זהים לאלה של Google Analytics למעלה: גוגל סופר בשיטה אחרת, מתעדכן באיחור ולא רואה את מי שחוסם אותו.</p>`;
    }
    document.addEventListener('elya:ready', () => { ready = true; load(); });
    if ((A().state().products || []).length) { ready = true; load(); } // הנתונים נטענו לפני שהקובץ הזה הגיע
    document.addEventListener('elya:range', e => { if (e.detail.scope === 'dash') load(); });
    document.addEventListener('elya:tab', e => { if (e.detail === 'dashboard') load(); });
})();
