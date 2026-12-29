// Shipper בניהול: מחיר, הזמנת משלוח עם איסוף, ומעקב אחרי החבילה.
// הזמנה מחייבת את אמצעי התשלום השמור ב-Shipper, ורק אחרי אישור עם המחיר המדויק.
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
            return `<button type="button" class="btn small" data-shipper-form title="מחיר, איסוף והזמנת משלוח בלי לצאת מהניהול">📦 להזמין משלוח</button>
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

    // ---------- הזמנת משלוח: כתובת וגודל ← מחיר ואיסוף ← אישור וחיוב ----------
    const forms = new Map(); // מה שמולא לכל הזמנה, עד שמזמינים או עוזבים את העמוד
    let boxDefaults = {};
    const e2 = s => A().esc(s ?? '');
    const isPost = r => /דואר|israel\s*post/i.test(`${r.carrier} ${r.service}`);
    const outLink = `<a class="btn small" href="${SITE}" target="_blank" rel="noopener" data-shipper-open title="מעתיק את פרטי הלקוח ופותח את Shipper">האתר של Shipper ↗</a>`;
    // יום העסקים הבא בישראל (בלי שישי ושבת)
    function nextDay() {
        const d = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }) + 'T12:00:00Z');
        do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() > 4);
        return d.toISOString().slice(0, 10);
    }
    function openForm(btn) {
        const { card, id, o } = orderOf(btn);
        if (!o) return;
        const f = forms.get(id) || { city: o.city || '', street: o.street || '', street2: o.notes || '', length: boxDefaults.length || 25, width: boxDefaults.width || 20, height: boxDefaults.height || 10, weight: boxDefaults.weight || 1 };
        forms.set(id, f);
        f.q = null;
        renderForm(card, o, f);
    }
    function renderForm(card, o, f, msg) {
        const n = (k, l, step) => `<label>${l} <input type="number" min="${step}" step="${step}" data-shp="${k}" value="${e2(f[k])}"></label>`;
        const warn = [
            o.payment_status !== 'paid' ? 'ההזמנה עוד לא סומנה כשולמה.' : '',
            o.tracking_number ? `כבר יש להזמנה מספר מעקב (${o.tracking_number}). הזמנה מכאן תפתח משלוח נוסף.` : ''
        ].filter(Boolean);
        show(card, `
            <div class="shp-head">📦 משלוח ל${e2(o.customer_name)}</div>
            ${warn.map(w => `<p class="small shp-warn">⚠️ ${e2(w)}</p>`).join('')}
            <div class="shp-form">
                <label>עיר<input data-shp="city" maxlength="30" value="${e2(f.city)}"></label>
                <label>רחוב ומספר בית<input data-shp="street" maxlength="35" value="${e2(f.street)}"></label>
                <label>דירה, קומה, כניסה<input data-shp="street2" maxlength="35" value="${e2(String(f.street2).slice(0, 35))}"></label>
            </div>
            ${String(f.street2).length > 35 ? `<p class="small shp-warn">⚠️ ההערה של הלקוח ארוכה מ-35 תווים. צריך להשאיר בשדה רק את הדירה והקומה: ${e2(f.street2)}</p>` : ''}
            <div class="shp-size small">חבילה: ${n('length', 'אורך', 1)} ${n('width', 'רוחב', 1)} ${n('height', 'גובה', 1)} ס"מ ${n('weight', 'משקל', 0.1)} ק"ג</div>
            ${msg ? `<p class="small shp-err">${e2(msg)}</p>` : ''}
            <div class="order-actions"><button type="button" class="btn small primary" data-shipper-quote>להמשיך למחיר</button>${outLink}<button type="button" class="btn small" data-shipper-close>סגירה</button></div>
            <p class="small muted">בשלב הזה כלום לא מוזמן ולא מחויב.</p>`);
    }
    const readForm = (card, f) => card.querySelectorAll('.shipper-box [data-shp]').forEach(i => { f[i.dataset.shp] = i.value.trim(); });

    async function quote(btn) {
        const { card, id, o } = orderOf(btn), f = forms.get(id);
        if (!o || !f) return;
        readForm(card, f);
        if (!/\d/.test(f.street)) return renderForm(card, o, f, 'ברחוב צריך גם מספר בית, למשל: הרצל 12');
        await A().busy(btn, async () => {
            btn.textContent = 'מבקש מחיר…';
            try {
                const box = {}; ['length', 'width', 'height', 'weight'].forEach(k => { if (Number(f[k]) > 0) box[k] = Number(f[k]); });
                const r = await invoke({ action: 'quote', orderId: id, box, to: { city: f.city, street: f.street, street2: f.street2 } });
                if (!r.shipmentId || !(r.rates || []).length) return renderForm(card, o, f, 'Shipper לא החזיר מחירים לכתובת הזאת. כדאי לבדוק שהעיר והרחוב כתובים נכון.');
                f.q = r;
                f.rate = (r.rates.find(isPost) || r.rates[0]).id;
                f.date = f.date || nextDay();
                f.from = f.from || r.pickup.from; f.till = f.till || r.pickup.to; f.instr = f.instr ?? r.pickup.instructions;
                renderRates(card, o, f);
            } catch (e) {
                renderForm(card, o, f, e.message);
                if (e.data?.needsFrom) card.querySelector('.shipper-box').insertAdjacentHTML('beforeend', '<p class="small"><a href="#settings">לפתוח את ההגדרות</a></p>');
            }
        });
    }
    const chosen = f => f.q.rates.find(r => r.id === f.rate);
    function renderRates(card, o, f, msg) {
        const r = f.q, list = r.rates.slice(0, 6), post = r.rates.find(isPost);
        if (post && !list.includes(post)) list.push(post);
        show(card, `
            <div class="shp-head">${e2([f.street, f.street2, f.city].filter(Boolean).join(', '))}</div>
            ${r.street2Kept ? '' : '<p class="small shp-warn">⚠️ Shipper לא החזיר את פרטי הדירה, אז ייתכן שהם לא יופיעו על החבילה. כדאי להזמין את המשלוח הזה באתר שלהם.</p>'}
            <div class="shp-rates2">${list.map(x => `<label><input type="radio" name="shp-rate-${o.id}" data-shp="rate" value="${e2(x.id)}" ${x.id === f.rate ? 'checked' : ''}> <b>${e2(money(x.amount))}</b> · ${e2(x.carrier)}${x.service ? ' · ' + e2(x.service) : ''}${x.days ? ` · ${Number(x.days) === 1 ? 'יום אחד' : e2(x.days) + ' ימים'}` : ''}</label>`).join('')}</div>
            <div class="shp-form">
                <label>יום האיסוף<input type="date" data-shp="date" value="${e2(f.date)}"></label>
                <label>משעה<input type="time" data-shp="from" value="${e2(f.from)}"></label>
                <label>עד שעה<input type="time" data-shp="till" value="${e2(f.till)}"></label>
                <label>הערה לשליח<input data-shp="instr" maxlength="80" value="${e2(f.instr)}"></label>
            </div>
            <p class="small muted">${r.pickup.known ? 'השעות לפי המשלוח האחרון שהזמנת.' : 'לא מצאתי משלוח קודם, אז כדאי לבדוק שהשעות מתאימות.'} ${Number(o.shipping) > 0 ? `הלקוח שילם ${e2(money(o.shipping))} על המשלוח.` : 'המשלוח היה חינם ללקוח.'}</p>
            ${msg ? `<p class="small shp-err">${e2(msg)}</p>` : ''}
            <div class="order-actions"><button type="button" class="btn small primary" data-shipper-book>להזמין ולחייב ${e2(money(chosen(f).amount))}</button><button type="button" class="btn small" data-shipper-form>חזרה לכתובת</button><button type="button" class="btn small" data-shipper-close>סגירה</button></div>`);
    }
    const readRates = (card, f) => card.querySelectorAll('.shipper-box [data-shp]').forEach(i => { if (i.type !== 'radio') f[i.dataset.shp] = i.value.trim(); else if (i.checked) f.rate = i.value; });

    async function book(btn, again, why) {
        const { card, id, o } = orderOf(btn), f = forms.get(id);
        if (!o || !f || !f.q) return;
        readRates(card, f);
        const x = chosen(f);
        if (!f.date || !f.from || !f.till) return renderRates(card, o, f, 'צריך לבחור יום ושעות לאיסוף');
        const day = new Date(f.date + 'T12:00:00Z').toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: 'UTC' });
        if (!confirm(`${again ? `${why || 'להזמנה הזאת כבר יש משלוח.'}\nלהזמין משלוח נוסף?\n\n` : 'להזמין את המשלוח?\n\n'}${o.customer_name}\n${[f.street, f.street2, f.city].filter(Boolean).join(', ')}\n${x.carrier}${x.service ? ' · ' + x.service : ''}\nאיסוף: ${day}, ${f.from}–${f.till}\n\nיחויב עכשיו: ${money(x.amount)} באמצעי התשלום השמור ב-Shipper.`)) return;
        let retry = '';
        await A().busy(btn, async () => {
            btn.textContent = 'מזמין… לא לסגור';
            try {
                const r = await invoke({ action: 'book', orderId: id, shipmentId: f.q.shipmentId, rateId: x.id, amount: x.amount, date: f.date, from: f.from, to: f.till, instructions: f.instr, ...(again ? { again: true } : {}) });
                forms.delete(id);
                if (r.saved) {
                    o.admin_notes = [o.admin_notes, r.note].filter(Boolean).join('\n');
                    const nt = card.querySelector('[data-notes]'); if (nt) nt.value = o.admin_notes;
                    if (r.tracking_number && !o.tracking_number) {
                        o.tracking_number = r.tracking_number; if (r.tracking_url && !o.tracking_url) o.tracking_url = r.tracking_url;
                        const n = card.querySelector('[data-track-num]'), u = card.querySelector('[data-track-url]');
                        if (n) n.value = o.tracking_number; if (u) u.value = o.tracking_url || '';
                    }
                }
                show(card, `
                    <div class="shp-head">✅ המשלוח הוזמן · ${e2(money(r.amount))}</div>
                    <div class="small">${e2(r.carrier)} · איסוף ${e2(day)}, ${e2(f.from)}–${e2(f.till)}${r.pickup ? ` · ${e2(PICKUP[r.pickup] || r.pickup)}` : ''}</div>
                    <div class="small">${r.tracking_number ? `מספר מעקב <b dir="ltr">${e2(r.tracking_number)}</b>` : 'מספר המעקב עוד לא התקבל. לוחצים על "מעקב" בעוד כמה דקות.'}</div>
                    ${r.saved ? '' : '<p class="small shp-warn">⚠️ המשלוח הוזמן, אבל הפרטים לא נשמרו בהזמנה. לא להזמין שוב.</p>'}
                    <div class="order-actions">${labelBtn(r.label)}</div>`);
            } catch (e) {
                const d = e.data;
                if (d && d.already && !again) { retry = e.message; return; }
                // אין תשובה ברורה (גם כשהחיבור נפל באמצע): לא מציעים לנסות שוב
                if (!d || d.unknown) { forms.delete(id); show(card, `<p class="small shp-err"><b>${e2(d ? e.message : 'החיבור נפל באמצע, ולא ברור אם המשלוח הוזמן. לא לנסות שוב: קודם לבדוק באתר של Shipper.')}</b></p><div class="order-actions">${outLink}</div>`); return; }
                renderRates(card, o, f, e.message);
            }
        });
        if (retry) { renderRates(card, o, f); const b2 = card.querySelector('[data-shipper-book]'); if (b2) book(b2, true, retry); }
    }
    const labelBtn = u => /^https:\/\//.test(u || '') ? `<a class="btn small primary" href="${e2(u)}" target="_blank" rel="noopener">🖨️ הדפסת התווית</a>` : `<span class="small muted">את התווית מדפיסים מהאתר של Shipper:</span>${outLink}`;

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
                    ${/^https:\/\//.test(r.label || '') ? `<div class="order-actions">${labelBtn(r.label)}</div>` : ''}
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
        const fm = e.target.closest('[data-shipper-form]'); if (fm) { e.preventDefault(); openForm(fm); return; }
        const bk = e.target.closest('[data-shipper-book]'); if (bk) { e.preventDefault(); book(bk); return; }
        const cl = e.target.closest('[data-shipper-close]'); if (cl) { const b = cl.closest('.shipper-box'); b.hidden = true; b.innerHTML = ''; return; }
        const t = e.target.closest('[data-shipper-track]'); if (t) { e.preventDefault(); track(t); return; }
        const op = e.target.closest('[data-shipper-open]');
        if (op && op.closest('.order')) {
            const { o } = orderOf(op);
            try { await navigator.clipboard.writeText(copyText(o || {})); A().toast('פרטי הלקוח הועתקו. מדביקים אותם ב-Shipper'); } catch { /* the link still opens */ }
            return;
        }
    });

    // בחירת חברת משלוחים אחרת מעדכנת את הסכום בכפתור
    document.addEventListener('change', e => {
        const i = e.target.closest('.shipper-box [data-shp="rate"]'); if (!i) return;
        const { card, id } = orderOf(i), f = forms.get(id); if (!f || !f.q) return;
        f.rate = i.value;
        const b = card.querySelector('[data-shipper-book]'); if (b) b.textContent = `להזמין ולחייב ${money(chosen(f).amount)}`;
    });

    // ---------- הגדרות: כתובת האיסוף וגודל החבילה (רק למנהל, לא מוצג באתר) ----------
    const F = ['city', 'street', 'length', 'width', 'height', 'weight'];
    async function loadSettings() {
        const host = document.getElementById('shipper-settings');
        if (!host || !A()) return;
        const { data } = await A().db.from('site_config').select('value').eq('key', 'shipper').maybeSingle();
        const v = data?.value || {};
        boxDefaults = v;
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
            boxDefaults = val;
            A().toast('פרטי Shipper נשמרו');
        });
    });
    const start = () => { if (window.ELYA_ADMIN) loadSettings(); else setTimeout(start, 400); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
