/* Elyashop צ'אטים — הזמנות בתוך האפליקציה: לאשר, לשלוח קישור לתשלום, לסמן תשלום, להזין מספר מעקב ולסמן כנשלחה.
   ובתוך כל צ'אט: ההזמנות של אותו לקוח, עם כפתורים שמכינים הודעה בתיבת הכתיבה (שום דבר לא נשלח בלי שתלחץ שליחה). */
(function () {
    'use strict';
    const I = () => window.ElyaInbox;
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = n => '₪' + (Math.round(Number(n || 0) * 100) / 100).toLocaleString('he-IL');
    const fmt = d => new Date(d).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
    const STATUS = { new: 'חדשה', confirmed: 'אושרה', paid: 'שולמה', shipped: 'נשלחה', delivered: 'נמסרה', cancelled: 'בוטלה' };
    const ownRec = () => window.ELYA_OWN_RECEIPTS(O.settings);
    const PAY_VIA = { bit: 'ביט', paybox: 'פייבוקס', transfer: 'העברה בנקאית', cash: 'מזומן', card_phone: 'אשראי בטלפון' };
    const FILTERS = [['new', 'חדשות'], ['confirmed', 'ממתינות לתשלום'], ['paid', 'לשלוח'], ['shipped', 'נשלחו'], ['all', 'הכול']];
    const key9 = p => String(p || '').replace(/\D/g, '').slice(-9);
    const to972 = p => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '972' + d.slice(1); return d; };

    const O = { list: [], loaded: false, loading: null, filter: 'new', q: '', open: null, settings: {}, templates: [], timer: null, stock: [] };

    // ---------- נתונים ----------
    function load() {
        if (O.loading) return O.loading;
        const db = I().db;
        O.loading = Promise.all([
            db.from('orders').select('*').order('created_at', { ascending: false }).limit(400),
            db.from('site_config').select('key,value').in('key', ['settings', 'templates', 'pickup_private']),
            db.from('product_variants').select('id,option,stock,active,products(id,name,active)').not('stock', 'is', null).limit(1000)
        ]).then(([{ data, error }, { data: cfg }, { data: vars }]) => {
            O.loading = null;
            if (error) { I().toast('טעינת ההזמנות נכשלה', true); return false; }
            O.list = data || [];
            for (const r of cfg || []) { if (r.key === 'settings') O.settings = r.value || {}; if (r.key === 'templates') O.templates = Array.isArray(r.value) ? r.value : []; if (r.key === 'pickup_private') O.pickupPrivate = r.value || {}; }
            const th = Number(O.settings.lowStockThreshold ?? 2);
            O.stock = (vars || []).filter(v => v.stock !== null && v.active !== false && v.products && v.products.active !== false && v.stock <= th)
                .sort((a, b) => a.stock - b.stock);
            O.loaded = true;
            badge();
            paintStock();
            return true;
        });
        return O.loading;
    }
    async function refetch(id) {
        const { data } = await I().db.from('orders').select('*').eq('id', id).maybeSingle();
        if (data) { const i = O.list.findIndex(o => o.id === id); if (i >= 0) O.list[i] = data; else O.list.unshift(data); }
        badge();
        return data;
    }
    function badge() {
        const n = O.list.filter(o => o.status === 'new').length;
        const b = $('#orders-badge'); if (b) { b.hidden = !n; b.textContent = n > 99 ? '99+' : n; }
    }
    const byId = id => O.list.find(o => o.id === Number(id));
    const ordersOfPhone = phone => { const k = key9(phone); return k.length === 9 ? O.list.filter(o => key9(o.phone) === k) : []; };

    // ---------- תבניות ----------
    function fill(t, o) {
        const s = O.settings || {};
        const site = String(s.siteUrl || 'https://www.elyashop.net').replace(/\/$/, '');
        const vars = {
            name: String(o.customer_name || '').split(' ')[0], fullName: o.customer_name || '', order: o.order_number || '',
            total: money(o.total), items: (o.items || []).map(i => `• ${i.name} · ${i.option} ×${i.qty}`).join('\n'),
            tracking: o.tracking_number || '—', trackingUrl: o.tracking_url || '',
            statusLink: `${site}/track?o=${o.order_number}`, reviewLink: `${site}/review?o=${encodeURIComponent(o.order_number || '')}&k=${encodeURIComponent(o.review_token || '')}`,
            store: s.storeName || 'Elyashop', whatsapp: s.whatsappDisplay || '', pickupAddress: (O.pickupPrivate || {}).address || s.pickupAddressPrivate || s.pickupAddress || 'נקודת האיסוף'
        };
        return String(t || '').replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
    }
    const tplFor = st => O.templates.find(t => t.autoStatus === st) || O.templates.find(t => t.id === st);
    function trackingText(o) {
        const t = tplFor('shipped');
        if (t) return fill(t.body, o);
        return `היי ${String(o.customer_name || '').split(' ')[0]}, ההזמנה ${o.order_number} יצאה אליך 📦` + (o.tracking_number ? `\nמספר מעקב: ${o.tracking_number}` : '') + (o.tracking_url ? `\n${o.tracking_url}` : '');
    }

    // ---------- שליחה: דרך הצ'אט באפליקציה, או וואטסאפ רגיל אם עברו 24 שעות ----------
    const convOf = o => (I().state.convs || []).find(c => !String(c.phone).startsWith('web:') && key9(c.phone) === key9(o.phone))
        || (I().state.convs || []).find(c => key9(c.contact_phone) === key9(o.phone));
    const canWrite = c => c && (String(c.phone).startsWith('web:') || (c.last_customer_at && Date.now() - new Date(c.last_customer_at) < 24 * 3600e3));
    // מכין את ההודעה בתיבת הכתיבה של הצ'אט. אתה לוחץ שליחה.
    function toChat(o, text) {
        const c = I().state.open && I().state.conv && (key9(I().state.conv.phone) === key9(o.phone) || key9(I().state.conv.contact_phone) === key9(o.phone)) ? I().state.conv : convOf(o);
        if (canWrite(c)) {
            try { const d = JSON.parse(localStorage.getItem('elya-draft') || '{}') || {}; d[c.phone] = text; localStorage.setItem('elya-draft', JSON.stringify(d)); } catch { /* ignore */ }
            closeSheet();
            if (I().state.open === c.phone) { const r = $('#reply'); r.value = text; r.dispatchEvent(new Event('input')); r.focus(); }
            else location.hash = encodeURIComponent(c.phone);
            I().toast('ההודעה מוכנה בצ\'אט. לחץ שליחה כדי לשלוח');
            return;
        }
        window.open('https://wa.me/' + to972(o.phone) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
        I().toast(c ? 'עברו 24 שעות מההודעה האחרונה של הלקוח, אז נפתח וואטסאפ רגיל' : 'אין צ\'אט עם הלקוח באפליקציה, אז נפתח וואטסאפ רגיל');
    }

    // ---------- כרטיס הזמנה ----------
    function payPill(o) {
        if (o.payment_status === 'paid') return `<span class="o-pill ok">💳 ${esc(o.payment_method === 'card' ? 'אשראי באתר' : (PAY_VIA[(o.payment_info || {}).via] || 'שולם'))}</span>`;
        if (o.payment_status === 'refunded') return '<span class="o-pill bad">הוחזר</span>';
        if (o.payment_method === 'card' && o.payment_status === 'pending') return '<span class="o-pill">ממתין לאשראי</span>';
        return '';
    }
    function card(o, inChat) {
        const open = O.open === o.id || inChat;
        const short = Array.isArray(o.stock_alert) && o.stock_alert.filter(a => a.kind === 'short');
        return `<article class="o-card s-${esc(o.status)}${open ? ' open' : ''}" data-oid="${o.id}">
            <button type="button" class="o-head" data-o-toggle>
                <span class="o-top"><b>${esc(o.customer_name)}</b><b>${money(o.total)}</b></span>
                <span class="o-sub"><span class="o-pill st-${esc(o.status)}">${STATUS[o.status] || esc(o.status)}</span>${payPill(o)}<span class="muted">${esc(o.order_number)} · ${fmt(o.created_at)}</span></span>
            </button>
            ${open ? `<div class="o-body">
                <ul class="o-items">${(o.items || []).map(i => `<li><span>${esc(i.name)} · ${esc(i.option)} ×${i.qty}</span><span>${money(i.price * i.qty)}</span></li>`).join('')}</ul>
                <p class="small muted">${Number(o.discount) > 0 ? `הנחה ${esc(o.coupon_code || '')} −${money(o.discount)} · ` : ''}משלוח ${Number(o.shipping) === 0 ? 'חינם' : money(o.shipping)}</p>
                <p class="small">📞 <a href="tel:${esc(o.phone)}">${esc(o.phone)}</a>${o.email ? ` · ✉️ ${esc(o.email)}` : ''}<br>${o.delivery === 'pickup' ? '🏬 איסוף עצמי' : '📍 ' + esc([o.address, o.city].filter(Boolean).join(', '))}${o.notes ? `<br>📝 ${esc(o.notes)}` : ''}</p>
                ${short && short.length ? `<p class="shop-warn">⚠️ חסר במלאי: ${short.map(a => esc(a.name + ' · ' + a.option)).join(', ')}</p>` : ''}
                ${nextStep(o)}
                <div class="o-actions">
                    ${inChat ? '' : `<button type="button" class="pill-btn" data-o-chat>💬 לצ'אט</button>`}
                    <button type="button" class="pill-btn" data-o-msg>✉️ הודעה ללקוח</button>
                    <a class="pill-btn" href="slip?ids=${o.id}" target="_blank" rel="noopener">🖨️ תעודת משלוח</a>
                </div>
                <label class="fld">סטטוס<select data-o-status>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === o.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
                <label class="fld">הערה פנימית<input data-o-note value="${esc(o.admin_notes || '')}" placeholder="רק אתה רואה"></label>
                <div class="o-compose" hidden></div>
            </div>` : ''}
        </article>`;
    }
    // הצעד הבא לפי הסטטוס
    function nextStep(o) {
        if (o.status === 'cancelled' || o.status === 'delivered') return '';
        const payLine = o.payment_status === 'paid' ? '' : `<div class="o-step">
                <button type="button" class="pill-btn" data-o-paylink>💳 קישור לתשלום באשראי</button>
                <select class="o-select" data-o-paid><option value="">🧾 התקבל תשלום? איך</option>${Object.entries(PAY_VIA).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
            </div>`;
        if (o.status === 'new') return `<div class="o-step"><button type="button" class="pill-btn primary" data-o-set="confirmed">✓ לאשר את ההזמנה</button></div>${payLine}`;
        if (o.status === 'confirmed') return payLine;
        if (o.status === 'paid' || o.status === 'shipped') return `${payLine}<div class="o-ship">
                <input class="shop-field" data-o-trk value="${esc(o.tracking_number || '')}" dir="ltr" placeholder="מספר מעקב">
                <input class="shop-field" data-o-trkurl value="${esc(o.tracking_url || '')}" dir="ltr" placeholder="קישור למעקב (לא חובה)">
                <div class="o-step">${o.status === 'paid'
                    ? `<button type="button" class="pill-btn primary" data-o-ship>📦 נשלחה</button>`
                    : `<button type="button" class="pill-btn" data-o-ship>💾 עדכון מעקב</button><button type="button" class="pill-btn primary" data-o-set="delivered">✓ נמסרה</button>`}
                    ${o.status === 'shipped' ? `<button type="button" class="pill-btn" data-o-sendtrk>📨 מספר מעקב ללקוח</button>` : ''}</div>
            </div>`;
        return '';
    }

    // ---------- מלאי נמוך (רק מוצרים שיש להם מעקב מלאי) ----------
    function stockHtml() {
        if (!O.stock.length) return '';
        const out = O.stock.filter(v => v.stock <= 0).length;
        const low = O.stock.length - out;
        const title = [out ? `${out} אזלו מהמלאי` : '', low ? `${low} עומדים להיגמר` : ''].filter(Boolean).join(' · ');
        const names = O.stock.slice(0, 3).map(v => `${v.products.name}${v.option ? ' · ' + v.option : ''} (${v.stock})`).join(', ');
        return `<a class="low-stock${out ? ' out' : ''}" href="stock" target="_blank" rel="noopener">
            <span class="ls-ic">⚠️</span><span class="ls-tx"><b>${title}</b><small>${esc(names)}${O.stock.length > 3 ? ` ועוד ${O.stock.length - 3}` : ''}</small></span><i>‹</i></a>`;
    }
    function paintStock() { const h = stockHtml(); $$('.stock-slot').forEach(el => { el.innerHTML = h; el.hidden = !h; }); }

    // ---------- מסך ההזמנות ----------
    function show() {
        $('#orders-view').hidden = false;
        if (!O.loaded) { $('#orders-body').innerHTML = '<p class="empty">טוען…</p>'; load().then(ok => { if (ok) render(); }); }
        else { render(); load().then(ok => { if (ok && !$('#orders-view').hidden) render(); }); }
    }
    function hide() { const v = $('#orders-view'); if (v) v.hidden = true; }
    function render() {
        const cnt = f => f === 'all' ? O.list.length : O.list.filter(o => o.status === f).length;
        const q = O.q.trim().toLowerCase();
        const rows = O.list.filter(o => O.filter === 'all' || o.status === O.filter)
            .filter(o => !q || `${o.customer_name} ${o.phone} ${o.order_number} ${o.email || ''} ${(o.items || []).map(i => i.name).join(' ')}`.toLowerCase().includes(q));
        const box = $('#orders-body');
        const keep = box.querySelector('#o-search') === document.activeElement;
        box.innerHTML = `<div class="stock-slot" ${O.stock.length ? '' : 'hidden'}>${stockHtml()}</div><div class="tools">
                <label class="search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input type="search" id="o-search" placeholder="חיפוש לפי שם, טלפון או מספר הזמנה" value="${esc(O.q)}"></label>
                <div class="chips" id="o-filters">${FILTERS.map(([f, l]) => `<button type="button" data-of="${f}" class="${O.filter === f ? 'on' : ''}">${l} <small>${cnt(f)}</small></button>`).join('')}</div>
            </div>
            <div class="o-list">${rows.length ? rows.map(o => card(o)).join('') : `<p class="empty">${q ? 'לא נמצאו הזמנות' : O.filter === 'new' ? 'אין הזמנות חדשות 👍' : 'אין הזמנות כאן'}</p>`}</div>`;
        if (keep) { const s = $('#o-search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
    }
    function rerender() {
        if (!$('#orders-view').hidden) render();
        if (!$('#orders-sheet').hidden) renderSheet();
        chat();
    }

    // ---------- בתוך הצ'אט ----------
    function chatPhone() { const c = I().state.conv; if (!c) return ''; return String(c.phone).startsWith('web:') ? (c.contact_phone || '') : c.phone; }
    function chat() {
        const c = I().state.conv;
        let strip = $('#chat-orders');
        if (!strip) { strip = document.createElement('button'); strip.type = 'button'; strip.id = 'chat-orders'; strip.className = 'chat-orders'; $('#chat-mode').after(strip); }
        const list = c ? ordersOfPhone(chatPhone()) : [];
        if (!list.length) { strip.hidden = true; if (!O.loaded && c) load().then(ok => { if (ok) chat(); }); return; }
        const last = list[0];
        const open = list.filter(o => !['delivered', 'cancelled'].includes(o.status)).length;
        strip.hidden = false;
        strip.innerHTML = `📦 <b>${list.length === 1 ? 'הזמנה אחת' : list.length + ' הזמנות'}</b><span>אחרונה ${esc(last.order_number)} · ${STATUS[last.status] || ''}${last.tracking_number ? ' · מעקב ' + esc(last.tracking_number) : ''}${open > 1 ? ` · ${open} פתוחות` : ''}</span><i>‹</i>`;
    }
    let sheetAt = 0;
    function sheetEl() {
        let el = $('#orders-sheet');
        if (!el) {
            el = document.createElement('div'); el.className = 'sheet'; el.id = 'orders-sheet'; el.hidden = true;
            el.innerHTML = '<div class="sheet-card"></div>';
            document.body.appendChild(el);
            el.addEventListener('click', e => { if ((e.target === el && Date.now() - sheetAt > 700) || e.target.closest('[data-close]')) el.hidden = true; });
        }
        return el;
    }
    const closeSheet = () => { const el = $('#orders-sheet'); if (el) el.hidden = true; };
    function renderSheet() {
        const el = sheetEl(); const list = ordersOfPhone(chatPhone());
        $('.sheet-card', el).innerHTML = `<div class="sheet-head"><h2>ההזמנות של ${esc((list[0] || {}).customer_name || 'הלקוח')}</h2><button class="icon" data-close aria-label="סגירה">✕</button></div>
            <div class="o-list">${list.map(o => card(o, true)).join('') || '<p class="empty">אין הזמנות</p>'}</div>`;
    }
    function openSheet() { renderSheet(); sheetEl().hidden = false; sheetAt = Date.now(); }

    // ---------- פעולות ----------
    async function setStatus(o, status, extra = {}) {
        const { error } = await I().db.from('orders').update({ status, ...extra }).eq('id', o.id);
        if (error) { I().toast('העדכון נכשל', true); return false; }
        const fresh = await refetch(o.id) || o;
        const auto = tplFor(status);
        const mailed = auto && auto.autoStatus === status && fresh.email && O.settings.customerEmails;
        I().toast(mailed ? `נשמר, ונשלח ללקוח מייל: ${auto.title}` : 'נשמר');
        rerender();
        if (auto && !mailed) compose(fresh, auto.id);
        return true;
    }
    function compose(o, tplId) {
        const all = $$(`.o-card[data-oid="${o.id}"]`);
        const art = all.find(x => x.offsetParent) || all[0]; if (!art) return;
        const box = $('.o-compose', art); if (!box) return;
        const pick = O.templates.find(t => t.id === tplId) || tplFor(o.status) || O.templates[0];
        box.hidden = false;
        box.innerHTML = `<label class="fld">תבנית<select data-o-tpl>${O.templates.map(t => `<option value="${esc(t.id)}" ${pick && t.id === pick.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}<option value="">הודעה חופשית</option></select></label>
            <textarea class="shop-field" rows="6" data-o-body></textarea>
            <div class="btns"><button type="button" class="primary" data-o-send>💬 להכין בצ'אט</button><button type="button" class="plain" data-o-closecompose>סגירה</button></div>`;
        const apply = () => { const t = O.templates.find(x => x.id === $('[data-o-tpl]', box).value); $('[data-o-body]', box).value = t ? fill(t.body, o) : `היי ${String(o.customer_name || '').split(' ')[0]}, `; };
        $('[data-o-tpl]', box).addEventListener('change', apply);
        apply();
        box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    async function payLink(o, btn) {
        btn.disabled = true;
        const { data, error } = await I().db.functions.invoke('pay', { body: { action: 'link', order: o.order_number } });
        btn.disabled = false;
        const url = data && data.url;
        if (error || !url) { I().toast((data && data.error) || 'לא הצלחנו ליצור קישור לתשלום', true); return; }
        toChat(o, `היי ${String(o.customer_name || '').split(' ')[0]}, זה הקישור לתשלום מאובטח על הזמנה ${o.order_number} ב-Elyashop (${money(o.total)}):\n${url}\nהקישור בתוקף ל-3 ימים.${ownRec() ? '' : ' אחרי התשלום הקבלה תישלח אליך.'}`);
    }
    async function markPaid(o, via, sel) {
        if (!confirm(`לסמן שהזמנה ${o.order_number} שולמה ב${PAY_VIA[via]}? ${ownRec() ? 'תופק קבלה של החנות, להדפסה' : `תופק קבלה ב-SUMIT${o.email ? ' ותישלח ללקוח במייל' : ''}`}.`)) { sel.value = ''; return; }
        sel.disabled = true;
        const { data, error } = await I().db.functions.invoke('pay', { body: { action: 'receipt', order: o.order_number, via } });
        sel.disabled = false;
        if (error || !data || !data.ok) {
            const msg = (data && data.error) || (error && error.message) || 'שגיאה';
            if (!confirm(`הקבלה לא הופקה (${msg}).\nלסמן כשולמה בלי קבלה? אחר כך צריך להפיק אותה ${ownRec() ? 'בפאנל הניהול' : 'ידנית ב-SUMIT'}.`)) { sel.value = ''; return; }
            const patch = { payment_status: 'paid', paid_at: new Date().toISOString(), payment_info: { via, by: 'admin', no_receipt: true }, ...(['new', 'confirmed'].includes(o.status) ? { status: 'paid' } : {}) };
            const r = await I().db.from('orders').update(patch).eq('id', o.id);
            if (r.error) { sel.value = ''; I().toast('הסימון נכשל', true); return; }
            I().toast('סומן כשולם, בלי קבלה');
        } else I().toast(`שולם ב${PAY_VIA[via]} · קבלה ${data.document_number || ''} הופקה`);
        await refetch(o.id); rerender();
    }
    async function ship(o, art) {
        const num = ($('[data-o-trk]', art).value || '').trim() || null;
        const url = ($('[data-o-trkurl]', art).value || '').trim() || null;
        if (url && !/^https?:\/\//.test(url)) { I().toast('הקישור צריך להתחיל ב-https://', true); return; }
        if (o.status === 'paid') {
            if (!num && o.delivery !== 'pickup' && !confirm('לסמן כנשלחה בלי מספר מעקב?')) return;
            await setStatus(o, 'shipped', { tracking_number: num, tracking_url: url });
            return;
        }
        const { error } = await I().db.from('orders').update({ tracking_number: num, tracking_url: url }).eq('id', o.id);
        if (error) { I().toast('העדכון נכשל', true); return; }
        await refetch(o.id); I().toast('נשמר'); rerender();
    }

    document.addEventListener('input', e => { if (e.target.id === 'o-search') { O.q = e.target.value; render(); } });
    document.addEventListener('change', async e => {
        const art = e.target.closest('.o-card'); if (!art) return;
        const o = byId(art.dataset.oid); if (!o) return;
        if (e.target.matches('[data-o-status]') && e.target.value !== o.status) await setStatus(o, e.target.value);
        else if (e.target.matches('[data-o-paid]') && e.target.value) await markPaid(o, e.target.value, e.target);
        else if (e.target.matches('[data-o-note]')) {
            const { error } = await I().db.from('orders').update({ admin_notes: e.target.value.trim() || null }).eq('id', o.id);
            if (error) I().toast('השמירה נכשלה', true); else { o.admin_notes = e.target.value.trim() || null; I().toast('ההערה נשמרה'); }
        }
    });
    document.addEventListener('click', async e => {
        if (e.target.closest('#chat-orders')) { openSheet(); return; }
        const f = e.target.closest('[data-of]'); if (f) { O.filter = f.dataset.of; O.open = null; render(); return; }
        const art = e.target.closest('.o-card'); if (!art) return;
        const o = byId(art.dataset.oid); if (!o) return;
        const inChat = !!art.closest('#orders-sheet');
        if (e.target.closest('[data-o-toggle]')) { if (inChat) return; O.open = O.open === o.id ? null : o.id; render(); return; }
        const b = e.target.closest('button'); if (!b) return;
        if (b.matches('[data-o-set]')) { b.disabled = true; await setStatus(o, b.dataset.oSet); b.disabled = false; }
        else if (b.matches('[data-o-paylink]')) await payLink(o, b);
        else if (b.matches('[data-o-ship]')) { b.disabled = true; await ship(o, art); b.disabled = false; }
        else if (b.matches('[data-o-sendtrk]')) toChat(o, trackingText(o));
        else if (b.matches('[data-o-msg]')) { const box = $('.o-compose', art); if (box.hidden) compose(o); else box.hidden = true; }
        else if (b.matches('[data-o-closecompose]')) $('.o-compose', art).hidden = true;
        else if (b.matches('[data-o-send]')) { const t = $('[data-o-body]', art).value.trim(); if (!t) { I().toast('ההודעה ריקה', true); return; } toChat(o, t); }
        else if (b.matches('[data-o-chat]')) {
            const c = convOf(o);
            if (c) location.hash = encodeURIComponent(c.phone);
            else window.open('https://wa.me/' + to972(o.phone), '_blank', 'noopener');
        }
    });

    function init() {
        load().then(() => chat());
        clearInterval(O.timer);
        O.timer = setInterval(() => { if (!document.hidden) load().then(ok => { if (ok && !$('#orders-view').hidden && !document.activeElement?.closest?.('.o-card,#o-search')) render(); if (ok) chat(); }); }, 60000);
    }

    window.ElyaOrders = { init, show, hide, chat, reload: load, paintStock };
})();
