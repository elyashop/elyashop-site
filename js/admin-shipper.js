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
        box(o) { return o.delivery === 'pickup' ? '' : `<div class="shp-live small" data-live="${Number(o.id)}">${live(o.id)}</div><div class="shipper-box" hidden></div>`; }
    };

    // המצב האחרון מהבדיקה האוטומטית (פונקציית ali-api, פעם ביומיים)
    const parcels = new Map();
    const LIVE = { created: 'מחכה לאיסוף', transit: 'בדרך', pickup: 'מחכה בנקודת איסוף', out: 'יצא למסירה', delivered: 'נמסר ✅', problem: 'בעיה במשלוח ⚠️', none: '', unpaid: '', cancelled: 'בוטל' };
    function live(id) {
        const x = parcels.get(Number(id)); if (!x || !LIVE[x.status]) return '';
        const esc = A().esc;
        return `🚚 <b>${esc(LIVE[x.status])}</b>${x.status_text ? ` · ${esc(x.status_text)}` : ''}${x.stale_at ? ' · <b>אין שינוי הרבה זמן</b>' : ''} <span class="muted">(נבדק ${esc(fmt(x.checked_at))})</span>`;
    }
    async function loadParcels() {
        const { data } = await A().db.from('parcels').select('ref_id,status,status_text,stale_at,checked_at,changed_at').eq('kind', 'customer').order('changed_at', { ascending: true }).limit(300);
        (data || []).forEach(x => parcels.set(Number(x.ref_id), x));
        document.querySelectorAll('[data-live]').forEach(el => { el.innerHTML = live(el.dataset.live); });
    }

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
    function openForm(btn) {
        const { card, id, o } = orderOf(btn);
        if (!o) return;
        const f = forms.get(id) || { city: o.city || '', street: o.street || '', street2: o.notes || '', length: boxDefaults.length || 25, width: boxDefaults.width || 20, height: boxDefaults.height || 10, weight: boxDefaults.weight || 1 };
        forms.set(id, f);
        f.q = null;
        renderForm(card, o, f);
        if (!f.items) loadPack(card, o, f);
    }

    // ---------- גודל ומשקל אוטומטיים, לפי מידות הקופסה של כל מוצר ----------
    async function loadPack(card, o, f) {
        const db = A().db, lines = (o.items || []).map(i => ({ vid: i.variant_id, name: i.name + (i.option && i.option !== 'דגם סטנדרטי' ? ' · ' + i.option : ''), qty: Number(i.qty) || 1 }));
        const ids = [...new Set(lines.map(l => l.vid).filter(Boolean))];
        let pr = [];
        if (ids.length) {
            const { data, error } = await db.from('variant_private').select('variant_id,pack_l,pack_w,pack_h,pack_g,pack_est').in('variant_id', ids);
            if (error) { f.packNote = 'לא הצלחתי לטעון את מידות המוצרים. צריך למלא את החבילה ידנית.'; return repaint(card, o, f); }
            pr = data || [];
        }
        const m = new Map(pr.map(x => [x.variant_id, x]));
        f.items = lines.map(l => { const x = m.get(l.vid) || {}; return { ...l, l: x.pack_l, w: x.pack_w, h: x.pack_h, g: x.pack_g, est: !!x.pack_est }; });
        repaint(card, o, f, true);
    }
    // מצייר מחדש בלי לאבד מה שהוקלד, ורק אם עדיין נמצאים בשלב הכתובת
    function repaint(card, o, f, calc) {
        if (f.q || !card.querySelector('[data-shipper-quote]')) return;
        const typed = f.byHand;
        readForm(card, f);
        if (calc && !typed) calcBox(f);
        renderForm(card, o, f);
    }
    const known = x => x.l > 0 && x.w > 0 && x.h > 0 && x.g > 0;
    function calcBox(f) {
        f.auto = false;
        if (!f.items || !f.items.length || !f.items.every(known)) return;
        const b = window.ElyaPack && window.ElyaPack.pack(f.items, { pad: boxDefaults.pad === '' ? undefined : boxDefaults.pad, tare: boxDefaults.tare === '' ? undefined : boxDefaults.tare });
        if (b) { Object.assign(f, b); f.auto = true; f.byHand = false; }
    }
    function packHtml(f) {
        if (f.packNote) return `<p class="small shp-warn">⚠️ ${e2(f.packNote)}</p>`;
        if (!f.items) return '<p class="small muted">מחשב את גודל החבילה…</p>';
        const once = fn => { const seen = new Set(); return f.items.filter(x => x.vid && fn(x) && !seen.has(x.vid) && seen.add(x.vid)); };
        const miss = once(x => !known(x)), est = f.items.some(x => x.vid && known(x) && x.est), rows = f.editPack ? once(() => true) : miss, free = f.items.filter(x => !x.vid);
        const units = f.items.reduce((a, x) => a + x.qty, 0);
        return `${f.auto ? `<p class="small shp-ok">✓ חושב לפי ${units === 1 ? 'הקופסה של המוצר' : units + ' הקופסאות שבהזמנה'}, כולל חומרי אריזה. ${wrap(f)}</p>`
            : f.byHand && !miss.length && !free.length ? '<p class="small muted">מילאת את הגודל בעצמך. <button type="button" class="link" data-shipper-recalc>לחשב לפי המוצרים</button></p>' : ''}
            ${!f.editPack && f.items.some(x => x.vid && known(x)) ? `<p class="small${est ? ' shp-warn' : ' muted'}">${est ? 'המידות של חלק מהמוצרים הן הערכה. כשהקופסה ביד, כדאי למדוד ולשקול פעם אחת. ' : ''}<button type="button" class="link" data-shipper-editpack>📏 לעדכן מידות</button></p>` : ''}
            ${rows.length ? `<div class="shp-miss"><p class="small shp-warn">${miss.length ? '📏 חסרות מידות. מודדים את הקופסה פעם אחת, וזה נשמר לתמיד:' : '📏 כותבים את מה שנמדד. זה מתעדכן בכל הדגמים מאותו סוג:'}</p>
                ${rows.map(x => `<div class="shp-pk" data-vid="${e2(x.vid)}"><b class="small">${e2(x.name)}${known(x) && x.est ? ' (הערכה)' : ''}</b><span class="shp-size small">${[['l', 'אורך'], ['w', 'רוחב'], ['h', 'גובה']].map(([k, l]) => `<label>${l} <input type="number" inputmode="decimal" min="0.5" max="150" step="0.1" data-pk="${k}" value="${e2(x[k])}"></label>`).join(' ')} ס"מ <label>משקל <input type="number" inputmode="numeric" min="1" max="30000" step="1" data-pk="g" value="${e2(x.g)}"></label> גרם</span></div>`).join('')}
                <button type="button" class="btn small" data-shipper-pack>💾 לשמור ולחשב</button></div>` : ''}
            ${free.length ? `<p class="small shp-warn">⚠️ לא נכלל בחישוב: ${e2(free.map(x => x.name).join(', '))}. צריך למלא את גודל החבילה ידנית.</p>` : ''}`;
    }
    // באיזו אריזה להשתמש, לפי הנפח: מעטפה קטנה מכילה מתג אחד, גדולה (28×20) בערך 5 מתגים
    function wrap(f) {
        const vol = f.items.reduce((a, x) => a + x.l * x.w * x.h * x.qty, 0), n = f.items.reduce((a, x) => a + x.qty, 0), sw = 12.5 * 7.7 * 4.4;
        return `הצעה לאריזה: <b>${n === 1 && vol <= sw + 1 ? 'מעטפה מרופדת קטנה' : vol <= sw * 5 ? 'מעטפה מרופדת גדולה' : 'קרטון'}</b>.`;
    }
    async function savePack(btn) {
        const { card, id, o } = orderOf(btn), f = forms.get(id);
        if (!o || !f || !f.items) return;
        const got = [];
        for (const row of card.querySelectorAll('.shp-pk')) {
            const v = {}; row.querySelectorAll('[data-pk]').forEach(i => { v[i.dataset.pk] = Number(i.value); });
            if (!Object.values(v).some(x => x > 0)) continue; // שורה ריקה: מדלגים
            if (![v.l, v.w, v.h].every(x => x >= 0.5 && x <= 150) || !(v.g >= 1 && v.g <= 30000)) return A().toast('צריך אורך, רוחב וגובה בס"מ ומשקל בגרם', true);
            got.push({ vid: row.dataset.vid, ...v, g: Math.round(v.g) });
        }
        if (!got.length) return A().toast('צריך למלא מידות ומשקל', true);
        await A().busy(btn, async () => {
            const db = A().db;
            // אותה קופסה לכל הדגמים של המוצר, חוץ מדגם שכבר נמדד בעצמו
            const a = await db.from('product_variants').select('id,product_id').in('id', got.map(x => x.vid));
            if (a.error) return A().fail(a.error, 'שמירת המידות');
            const s = await db.from('product_variants').select('id,product_id').in('product_id', [...new Set(a.data.map(x => x.product_id))]);
            if (s.error) return A().fail(s.error, 'שמירת המידות');
            const p = await db.from('variant_private').select('variant_id,pack_l,pack_w,pack_h,pack_g,pack_est').not('pack_g', 'is', null);
            if (p.error) return A().fail(p.error, 'שמירת המידות');
            const same = (x, l, w, h, g) => Number(x.pack_l) === Number(l) && Number(x.pack_w) === Number(w) && Number(x.pack_h) === Number(h) && Number(x.pack_g) === Number(g);
            // שורה שנשארה כמו שהייתה לא נחשבת מדידה
            for (let i = got.length - 1; i >= 0; i--) { const o0 = p.data.find(x => x.variant_id === got[i].vid); if (o0 && same(o0, got[i].l, got[i].w, got[i].h, got[i].g)) got.splice(i, 1); }
            if (!got.length) { readForm(card, f); f.editPack = false; renderForm(card, o, f); return A().toast('לא השתנה כלום'); }
            const has = new Set(p.data.filter(x => !x.pack_est).map(x => x.variant_id)), rows = new Map(), now = new Date().toISOString();
            const put = (vid, x) => rows.set(vid, { variant_id: vid, pack_l: x.l, pack_w: x.w, pack_h: x.h, pack_g: x.g, pack_est: false, updated_at: now });
            for (const x of got) { const pid = a.data.find(y => y.id === x.vid)?.product_id; s.data.filter(y => y.product_id === pid && !has.has(y.id) && !rows.has(y.id)).forEach(y => put(y.id, x)); }
            // אותה הערכה = אותו סוג קופסה (למשל לבן ושחור), אז מדידה אחת מספיקה לכולם
            for (const x of got) { const o0 = p.data.find(y => y.variant_id === x.vid); if (o0 && o0.pack_est) p.data.filter(y => y.pack_est && !rows.has(y.variant_id) && same(y, o0.pack_l, o0.pack_w, o0.pack_h, o0.pack_g)).forEach(y => put(y.variant_id, x)); }
            got.forEach(x => put(x.vid, x)); // מה שנמדד במפורש גובר
            const { error } = await db.from('variant_private').upsert([...rows.values()]);
            if (error) return A().fail(error, 'שמירת המידות');
            f.items.forEach(i => { const x = rows.get(i.vid); if (x) Object.assign(i, { l: x.pack_l, w: x.pack_w, h: x.pack_h, g: x.pack_g, est: false }); });
            f.editPack = false;
            // הזמנות אחרות שכבר נפתחו ייטענו מחדש עם המידות החדשות
            forms.forEach((v, k) => { if (k !== id) v.items = null; });
            readForm(card, f); f.byHand = false; calcBox(f); renderForm(card, o, f);
            A().toast('המידות נשמרו');
        });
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
            ${packHtml(f)}
            <div class="shp-size small">חבילה: ${n('length', 'אורך', 1)} ${n('width', 'רוחב', 1)} ${n('height', 'גובה', 1)} ס"מ ${n('weight', 'משקל', 0.1)} ק"ג</div>
            ${msg ? `<p class="small shp-err">${e2(msg)}</p>` : ''}
            <div class="order-actions"><button type="button" class="btn small primary" data-shipper-quote>להמשיך למחיר</button>${outLink}<button type="button" class="btn small" data-shipper-close>סגירה</button></div>
            <p class="small muted">בשלב הזה כלום לא מוזמן ולא מחויב.</p>`);
    }
    const readForm = (card, f) => card.querySelectorAll('.shipper-box [data-shp]').forEach(i => { f[i.dataset.shp] = i.value.trim(); });

    // המחיר מחושב בשרת ברקע ונשמר, והטלפון רק שואל אם הוא מוכן. ניתוק קצר לא מפיל את הבקשה.
    async function askPrice(body, tick) {
        const job = crypto.randomUUID(), t0 = Date.now(), send = () => invoke({ ...body, job });
        let sent = false, tries = 0, last = 0, bad = null;
        const start = () => { tries++; last = Date.now(); send().then(() => { sent = true; }, e => { if (e.data || !/Failed to send|fetch|network/i.test(e.message)) bad = e; }); };
        start();
        while (Date.now() - t0 < 110000) {
            await new Promise(r => setTimeout(r, 1500));
            tick(Math.round((Date.now() - t0) / 1000));
            if (bad) throw bad;
            const { data } = await A().db.from('shipper_quotes').select('result').eq('id', job).maybeSingle();
            if (data && data.result) { if (data.result.ok === false) throw Object.assign(new Error(data.result.error || 'שגיאה'), { data: data.result }); return data.result; }
            if (!data && !sent && tries < 3 && Date.now() - last > 8000) start(); // הבקשה לא הגיעה לשרת. אותו מספר, אז אין כפילות
        }
        throw new Error('Shipper לא עונה כרגע. כדאי לנסות שוב בעוד כמה דקות. כלום לא הוזמן ולא חויב.');
    }
    async function quote(btn) {
        const { card, id, o } = orderOf(btn), f = forms.get(id);
        if (!o || !f) return;
        readForm(card, f);
        if (!/\d/.test(f.street)) return renderForm(card, o, f, 'ברחוב צריך גם מספר בית, למשל: הרצל 12');
        await A().busy(btn, async () => {
            btn.textContent = 'מבקש מחיר…';
            try {
                const box = {}; ['length', 'width', 'height', 'weight'].forEach(k => { if (Number(f[k]) > 0) box[k] = Number(f[k]); });
                const r = await askPrice({ action: 'quote', orderId: id, box, to: { city: f.city, street: f.street, street2: f.street2 } }, s => { btn.textContent = `מבקש מחיר… ${s} שנ'`; });
                if (!r.shipmentId || !(r.rates || []).length) return renderForm(card, o, f, 'Shipper לא החזיר מחירים לכתובת הזאת. כדאי לבדוק שהעיר והרחוב כתובים נכון.');
                f.q = r;
                f.rate = (r.rates.find(isPost) || r.rates[0]).id;
                f.days = {}; f.join = null; f.picks = null; f.date = f.from = f.till = ''; f.instr = f.instr ?? 'חבילה מוכנה לאיסוף';
                if (r.slots) f.days[r.slots.rateId] = r.slots;
                renderRates(card, o, f);
                loadSlots(card, o, f); loadPicks(card, o, f);
            } catch (e) {
                renderForm(card, o, f, e.message);
                if (e.data?.needsFrom) card.querySelector('.shipper-box').insertAdjacentHTML('beforeend', '<p class="small"><a href="#settings">לפתוח את ההגדרות</a></p>');
            }
        });
    }
    // ימי ושעות האיסוף הפנויים אצל החברה שנבחרה, מלוח האיסוף של Shipper
    async function loadSlots(card, o, f, again) {
        const rate = f.rate, q = f.q;
        if (f.days[rate] && !again) return;
        f.days[rate] = null; renderRates(card, o, f);
        let r; try { r = await invoke({ action: 'slots', shipmentId: q.shipmentId, rateId: rate }); } catch (e) { r = { ok: false, error: e.message }; }
        if (f.q !== q) return;
        f.days[rate] = r;
        if (f.rate === rate && card.querySelector('[data-shipper-book]')) { readRates(card, f); renderRates(card, o, f); }
    }
    // איסופים שכבר נקבעו: אפשר למסור לאותו שליח עוד חבילה בלי תוספת. לפי שירות הלקוחות של Shipper (29.12.2026):
    // מזמינים את המשלוח הנוסף כרגיל, ומוסרים אותו לשליח שמגיע ממילא.
    async function openPickups() {
        const { data, error } = await A().db.functions.invoke('shipper-pickups', { body: {} });
        if (error || !data || data.ok === false) throw new Error((data && data.error) || 'לא הצלחתי לבדוק את האיסופים הקיימים');
        return data.pickups || [];
    }
    async function loadPicks(card, o, f) {
        const q = f.q; let list = []; try { list = await openPickups(); } catch { return; /* בלי זה הטופס עובד כרגיל */ }
        if (f.q !== q || !list.length) return;
        f.picks = list;
        if (card.querySelector('[data-shipper-book]')) { readRates(card, f); renderRates(card, o, f); }
    }
    const IL = 'Asia/Jerusalem';
    const pickDate = x => new Date(x.from).toLocaleDateString('en-CA', { timeZone: IL });
    const hm = d => new Date(d).toLocaleTimeString('en-GB', { timeZone: IL, hour: '2-digit', minute: '2-digit' });
    const pickText = x => `${dayName(pickDate(x))}, ${hm(x.from)}–${hm(x.to)}`;
    const picksFor = f => { const c = chosen(f).carrier, seen = new Set(); return (f.picks || []).filter(x => x.carrier === c && +new Date(x.to) > Date.now() && !seen.has(x.from) && seen.add(x.from)); };
    // Shipper דורש מועד איסוף לכל משלוח: לוקחים את הראשון שפנוי מיום האיסוף הקיים והלאה
    const formalSlot = (f, x) => { const s = f.days[f.rate], d = s && s.days && s.days.find(d => d.date >= pickDate(x)); return d ? { date: d.date, ...d.slots[0] } : null; };
    function joinHtml(f) {
        const list = picksFor(f).filter(x => formalSlot(f, x)); if (!list.length) return '';
        return `<div class="shp-join"><b class="small">🤝 כבר נקבע אליך שליח של אותה חברה. למסור לו גם את החבילה הזאת?</b>
            <div class="shp-pick">${list.map(x => `<button type="button" class="btn small${f.join && f.join.from === x.from ? ' primary' : ''}" data-shipper-join="${e2(x.from)}" aria-pressed="${!!f.join && f.join.from === x.from}">${e2(pickText(x))}${x.name ? ` · עם החבילה של ${e2(x.name)}` : ''}</button>`).join('')}</div>
            ${f.join ? `<p class="small">משלמים רק על המשלוח, בלי תוספת על הצירוף. ב-Shipper יירשם גם מועד איסוף משלו (${e2(dayName(f.date))}, ${e2(f.from)}–${e2(f.till)}), כי הם דורשים מועד לכל משלוח. <button type="button" class="link" data-shipper-join="">לקבוע איסוף נפרד</button></p>` : ''}</div>`;
    }
    const dayName = d => new Date(d + 'T12:00:00Z').toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: 'UTC' });
    function slotsHtml(f) {
        const s = f.days[f.rate];
        if (!s) return '<p class="small muted">בודק ב-Shipper אילו ימים ושעות פנויים לאיסוף…</p>';
        if (s.ok === false) return `<p class="small shp-err">לא הצלחתי לקבל את זמני האיסוף: ${e2(s.error)}</p><button type="button" class="btn small" data-shipper-slots>לנסות שוב</button>`;
        if (!s.days.length) return '<p class="small shp-warn">אין כרגע זמני איסוף פנויים אצל החברה הזאת. אפשר לבחור חברה אחרת, או לבדוק באתר של Shipper.</p>';
        const day = s.days.find(d => d.date === f.date), join = joinHtml(f);
        if (f.join) return join;
        return `${join}<p class="small"><b>מתי לאסוף ממך?</b> <span class="muted">אלה הזמנים ש-Shipper מציעים לחברה הזאת.</span></p>
            <div class="shp-pick">${s.days.slice(0, 10).map(d => `<button type="button" class="btn small${d.date === f.date ? ' primary' : ''}" data-shipper-day="${e2(d.date)}" aria-pressed="${d.date === f.date}">${e2(dayName(d.date))}</button>`).join('')}</div>
            ${day ? `<p class="small"><b>באיזו שעה?</b></p><div class="shp-pick">${day.slots.map(t => `<button type="button" class="btn small${t.from === f.from && t.to === f.till ? ' primary' : ''}" data-shipper-time="${e2(t.from)}|${e2(t.to)}" aria-pressed="${t.from === f.from && t.to === f.till}"><span dir="ltr">${e2(t.from)}–${e2(t.to)}</span></button>`).join('')}</div>` : ''}`;
    }
    const chosen = f => f.q.rates.find(r => r.id === f.rate);
    function renderRates(card, o, f, msg) {
        const r = f.q, list = r.rates.slice(0, 6), post = r.rates.find(isPost);
        if (post && !list.includes(post)) list.push(post);
        show(card, `
            <div class="shp-head">${e2([f.street, f.street2, f.city].filter(Boolean).join(', '))}</div>
            ${r.street2Kept ? '' : '<p class="small shp-warn">⚠️ Shipper לא החזיר את פרטי הדירה, אז ייתכן שהם לא יופיעו על החבילה. כדאי להזמין את המשלוח הזה באתר שלהם.</p>'}
            <div class="shp-rates2">${list.map(x => `<label><input type="radio" name="shp-rate-${o.id}" data-shp="rate" value="${e2(x.id)}" ${x.id === f.rate ? 'checked' : ''}> <b>${e2(money(x.amount))}</b> · ${e2(x.carrier)}${x.service ? ' · ' + e2(x.service) : ''}${x.days ? ` · ${Number(x.days) === 1 ? 'יום אחד' : e2(x.days) + ' ימים'}` : ''}</label>`).join('')}</div>
            ${slotsHtml(f)}
            <div class="shp-form"><label>הערה לשליח<input data-shp="instr" maxlength="80" value="${e2(f.instr)}"></label></div>
            <p class="small muted">${Number(o.shipping) > 0 ? `הלקוח שילם ${e2(money(o.shipping))} על המשלוח.` : 'המשלוח היה חינם ללקוח.'}</p>
            ${msg ? `<p class="small shp-err">${e2(msg)}</p>` : ''}
            <div class="order-actions"><button type="button" class="btn small primary" data-shipper-book ${f.from ? '' : 'disabled'}>${f.from ? `להזמין ולחייב ${e2(money(chosen(f).amount))}` : 'קודם לבחור זמן איסוף'}</button><button type="button" class="btn small" data-shipper-form>חזרה לכתובת</button><button type="button" class="btn small" data-shipper-close>סגירה</button></div>`);
    }
    const readRates = (card, f) => card.querySelectorAll('.shipper-box [data-shp]').forEach(i => { if (i.type !== 'radio') f[i.dataset.shp] = i.value.trim(); else if (i.checked) f.rate = i.value; });

    async function book(btn, again, why) {
        const { card, id, o } = orderOf(btn), f = forms.get(id);
        if (!o || !f || !f.q) return;
        readRates(card, f);
        const x = chosen(f);
        if (!f.date || !f.from || !f.till) return renderRates(card, o, f, 'צריך לבחור יום ושעות לאיסוף');
        const day = new Date(f.date + 'T12:00:00Z').toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: 'UTC' }), join = f.join;
        if (!confirm(`${again ? `${why || 'להזמנה הזאת כבר יש משלוח.'}\nלהזמין משלוח נוסף?\n\n` : 'להזמין את המשלוח?\n\n'}${o.customer_name}\n${[f.street, f.street2, f.city].filter(Boolean).join(', ')}\n${x.carrier}${x.service ? ' · ' + x.service : ''}\n${join ? `למסור לשליח שמגיע ב${pickText(join)}` : `איסוף: ${day}, ${f.from}–${f.till}`}\n\nיחויב עכשיו: ${money(x.amount)} באמצעי התשלום השמור ב-Shipper.`)) return;
        let retry = '';
        await A().busy(btn, async () => {
            btn.textContent = 'מזמין… לא לסגור';
            if (join) { // לפני החיוב: האיסוף הקיים עדיין פתוח?
                let list; try { list = await openPickups(); } catch (e) { renderRates(card, o, f, `לא הצלחתי לוודא שהאיסוף הקיים עדיין פתוח, אז לא הזמנתי. ${e.message}`); return; }
                if (!list.some(p => p.from === join.from && p.carrier === join.carrier)) { f.picks = list; f.join = null; f.date = f.from = f.till = ''; renderRates(card, o, f, 'האיסוף הזה כבר לא פתוח. צריך לבחור מועד אחר. כלום לא הוזמן ולא חויב.'); return; }
            }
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
                let noteBad = false;
                if (join) {
                    const line = `🤝 למסור לשליח שמגיע ב${pickText(join)}${join.name ? ` (עם החבילה של ${join.name})` : ''}`;
                    try {
                        const c = await A().db.from('orders').select('admin_notes').eq('id', id).maybeSingle(); if (c.error) throw c.error;
                        const all = [c.data?.admin_notes, line].filter(Boolean).join('\n'), u = await A().db.from('orders').update({ admin_notes: all }).eq('id', id); if (u.error) throw u.error;
                        o.admin_notes = all; const nt = card.querySelector('[data-notes]'); if (nt) nt.value = all;
                    } catch { noteBad = true; }
                }
                show(card, `
                    <div class="shp-head">✅ המשלוח הוזמן · ${e2(money(r.amount))}</div>
                    <div class="small">${e2(r.carrier)}${join ? '' : ` · איסוף ${e2(day)}, ${e2(f.from)}–${e2(f.till)}`}${!join && r.pickup ? ` · ${e2(PICKUP[r.pickup] || r.pickup)}` : ''}</div>
                    ${join ? `<p class="shp-join small"><b>🤝 להדפיס את התווית, להדביק על החבילה ולמסור לשליח שמגיע ב${e2(pickText(join))}.</b>${noteBad ? '<br>⚠️ זה לא נשמר בהערות ההזמנה, כדאי לרשום.' : ''}</p>` : ''}
                    <div class="small">${r.tracking_number ? `מספר מעקב <b dir="ltr">${e2(r.tracking_number)}</b>` : 'מספר המעקב עוד לא התקבל. לוחצים על "מעקב" בעוד כמה דקות.'}</div>
                    ${r.saved ? '' : '<p class="small shp-warn">⚠️ המשלוח הוזמן, אבל הפרטים לא נשמרו בהזמנה. לא להזמין שוב.</p>'}
                    <div class="order-actions">${labelBtn(r.label)}</div>`);
            } catch (e) {
                const d = e.data;
                if (d && d.already && !again) { retry = e.message; return; }
                // אין תשובה ברורה (גם כשהחיבור נפל באמצע): לא מציעים לנסות שוב
                if (!d || d.unknown) { forms.delete(id); show(card, `<p class="small shp-err"><b>${e2(d ? e.message : 'החיבור נפל באמצע, ולא ברור אם המשלוח הוזמן. לא לנסות שוב: קודם לבדוק באתר של Shipper.')}</b></p><div class="order-actions">${outLink}</div>`); return; }
                if (d.slots) { f.days[f.rate] = d.slots; f.join = null; f.date = f.from = f.till = ''; }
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
        const pk = e.target.closest('[data-shipper-pack]'); if (pk) { e.preventDefault(); savePack(pk); return; }
        const rc = e.target.closest('[data-shipper-recalc]');
        if (rc) { const { card, id, o } = orderOf(rc), f = forms.get(id); readForm(card, f); calcBox(f); renderForm(card, o, f); return; }
        const ep = e.target.closest('[data-shipper-editpack]');
        if (ep) { const { card, id, o } = orderOf(ep), f = forms.get(id); readForm(card, f); f.editPack = true; renderForm(card, o, f); return; }
        const fm = e.target.closest('[data-shipper-form]'); if (fm) { e.preventDefault(); openForm(fm); return; }
        const bk = e.target.closest('[data-shipper-book]'); if (bk) { e.preventDefault(); book(bk); return; }
        const dy = e.target.closest('[data-shipper-day],[data-shipper-time],[data-shipper-slots],[data-shipper-join]');
        if (dy) {
            const { card, id, o } = orderOf(dy), f = forms.get(id); if (!f || !f.q) return;
            readRates(card, f);
            if ('shipperJoin' in dy.dataset) {
                f.join = picksFor(f).find(x => x.from === dy.dataset.shipperJoin) || null;
                const t = f.join && formalSlot(f, f.join); if (!t) f.join = null;
                [f.date, f.from, f.till] = t ? [t.date, t.from, t.to] : ['', '', ''];
            } else if (dy.dataset.shipperDay) { f.date = dy.dataset.shipperDay; const t = f.days[f.rate].days.find(d => d.date === f.date).slots; [f.from, f.till] = t.length === 1 ? [t[0].from, t[0].to] : ['', '']; }
            else if (dy.dataset.shipperTime) [f.from, f.till] = dy.dataset.shipperTime.split('|');
            else { loadSlots(card, o, f, true); return; }
            renderRates(card, o, f); return;
        }
        const cl = e.target.closest('[data-shipper-close]'); if (cl) { const b = cl.closest('.shipper-box'); b.hidden = true; b.innerHTML = ''; return; }
        const t = e.target.closest('[data-shipper-track]'); if (t) { e.preventDefault(); track(t); return; }
        const op = e.target.closest('[data-shipper-open]');
        if (op && op.closest('.order')) {
            const { o } = orderOf(op);
            try { await navigator.clipboard.writeText(copyText(o || {})); A().toast('פרטי הלקוח הועתקו. מדביקים אותם ב-Shipper'); } catch { /* the link still opens */ }
            return;
        }
    });

    // מי שמשנה את הגודל ידנית: לא דורסים לו
    document.addEventListener('input', e => {
        const i = e.target.closest('.shipper-box [data-shp]'); if (!i || !['length', 'width', 'height', 'weight'].includes(i.dataset.shp)) return;
        const f = forms.get(orderOf(i).id); if (f) { f.byHand = true; f.auto = false; const ok = i.closest('.shipper-box').querySelector('.shp-ok'); if (ok) ok.remove(); }
    });
    // בחירת חברת משלוחים אחרת מעדכנת את הסכום בכפתור
    document.addEventListener('change', e => {
        const i = e.target.closest('.shipper-box [data-shp="rate"]'); if (!i) return;
        const { card, id, o } = orderOf(i), f = forms.get(id); if (!f || !f.q) return;
        readRates(card, f); f.rate = i.value; f.join = null; f.date = f.from = f.till = ''; // לכל חברה זמנים אחרים
        renderRates(card, o, f); loadSlots(card, o, f);
    });

    // ---------- הגדרות: כתובת האיסוף וגודל החבילה (רק למנהל, לא מוצג באתר) ----------
    const F = ['city', 'street', 'senderPhone', 'length', 'width', 'height', 'weight', 'pad', 'tare'];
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
        ['pad', 'tare'].forEach(k => { val[k] = val[k] !== '' && Number(val[k]) >= 0 ? Number(val[k]) : ''; }); // כאן גם 0 הוא תשובה
        if (val.street && !/\d/.test(val.street)) { A().toast('ברחוב צריך גם מספר בית, למשל: הרצל 12', true); return; }
        if (val.senderPhone && !/^(\+?972|0)5\d{8}$/.test(val.senderPhone.replace(/[\s-]/g, ''))) { A().toast('צריך מספר נייד שמתחיל ב-05', true); return; }
        A().busy(e.target, async () => {
            const { error } = await A().db.from('site_config').upsert({ key: 'shipper', value: val, updated_at: new Date().toISOString() });
            if (error) return A().fail(error, 'שמירת פרטי Shipper');
            boxDefaults = val;
            A().toast('פרטי Shipper נשמרו');
        });
    });
    const start = () => { if (window.ELYA_ADMIN) { loadSettings(); loadParcels(); document.addEventListener('visibilitychange', () => { if (!document.hidden) loadParcels(); }); } else setTimeout(start, 400); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
