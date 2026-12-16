// Shipper בניהול: מחיר משלוח לכל הזמנה ומעקב אחרי החבילה.
// לא מזמין שליח ולא מחייב: ההזמנה עצמה נעשית באתר של Shipper.
(function () {
    'use strict';
    const A = () => window.ELYA_ADMIN;
    const SITE = 'https://shipper-global.com/he';
    const cur = () => '₪';
    const money = v => cur() + (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL');
    const STATUS = {
        UNKNOWN: 'לא ידוע עדיין', CREATED: 'נוצר, מחכה לאיסוף', TRANSIT: 'בדרך', OUT_FOR_DELIVERY: 'יצא למסירה',
        DELIVERED: 'נמסר ✅', DELIVERY_PROBLEM: 'בעיה במסירה ⚠️', FAILURE: 'נכשל ⚠️', RETURNED: 'חזר אליך',
        SUCCESS: 'הוזמן', CARRIER_WAITING: 'מחכה לחברת השליחויות', CARRIER_ERROR: 'שגיאה אצל חברת השליחויות', CANCELED: 'בוטל'
    };
    const PICKUP = { PENDING: 'איסוף ממתין', CONFIRMED: 'איסוף אושר', PICKED_UP: 'נאסף', EXPIRED: 'האיסוף פג', ERROR: 'שגיאה באיסוף', CANCELED: 'איסוף בוטל' };
    const fmt = d => { try { return new Date(d).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

    // כפתורים בכרטיס ההזמנה (נקרא מתוך admin.js)
    window.ElyaShipper = {
        buttons(o) {
            if (o.delivery === 'pickup') return '';
            // בלי בדיקת מחיר מראש (הוא שולח תמיד בדואר ישראל). הכפתור מעתיק את פרטי הלקוח ופותח את Shipper.
            return `<a class="btn small" href="${SITE}" target="_blank" rel="noopener" data-shipper-open title="מעתיק את פרטי הלקוח ופותח את Shipper. ההזמנה עצמה נעשית שם">📦 להזמין ב-Shipper</a>
                <button type="button" class="btn small" data-shipper-track title="מושך מ-Shipper את מספר המעקב ואיפה החבילה">🔄 מעקב</button>`;
        },
        box(o) { return o.delivery === 'pickup' ? '' : '<div class="shipper-box" hidden></div>'; }
    };

    async function invoke(body) {
        const { data, error } = await A().db.functions.invoke('shipper', { body });
        if (error) {
            let msg = error.message || 'שגיאה';
            try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; } catch { /* ignore */ }
            throw new Error(msg);
        }
        if (data && data.ok === false) throw Object.assign(new Error(data.error || 'שגיאה'), { data });
        return data;
    }
    const orderOf = el => { const card = el.closest('.order'); const o = (A().state().orders || []).find(x => String(x.id) === card.dataset.id); return { card, id: o ? o.id : Number(card.dataset.id), o }; };
    const show = (card, html) => { const b = card.querySelector('.shipper-box'); if (!b) return; b.hidden = false; b.innerHTML = html; };

    function copyText(o) {
        return [o.customer_name, o.phone, o.street ? [o.street, o.city].filter(Boolean).join(', ') : [o.address, o.city].filter(Boolean).join(', '), o.email || '', `הזמנה ${o.order_number}`].filter(Boolean).join('\n');
    }

    // box: גודל החבילה להזמנה הזאת (מהשדות בתיבה). בלי box, Shipper מקבל את ברירת המחדל מההגדרות.
    async function quote(btn, box) {
        const { card, id, o } = orderOf(btn);
        if (!box) show(card, '<p class="muted small">מבקש מחיר מ-Shipper…</p>');
        await A().busy(btn, async () => {
            try {
                const r = await invoke({ action: 'quote', orderId: id, ...(box ? { box } : {}) });
                const rows = (r.rates || []).slice(0, 6).map((x, i) => `
                    <li class="${i === 0 ? 'best' : ''}"><b>${A().esc(money(x.amount))}</b> · ${A().esc(x.carrier)}${x.service ? ' · ' + A().esc(x.service) : ''}${x.days ? ` · ${Number(x.days) === 1 ? 'יום אחד' : A().esc(x.days) + ' ימים'}` : ''}${i === 0 ? ' <span class="pill paid">הכי זול</span>' : ''}</li>`).join('');
                const charged = o && Number(o.shipping) > 0 ? `הלקוח שילם ${money(o.shipping)} על המשלוח.` : 'המשלוח היה חינם ללקוח.';
                show(card, `
                    <div class="shp-head">💲 מחירי משלוח ל${A().esc(o?.city || 'הלקוח')}</div>
                    <div class="shp-size small">חבילה:
                        <label>אורך <input type="number" min="1" step="1" data-box="length" value="${A().esc(r.box.length)}"></label>
                        <label>רוחב <input type="number" min="1" step="1" data-box="width" value="${A().esc(r.box.width)}"></label>
                        <label>גובה <input type="number" min="1" step="1" data-box="height" value="${A().esc(r.box.height)}"></label> ס"מ
                        <label>משקל <input type="number" min="0.1" step="0.1" data-box="weight" value="${A().esc(r.box.weight)}"></label> ק"ג
                        <button type="button" class="btn small" data-shipper-requote>🔄 מחיר לגודל הזה</button>
                    </div>
                    ${rows ? `<ul class="shp-rates">${rows}</ul>` : '<p class="muted small">Shipper לא החזיר מחירים לכתובת הזאת. כדאי לבדוק שהעיר והרחוב כתובים נכון.</p>'}
                    <p class="small muted">${A().esc(charged)} זה רק מחיר: כלום לא הוזמן ולא חויב.</p>
                    <div class="order-actions">
                        <button type="button" class="btn small" data-shipper-copy>📋 להעתיק את פרטי הלקוח</button>
                        <a class="btn small primary" href="${SITE}" target="_blank" rel="noopener">📦 להזמין ב-Shipper</a>
                    </div>`);
            } catch (e) {
                const d = e.data || {};
                show(card, `<p class="small" style="color:#c53030">${A().esc(e.message)}</p>${d.needsFrom ? '<p class="small"><a href="#settings">לפתוח את ההגדרות</a></p>' : ''}`);
            }
        });
    }

    async function track(btn) {
        const { card, id, o } = orderOf(btn);
        show(card, '<p class="muted small">בודק ב-Shipper…</p>');
        await A().busy(btn, async () => {
            try {
                const r = await invoke({ action: 'track', orderId: id });
                if (!r.found) { show(card, '<p class="small muted">לא מצאתי ב-Shipper משלוח שהוזמן להזמנה הזאת. מחפשים לפי מספר המעקב או לפי הטלפון של הלקוח.</p>'); return; }
                if (o && r.saved?.length) { if (r.saved.includes('tracking_number')) o.tracking_number = r.tracking_number; if (r.saved.includes('tracking_url')) o.tracking_url = r.tracking_url; }
                const ev = (r.events || []).map(x => `<li><span class="muted">${A().esc(fmt(x.date))}</span> ${A().esc(x.text)}${x.city ? ' · ' + A().esc(x.city) : ''}</li>`).join('');
                show(card, `
                    <div class="shp-head">🚚 ${A().esc(STATUS[r.status] || r.status || 'הוזמן')}${r.pickup ? ` <span class="muted small">· ${A().esc(PICKUP[r.pickup] || r.pickup)}</span>` : ''}</div>
                    <div class="small">${A().esc(r.carrier || '')} · מספר מעקב <b dir="ltr">${A().esc(r.tracking_number)}</b>${r.tracking_url ? ` · <a href="${A().esc(r.tracking_url)}" target="_blank" rel="noopener">מעקב אצל חברת השליחויות</a>` : ''}</div>
                    ${ev ? `<ul class="shp-ev">${ev}</ul>` : ''}
                    ${r.saved?.length ? '<p class="small">✅ מספר המעקב נשמר בהזמנה.</p>' : ''}`);
                if (r.saved?.length) {
                    const n = card.querySelector('[data-track-num]'), u = card.querySelector('[data-track-url]');
                    if (n && !n.value) n.value = r.tracking_number || '';
                    if (u && !u.value) u.value = r.tracking_url || '';
                }
            } catch (e) { show(card, `<p class="small" style="color:#c53030">${A().esc(e.message)}</p>`); }
        });
    }

    document.addEventListener('click', async e => {
        const q = e.target.closest('[data-shipper-quote]'); if (q) { e.preventDefault(); quote(q); return; }
        const rq = e.target.closest('[data-shipper-requote]');
        if (rq) {
            e.preventDefault();
            const box = {}; rq.closest('.shp-size').querySelectorAll('[data-box]').forEach(i => { const v = Number(i.value); if (v > 0) box[i.dataset.box] = v; });
            quote(rq, box); return;
        }
        const t = e.target.closest('[data-shipper-track]'); if (t) { e.preventDefault(); track(t); return; }
        const op = e.target.closest('[data-shipper-open]');
        if (op && op.closest('.order')) {
            const { o } = orderOf(op);
            try { await navigator.clipboard.writeText(copyText(o || {})); A().toast('פרטי הלקוח הועתקו. מדביקים אותם ב-Shipper'); } catch { /* the link still opens */ }
            return;
        }
        const c = e.target.closest('[data-shipper-copy]');
        if (c) {
            const { o } = orderOf(c);
            try { await navigator.clipboard.writeText(copyText(o || {})); A().toast('הפרטים הועתקו. מדביקים אותם באתר של Shipper'); }
            catch { A().toast('ההעתקה לא הצליחה בדפדפן הזה', true); }
        }
    });

    // ---------- הגדרות: כתובת האיסוף וגודל החבילה (רק למנהל, לא מוצג באתר) ----------
    const F = ['city', 'street', 'length', 'width', 'height', 'weight'];
    async function loadSettings() {
        const host = document.getElementById('shipper-settings');
        if (!host || !A()) return;
        const { data } = await A().db.from('site_config').select('value').eq('key', 'shipper').maybeSingle();
        const v = data?.value || {};
        F.forEach(k => { const el = document.getElementById('sh-' + k); if (el) el.value = v[k] ?? ''; });
        const st = document.getElementById('sh-status');
        try {
            const r = await invoke({ action: 'status' });
            st.innerHTML = r.configured ? '✅ Shipper מחובר.' : '⚪ Shipper עוד לא מחובר: יוצרים אפליקציה באתר שלהם ושמים את המפתח ב-Supabase בשם SHIPPER_TOKEN.';
        } catch { st.textContent = ''; }
    }
    document.addEventListener('click', e => {
        if (!e.target.closest('#sh-save')) return;
        e.preventDefault();
        const val = {};
        F.forEach(k => { const el = document.getElementById('sh-' + k); val[k] = el ? el.value.trim() : ''; });
        ['length', 'width', 'height', 'weight'].forEach(k => { val[k] = Number(val[k]) > 0 ? Number(val[k]) : ''; });
        if (val.street && !/\d/.test(val.street)) { A().toast('ברחוב צריך גם מספר בית, למשל: הרצל 12', true); return; }
        A().busy(e.target, async () => {
            const { error } = await A().db.from('site_config').upsert({ key: 'shipper', value: val, updated_at: new Date().toISOString() });
            if (error) return A().fail(error, 'שמירת פרטי Shipper');
            A().toast('פרטי Shipper נשמרו');
        });
    });
    const start = () => { if (window.ELYA_ADMIN) loadSettings(); else setTimeout(start, 400); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
