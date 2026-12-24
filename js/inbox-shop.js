/* Elyashop צ'אטים — מכירה מתוך הצ'אט: קטלוג, סל שאפשר לערוך, תפריט הבוט, התייעצות עם ה-AI,
   ובכלים: מה הלקוחות שואלים ומאיזו מודעה הגיעו. בהגדרות: מה קורה בשבת. */
(function () {
    'use strict';
    const I = () => window.ElyaInbox;
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = v => '₪' + (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL');
    const img = p => !p ? '' : /^https?:\/\//.test(p) ? p : '/' + String(p).replace(/^\//, '');
    const CATS = [['', 'הכול'], ['lighting', '💡 מתגי תאורה'], ['shutters', '🪟 תריסים'], ['boiler', '🔥 דוד ושקעים'], ['shabbat', '🕯️ שבת וחיישנים']];
    const MAX_QTY = 20, MAX_LINES = 10;
    const DEFAULT_SHABBAT = 'שבת שלום 🕯️ החנות סגורה בשבת. נחזור אליך במוצאי שבת 🙏';

    const P = { list: null, loading: null, byId: new Map(), byVar: new Map(), cat: '', q: '', pick: new Set(), open: null };
    const C = { phone: null, items: [] }; // הסל שבעריכה (עוד לא נשלח)

    // ---------- מוצרים ----------
    function loadProducts() {
        if (P.list) return Promise.resolve(P.list);
        if (!P.loading) P.loading = I().db.from('products')
            .select('id,name,category,image_url,images,sort_order,active,product_variants(id,option,price,compare_at_price,image_url,active,sort_order)')
            .eq('active', true).order('sort_order')
            .then(({ data, error }) => {
                if (error) { P.loading = null; throw error; }
                P.list = (data || []).map(p => ({ ...p, vs: (p.product_variants || []).filter(v => v.active !== false).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)) })).filter(p => p.vs.length);
                for (const p of P.list) { P.byId.set(String(p.id), p); for (const v of p.vs) P.byVar.set(String(v.id), { p, v }); }
                return P.list;
            });
        return P.loading;
    }
    const picOf = (p, v) => img((v && v.image_url) || p.image_url || (p.vs[0] && p.vs[0].image_url) || (Array.isArray(p.images) ? p.images[0] : ''));
    const fromPrice = p => Math.min(...p.vs.map(v => Number(v.price) || 0));

    // ---------- מצב השיחה ----------
    const conv = () => I().state.conv;
    const inWindow = c => c && c.last_customer_at && Date.now() - new Date(c.last_customer_at) < 24 * 3600e3;
    function customerCart() {
        const since = Date.now() - 7 * 864e5;
        const msgs = I().state.msgs || [];
        for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i];
            if (Array.isArray(m.meta && m.meta.wa_cart)) return new Date(m.created_at) >= since ? m.meta.wa_cart : [];
        }
        return [];
    }
    const count = items => items.reduce((a, x) => a + (Number(x.qty) || 0), 0);
    const total = items => items.reduce((a, x) => { const f = P.byVar.get(String(x.variant_id)); return a + (f ? Number(f.v.price) * x.qty : 0); }, 0);

    // מבקר מהאתר: מה יש לו בסל, מאיזה עמוד כתב ומתי
    function ago(t) {
        const m = Math.round((Date.now() - new Date(t)) / 60000);
        if (m < 1) return 'עכשיו';
        if (m < 60) return `לפני ${m} דק׳`;
        const h = Math.round(m / 60);
        if (h < 24) return h === 1 ? 'לפני שעה' : `לפני ${h} שעות`;
        const d = Math.round(h / 24);
        return d === 1 ? 'אתמול' : `לפני ${d} ימים`;
    }
    function pageName(path) {
        const p = String(path || '').replace(/\/+$/, '') || '/';
        if (p === '/' || p === '/index.html') return 'דף הבית';
        const prod = p.match(/\/products?\/([^/?#]+)/);
        if (prod) { const x = P.byId.get(decodeURIComponent(prod[1])); return x ? x.name : 'עמוד מוצר'; }
        if (/checkout/.test(p)) return 'עמוד הסל והתשלום';
        if (/shop/.test(p)) return 'החנות';
        if (/track/.test(p)) return 'מעקב הזמנה';
        return p;
    }
    async function webVisitor(c) {
        const phone = c.phone;
        const msgs = I().state.msgs || [];
        let last = null, withCart = null;
        for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i];
            if (m.direction !== 'in') continue;
            if (!last) last = m;
            if (m.meta && Array.isArray(m.meta.site_cart)) { withCart = m; break; }
        }
        if (!last) return;
        try { await loadProducts(); } catch { /* בלי שמות מוצרים */ }
        const box = $('#chat-mode .web-info');
        if (!box || (conv() && conv().phone) !== phone) return;
        $('.web-visitor', box)?.remove();
        let cartHtml = '';
        if (withCart) {
            const items = withCart.meta.site_cart.filter(x => P.byVar.has(String(x.variant_id)));
            cartHtml = items.length
                ? `<b>🛒 בסל: ${count(items)} ${count(items) === 1 ? 'פריט' : 'פריטים'} · ${money(total(items))}</b><ul>${items.map(x => {
                    const { p, v } = P.byVar.get(String(x.variant_id));
                    return `<li>${esc(p.name)}${p.vs.length > 1 ? ` · ${esc(v.option)}` : ''}${x.qty > 1 ? ` × ${x.qty}` : ''}</li>`;
                }).join('')}</ul>`
                : '<b>🛒 הסל ריק</b>';
            if (withCart !== last) cartHtml += `<small>כך היה בסל ${ago(withCart.created_at)}</small>`;
        }
        const page = last.meta && last.meta.page;
        box.insertAdjacentHTML('beforeend', `<div class="web-visitor">
            ${c.contact_phone ? '' : '<div class="wv-row">📵 עוד לא השאיר מספר</div>'}
            ${cartHtml ? `<div class="wv-cart">${cartHtml}</div>` : ''}
            <div class="wv-row muted">${page ? `📄 כתב מהעמוד: ${esc(pageName(page))} · ` : ''}🕒 ${esc(ago(last.created_at))}</div>
        </div>`);
    }

    // נקרא בכל פעם שהשיחה מצוירת
    function chat() {
        const c = conv(), web = !c || String(c.phone).startsWith('web:');
        if (c && web) webVisitor(c);
        $('#attach').hidden = !c;
        const items = web ? [] : customerCart();
        const fab = $('#cart-fab');
        fab.hidden = !items.length;
        fab.querySelector('i').textContent = count(items) || '';
        if (C.phone !== (c && c.phone)) { C.phone = c && c.phone; C.items = items.map(x => ({ ...x })); }
    }

    async function invoke(body) {
        const { data, error } = await I().db.functions.invoke('wa-admin', { body });
        const msg = await I().fnError(error, data);
        if (msg) throw new Error(msg);
        return data;
    }
    async function sendRich(body, okMsg) {
        const c = conv();
        if (!inWindow(c)) { I().toast('עברו 24 שעות מההודעה האחרונה של הלקוח. WhatsApp לא מאפשר לשלוח לו עכשיו.', true); return false; }
        try { await invoke({ action: 'send_rich', phone: c.phone, ...body }); }
        catch (e) { I().toast(e.message || 'השליחה נכשלה', true); return false; }
        I().toast(okMsg);
        await I().reload();
        return true;
    }

    // ---------- גיליון ----------
    const sheet = () => $('#shop-sheet');
    let sheetAt = 0;
    function open(html, cls) { const card = $('#shop-sheet .sheet-card'); card.className = 'sheet-card ' + (cls || ''); card.innerHTML = html; sheet().hidden = false; sheetAt = Date.now(); }
    function close() { sheet().hidden = true; P.open = null; }
    const head = (t, back) => `<div class="sheet-head">${back ? `<button class="icon" data-go="${back}" aria-label="חזרה">→</button>` : ''}<h2>${t}</h2><button class="icon" data-close aria-label="סגירה">✕</button></div>`;

    // תפריט ה-+ (כמו בווטסאפ ביזנס)
    function attachMenu() {
        const c = conv(), web = c && String(c.phone).startsWith('web:');
        P.open = 'menu';
        if (web) {
            open(`${head('שליחה ללקוח')}
                <div class="att-grid">
                    <button data-go="coupon"><span style="--c:#E11D74">🎟️</span>קופון</button>
                </div>
                <p class="muted small">ללקוח מהאתר אפשר לשלוח קופון. הקטלוג וההזמנה עובדים רק בווטסאפ.</p>`, 'att');
            return;
        }
        const can = inWindow(c);
        open(`${head('שליחה ללקוח')}
            ${can ? '' : '<p class="shop-warn">עברו 24 שעות מההודעה האחרונה של הלקוח, אז אי אפשר לשלוח לו עכשיו. אפשר עדיין להתייעץ עם ה-AI.</p>'}
            <div class="att-grid">
                <button data-go="catalog" ${can ? '' : 'disabled'}><span style="--c:#5B6CF0">🛍️</span>קטלוג</button>
                <button data-go="cart" ${can ? '' : 'disabled'}><span style="--c:#1DAA61">🧾</span>הזמנה</button>
                <button data-go="assist"><span style="--c:#A855F7">✨</span>מה לענות?</button>
                <button data-send="menu" ${can ? '' : 'disabled'}><span style="--c:#F59E0B">☰</span>תפריט הבוט</button>
                <button data-send="site" ${can ? '' : 'disabled'}><span style="--c:#0EA5E9">🌐</span>קישור לאתר</button>
                <button data-go="coupon"><span style="--c:#E11D74">🎟️</span>קופון</button>
            </div>
            <p class="muted small">ההודעות נשלחות בשם החנות. הבוט ממשיך לענות על הכפתורים שבהן.</p>`, 'att');
    }


    // ---------- קופון אישי מהצ'אט ----------
    const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const newCode = () => 'ELYA' + Array.from(crypto.getRandomValues(new Uint8Array(5)), b => CODE_CHARS[b % CODE_CHARS.length]).join('');
    function couponSheet() {
        P.open = 'coupon';
        open(`${head('קופון ללקוח', 'menu')}
            <p class="muted small">נוצר קופון חד-פעמי עם קוד משלו, וההודעה עם הקוד נכנסת לתיבת הכתיבה. שום דבר לא נשלח עד שתלחץ שליחה.</p>
            <div class="cp-kind" role="group" aria-label="סוג ההנחה">
                <button type="button" data-cpkind="percent" class="on">אחוזים</button>
                <button type="button" data-cpkind="fixed">שקלים</button>
            </div>
            <div class="cp-grid">
                <label>הנחה<span class="cp-in"><input id="cp-amount" type="number" inputmode="decimal" min="1" step="1" value="10"><i id="cp-unit">%</i></span></label>
                <label>בתוקף<span class="cp-in"><input id="cp-days" type="number" inputmode="numeric" min="1" max="365" step="1" value="7"><i>ימים</i></span></label>
                <label>מינימום הזמנה<span class="cp-in"><input id="cp-min" type="number" inputmode="decimal" min="0" step="1" value="0"><i>₪</i></span></label>
            </div>
            <div class="shop-foot"><button type="button" class="primary" data-cpmake>ליצור קופון</button></div>`, 'coupon');
    }
    async function makeCoupon(btn) {
        const c = conv(); if (!c) return;
        const kind = ($('[data-cpkind].on') || {}).dataset?.cpkind || 'percent';
        const amount = Number($('#cp-amount').value), days = Math.round(Number($('#cp-days').value)), min = Number($('#cp-min').value) || 0;
        if (!(amount > 0)) { I().toast('כמה הנחה?', true); return; }
        if (kind === 'percent' && amount > 100) { I().toast('אחוז הנחה לא יכול לעלות על 100', true); return; }
        if (!(days >= 1 && days <= 365)) { I().toast('תוקף בין יום אחד ל-365 ימים', true); return; }
        if (min < 0) { I().toast('מינימום ההזמנה לא יכול להיות שלילי', true); return; }
        btn.disabled = true;
        const end = new Date(); end.setDate(end.getDate() + days); end.setHours(23, 59, 0, 0);
        let code = '', error = null;
        for (let i = 0; i < 4; i++) {
            code = newCode();
            ({ error } = await I().db.from('coupons').insert({ code, kind, amount, min_order: min, max_uses: 1, expires_at: end.toISOString(), active: true }));
            if (!error || error.code !== '23505') break;
        }
        if (error) { btn.disabled = false; I().toast('יצירת הקופון נכשלה', true); return; }
        const first = String(c.name || '').trim().split(/\s+/)[0];
        const greet = first && !/^\+?\d/.test(first) && first !== 'מבקר' ? `היי ${first}` : 'היי';
        const off = kind === 'percent' ? `${amount}% הנחה` : `${money(amount)} הנחה`;
        const text = `${greet}, הכנתי לך קופון של ${off} באתר 🎁\nהקוד: ${code}\nבתוקף עד ${end.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })}${min > 0 ? `, בהזמנה מ-${money(min)}` : ''}. מזינים אותו בקופה:\n${location.origin}`;
        const web = String(c.phone).startsWith('web:');
        close();
        if (web || inWindow(c)) {
            const r = $('#reply'); r.value = text; r.dispatchEvent(new Event('input')); r.focus();
            I().toast(`הקופון ${code} נוצר. ההודעה מוכנה, לחץ שליחה`);
        } else {
            try { await navigator.clipboard.writeText(text); } catch { /* ignore */ }
            I().toast(`הקופון ${code} נוצר. עברו 24 שעות מההודעה של הלקוח, אז העתקתי את ההודעה`);
        }
    }

    // קטלוג
    async function catalog() {
        P.open = 'catalog';
        open(`${head('קטלוג', 'menu')}<p class="empty">טוען מוצרים…</p>`, 'cat');
        try { await loadProducts(); } catch { open(`${head('קטלוג', 'menu')}<p class="empty">טעינת המוצרים נכשלה</p>`, 'cat'); return; }
        if (P.open === 'catalog') renderCatalog();
    }
    function renderCatalog() {
        const q = P.q.trim().toLowerCase();
        const list = P.list.filter(p => (!P.cat || p.category === P.cat) && (!q || p.name.toLowerCase().includes(q)));
        const inCart = new Set(C.items.map(x => String(x.variant_id)));
        const n = count(C.items);
        open(`${head('קטלוג', 'menu')}
            <label class="search cat-search"><input type="search" id="cat-q" placeholder="חיפוש מוצר" value="${esc(P.q)}"></label>
            <div class="chips cat-chips">${CATS.map(([k, l]) => `<button data-cat="${k}" class="${P.cat === k ? 'on' : ''}">${l}</button>`).join('')}</div>
            <div class="cat-list">${list.map(p => {
                const pid = String(p.id), sel = P.pick.has(pid);
                const vsIn = p.vs.filter(v => inCart.has(String(v.id))).length;
                return `<div class="cat-item ${sel ? 'sel' : ''}" data-pid="${esc(pid)}">
                    <button class="cat-pick" data-pick="${esc(pid)}" aria-pressed="${sel}">${picOf(p) ? `<img src="${esc(picOf(p))}" alt="" loading="lazy">` : '<span class="noimg">🛍️</span>'}<i>${sel ? '✓' : ''}</i></button>
                    <div class="cat-mid"><b>${esc(p.name)}</b><small>${p.vs.length > 1 ? 'מ-' : ''}${money(fromPrice(p))}${p.vs.length > 1 ? ` · ${p.vs.length} אפשרויות` : ''}</small>
                        <div class="cat-vars" hidden>${p.vs.map(v => `<button data-add="${esc(v.id)}">${esc(v.option || 'רגיל')} · ${money(v.price)}</button>`).join('')}</div></div>
                    <button class="cat-add ${vsIn ? 'in' : ''}" data-addp="${esc(pid)}">${vsIn ? '✓ בסל' : '+ לסל'}</button>
                </div>`;
            }).join('') || '<p class="empty">אין מוצרים שמתאימים</p>'}</div>
            <div class="shop-foot">
                <button class="ghost" data-go="cart">🛒 הסל${n ? ` (${n})` : ''}</button>
                <button class="primary" data-sendpick ${P.pick.size ? '' : 'disabled'}>${P.pick.size ? `שלח ${P.pick.size === 1 ? 'כרטיס מוצר' : P.pick.size + ' מוצרים'}` : 'סמן מוצרים לשליחה'}</button>
            </div>`, 'cat');
        const qi = $('#cat-q'); if (qi && P.q) { qi.focus(); qi.setSelectionRange(P.q.length, P.q.length); }
    }
    function addToDraft(vid, d = 1) {
        const line = C.items.find(x => String(x.variant_id) === String(vid));
        if (line) line.qty = Math.max(0, Math.min(MAX_QTY, line.qty + d));
        else if (d > 0) { if (C.items.length >= MAX_LINES) { I().toast(`עד ${MAX_LINES} מוצרים שונים בסל`, true); return; } C.items.push({ variant_id: String(vid), qty: 1 }); }
        C.items = C.items.filter(x => x.qty > 0);
    }

    // הסל / הזמנה
    async function cart() {
        P.open = 'cart';
        open(`${head('הזמנה ללקוח', 'menu')}<p class="empty">טוען…</p>`, 'cart');
        try { await loadProducts(); } catch { I().toast('טעינת המוצרים נכשלה', true); return; }
        if (P.open === 'cart') renderCart();
    }
    function renderCart() {
        C.items = C.items.filter(x => P.byVar.has(String(x.variant_id)));
        const cur = customerCart(), same = JSON.stringify(cur.map(x => [String(x.variant_id), x.qty])) === JSON.stringify(C.items.map(x => [String(x.variant_id), x.qty]));
        const n = count(C.items);
        open(`${head('הזמנה ללקוח', 'menu')}
            <p class="muted small">${cur.length ? (same ? 'זה הסל שהלקוח קיבל אחרון. אפשר לשנות ולשלוח מחדש.' : 'שינית את הסל. הלקוח יקבל את הסל החדש כשתשלח.') : 'בונים סל, והלקוח מקבל אותו בווטסאפ עם כפתור שפותח את האתר עם הסל מוכן לתשלום.'}</p>
            <div class="cart-lines">${C.items.map(x => {
                const { p, v } = P.byVar.get(String(x.variant_id));
                return `<div class="cart-line">${picOf(p, v) ? `<img src="${esc(picOf(p, v))}" alt="" loading="lazy">` : '<span class="noimg">🛍️</span>'}
                    <div class="cat-mid"><b>${esc(p.name)}</b><small>${p.vs.length > 1 ? esc(v.option) + ' · ' : ''}${money(v.price)}</small></div>
                    <div class="qty"><button data-q="${esc(v.id)}" data-d="1" aria-label="עוד אחד">+</button><span>${x.qty}</span><button data-q="${esc(v.id)}" data-d="-1" aria-label="אחד פחות">${x.qty > 1 ? '−' : '🗑'}</button></div>
                </div>`;
            }).join('') || '<p class="empty">הסל ריק</p>'}</div>
            <button class="link-row" data-go="catalog">＋ הוספת מוצרים מהקטלוג</button>
            ${n ? `<div class="cart-total"><span>סה"כ (${n} פריטים)</span><b>${money(total(C.items))}</b></div><p class="muted small">המשלוח והתשלום באתר, כמו בכל הזמנה.</p>
            <label class="muted small" style="display:block;margin-top:8px">קוד קופון לקישור (לא חובה)
                <input id="cart-coupon" value="${esc(C.coupon || '')}" placeholder="למשל ELYASHOP10" autocomplete="off" style="width:100%;margin-top:4px"></label>
            <button class="link-row" data-copylink>📋 העתקת קישור לסל (עם הקופון)</button>` : ''}
            <div class="shop-foot">
                ${C.items.length ? '<button class="ghost" data-clear>ניקוי</button>' : ''}
                <button class="primary" data-sendcart ${C.items.length ? '' : 'disabled'}>${same && cur.length ? 'שלח שוב ללקוח' : 'שלח את הסל ללקוח'}</button>
            </div>`, 'cart');
    }

    // התייעצות עם ה-AI
    function assist() {
        P.open = 'assist';
        open(`${head('מה לענות?', 'menu')}
            <p class="muted small">ה-AI קורא את השיחה, את ההזמנות של הלקוח ואת כל מה שהבוט יודע, ומציע תשובה. שום דבר לא נשלח בלי שתלחץ.</p>
            <textarea id="as-q" rows="2" class="shop-field" placeholder="שאלה משלך (לא חובה), למשל: איך להציע לו את המתג עם 3 לחצנים?"></textarea>
            <div class="shop-foot"><button class="primary" data-ask>✨ הצע תשובה</button></div>
            <div id="as-out"></div>`, 'assist');
    }
    async function ask(btn) {
        btn.disabled = true; btn.textContent = 'חושב…';
        const out = $('#as-out');
        try {
            const r = await invoke({ action: 'assist', phone: conv().phone, question: $('#as-q').value });
            await loadProducts().catch(() => null);
            const show = (r.show || []).filter(id => P.byId.has(String(id)));
            out.innerHTML = `${r.note ? `<div class="as-note">💡 ${esc(r.note)}</div>` : ''}
                <label class="muted small">טיוטה (אפשר לערוך)</label>
                <textarea id="as-reply" rows="4" class="shop-field">${esc(r.reply)}</textarea>
                <div class="shop-foot"><button class="primary" data-use>להכניס לתיבת ההודעה</button></div>
                ${show.length ? `<h3>מוצרים שכדאי לשלוח לו</h3><div class="cat-list">${show.map(id => { const p = P.byId.get(String(id)); return `<div class="cat-item"><span class="cat-pick">${picOf(p) ? `<img src="${esc(picOf(p))}" alt="">` : ''}</span><div class="cat-mid"><b>${esc(p.name)}</b><small>${money(fromPrice(p))}</small></div></div>`; }).join('')}</div>
                    <div class="shop-foot"><button class="ghost" data-sendshow="${esc(show.join(','))}" ${inWindow(conv()) ? '' : 'disabled'}>שלח ${show.length === 1 ? 'את הכרטיס' : 'את הכרטיסים'} ללקוח</button></div>` : ''}`;
        } catch (e) { out.innerHTML = `<p class="shop-warn">${esc(e.message || 'משהו השתבש')}</p>`; }
        btn.disabled = false; btn.textContent = '✨ הצע שוב';
    }

    // ---------- אירועים בגיליון ----------
    function wire() {
        $('#attach').addEventListener('click', attachMenu);
        $('#cart-fab').addEventListener('click', cart);
        sheet().addEventListener('click', async e => {
            if ((e.target === sheet() && Date.now() - sheetAt > 500) || e.target.closest('[data-close]')) { close(); return; }
            const t = e.target.closest('button'); if (!t || t.disabled) return;
            const d = t.dataset;
            if (d.go === 'menu') attachMenu();
            else if (d.go === 'catalog') catalog();
            else if (d.go === 'cart') cart();
            else if (d.go === 'assist') assist();
            else if (d.go === 'coupon') couponSheet();
            else if (d.cpkind) { $$('[data-cpkind]').forEach(x => x.classList.toggle('on', x === t)); $('#cp-unit').textContent = d.cpkind === 'percent' ? '%' : '₪'; }
            else if (d.cpmake !== undefined) makeCoupon(t);
            else if (d.send) { t.disabled = true; if (await sendRich({ kind: d.send }, d.send === 'menu' ? 'התפריט נשלח' : 'הקישור לאתר נשלח')) close(); else t.disabled = false; }
            else if (d.cat !== undefined) { P.cat = d.cat; renderCatalog(); }
            else if (d.pick) { P.pick.has(d.pick) ? P.pick.delete(d.pick) : P.pick.add(d.pick); renderCatalog(); }
            else if (d.addp) {
                const p = P.byId.get(d.addp);
                if (p.vs.length === 1) { addToDraft(p.vs[0].id); renderCatalog(); I().toast('נוסף לסל'); }
                else { const box = t.closest('.cat-item').querySelector('.cat-vars'); box.hidden = !box.hidden; }
            }
            else if (d.add) { addToDraft(d.add); renderCatalog(); I().toast('נוסף לסל'); }
            else if (d.sendpick !== undefined) {
                t.disabled = true;
                const ids = [...P.pick];
                if (await sendRich({ kind: 'products', productIds: ids }, ids.length === 1 ? 'כרטיס המוצר נשלח' : 'המוצרים נשלחו')) { P.pick.clear(); close(); } else t.disabled = false;
            }
            else if (d.q) { addToDraft(d.q, Number(d.d)); renderCart(); }
            else if (d.clear !== undefined) { C.items = []; renderCart(); }
            else if (d.copylink !== undefined) {
                const code = ($('#cart-coupon') && $('#cart-coupon').value.trim()) || '';
                C.coupon = code;
                const add = C.items.map(x => `${encodeURIComponent(x.variant_id)}:${x.qty}`).join(',');
                // קישור קצר: הסל נשמר במסד, והלקוח מקבל elyashop.net/c?k=CODE
                const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
                let url = '';
                t.disabled = true;
                for (let i = 0; i < 3 && !url; i++) {
                    const k = Array.from(crypto.getRandomValues(new Uint8Array(5)), b => ABC[b % ABC.length]).join('');
                    const { error } = await I().db.from('cart_links').insert({ code: k, add, coupon: code || null, phone: C.phone || null });
                    if (!error) url = `https://www.elyashop.net/c?k=${k}`;
                }
                t.disabled = false;
                if (!url) url = `https://www.elyashop.net/checkout?add=${add}${code ? '&coupon=' + encodeURIComponent(code) : ''}&utm_source=whatsapp`;
                try { await navigator.clipboard.writeText(url); I().toast(code ? 'הקישור עם הקופון הועתק' : 'הקישור הועתק'); }
                catch { prompt('העתיקו את הקישור:', url); }
            }
            else if (d.sendcart !== undefined) {
                t.disabled = true;
                if (await sendRich({ kind: 'cart', items: C.items }, 'הסל נשלח ללקוח')) { close(); C.phone = null; chat(); } else t.disabled = false;
            }
            else if (d.ask !== undefined) ask(t);
            else if (d.use !== undefined) {
                const r = $('#reply'); r.value = $('#as-reply').value; r.dispatchEvent(new Event('input')); close(); r.focus();
            }
            else if (d.sendshow) { t.disabled = true; if (await sendRich({ kind: 'products', productIds: d.sendshow.split(',') }, 'נשלח')) close(); else t.disabled = false; }
        });
        sheet().addEventListener('input', e => { if (e.target.id === 'cat-q') { P.q = e.target.value; renderCatalog(); } else if (e.target.id === 'cart-coupon') C.coupon = e.target.value.trim(); });
    }

    // ---------- כלים: מודעות + מה הלקוחות שואלים ----------
    const T = { from: null, to: null, label: '', seq: 0 };
    function tools(box) {
        box.insertAdjacentHTML('beforeend', `<div id="shop-tools">
            <h2>מאיזו מודעה הגיעו</h2><div id="ads-box" class="soft-box"><p class="muted small">טוען…</p></div>
            <h2>מה הלקוחות שואלים</h2><div id="ins-box" class="soft-box">
                <p class="muted small">ה-AI עובר על השיחות בטווח שבחרת למעלה, ומראה מה שאלו הכי הרבה, על אילו מוצרים, ומה הבוט לא ידע לענות.</p>
                <button class="primary wide" data-insights>✨ סכם את השיחות</button><div id="ins-out"></div></div>
        </div>`);
    }
    async function range(from, to, label) {
        T.from = from; T.to = to; T.label = label;
        const box = $('#ads-box'); if (!box) return;
        const out = $('#ins-out'); if (out) out.innerHTML = '';
        const seq = ++T.seq;
        box.innerHTML = '<p class="muted small">טוען…</p>';
        try {
            const r = await invoke({ action: 'ads', from: from.toISOString(), to: to.toISOString() });
            if (seq !== T.seq) return;
            box.innerHTML = (r.ads || []).length ? r.ads.map(a => `<div class="ad-row"><div class="cat-mid"><b>${esc(a.headline)}</b><small>${a.chats} ${a.chats === 1 ? 'שיחה' : 'שיחות'} · ${a.orders} ${a.orders === 1 ? 'הזמנה' : 'הזמנות'}${a.revenue ? ' · ' + money(a.revenue) : ''}</small></div>${/^https:\/\/(www\.)?(facebook|fb|instagram)\.com\//.test(a.url) ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">למודעה ↗</a>` : ''}</div>`).join('')
                : '<p class="muted small">עוד אין לקוחות שהגיעו ממודעה בטווח הזה. כשלקוח לוחץ על מודעה של "שליחת הודעה בווטסאפ" ומגיע לבוט, זה יופיע כאן עם מספר השיחות וההזמנות.</p>';
        } catch (e) { if (seq === T.seq) box.innerHTML = `<p class="muted small">${esc(e.message || 'הטעינה נכשלה')}</p>`; }
    }
    async function insights(btn) {
        btn.disabled = true; btn.textContent = 'מסכם…';
        const out = $('#ins-out');
        try {
            const r = await invoke({ action: 'insights', from: T.from.toISOString(), to: T.to.toISOString() });
            if (!r.asked) { out.innerHTML = '<p class="muted small">אין הודעות מלקוחות בטווח הזה.</p>'; }
            else {
                const bar = (arr) => { const max = Math.max(1, ...arr.map(x => x.count || 0)); return arr.map(x => `<div class="ins-row"><span>${esc(x.q || x.name)}</span><i style="--w:${Math.round(100 * (x.count || 0) / max)}%"></i><b>${x.count || 0}</b></div>`).join(''); };
                out.innerHTML = `<p class="muted small">${r.asked} הודעות מ-${r.chats || '?'} לקוחות · ${esc(T.label)}</p>
                    ${(r.questions || []).length ? `<h3>מה שאלו הכי הרבה</h3>${bar(r.questions)}` : ''}
                    ${(r.products || []).length ? `<h3>מוצרים שהתעניינו בהם</h3>${bar(r.products)}` : ''}
                    ${(r.blockers || []).length ? `<h3>מה עצר לקוחות</h3><ul class="ins-list">${r.blockers.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
                    ${(r.unknown || []).length ? `<h3>מה הבוט לא ידע</h3><p class="muted small">אפשר ללמד אותו: בודקים את התשובה, משלימים מה שחסר, ושומרים.</p>${r.unknown.map((u, i) => `<div class="teach" data-i="${i}"><b>${esc(u.q)}</b><textarea rows="2" class="shop-field">${esc(u.draft || '')}</textarea><button class="ghost" data-teach>ללמד את הבוט</button></div>`).join('')}` : ''}`;
            }
        } catch (e) { out.innerHTML = `<p class="shop-warn">${esc(e.message || 'משהו השתבש')}</p>`; }
        btn.disabled = false; btn.textContent = '✨ סכם שוב';
    }
    async function teach(btn) {
        const box = btn.closest('.teach'), q = box.querySelector('b').textContent.trim(), a = box.querySelector('textarea').value.trim();
        if (!a) { I().toast('כתוב תשובה קודם', true); return; }
        if (a.includes('[להשלים]')) { I().toast('יש בתשובה [להשלים]. השלם את הפרט החסר ואז שמור', true); return; }
        btn.disabled = true;
        const ok = await saveBot(v => ({ ...v, extraKnowledge: `${String(v.extraKnowledge || '').trim()}\n\nשאלה: ${q}\nתשובה: ${a}`.trim() }));
        if (ok) { box.innerHTML = `<b>${esc(q)}</b><p class="muted small">✓ הבוט יודע את זה מעכשיו</p>`; I().toast('נשמר. הבוט יענה על זה מעכשיו'); } else btn.disabled = false;
    }
    // קורא את ההגדרות העדכניות של הבוט, משנה ושומר (כדי לא לדרוס שינוי אחר)
    async function saveBot(fn) {
        const db = I().db;
        const { data, error } = await db.from('site_config').select('value').eq('key', 'whatsapp_bot').maybeSingle();
        if (error) { I().toast('השמירה נכשלה', true); return false; }
        const value = fn(data?.value || {});
        const { error: e2 } = await db.from('site_config').upsert({ key: 'whatsapp_bot', value, updated_at: new Date().toISOString() });
        if (e2) { I().toast('השמירה נכשלה', true); return false; }
        I().state.bot = value;
        return true;
    }
    document.addEventListener('click', e => {
        const t = e.target.closest('#shop-tools button'); if (!t || t.disabled) return;
        if (t.dataset.insights !== undefined) insights(t);
        else if (t.dataset.teach !== undefined) teach(t);
    });

    // ---------- שבת ----------
    // נר שבת 40 דקות לפני השקיעה ביום שישי בירושלים, צאת שבת 40 דקות אחרי השקיעה בשבת (כמו בבוט)
    function sunsetUtc(y, m, d) {
        const rad = Math.PI / 180, lat = 31.778, lon = 35.235;
        const n = Math.floor((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 864e5), lngHour = lon / 15, t = n + (18 - lngHour) / 24;
        const M = 0.9856 * t - 3.289;
        let L = M + 1.916 * Math.sin(M * rad) + 0.020 * Math.sin(2 * M * rad) + 282.634; L = ((L % 360) + 360) % 360;
        let RA = Math.atan(0.91764 * Math.tan(L * rad)) / rad; RA = ((RA % 360) + 360) % 360;
        RA = (RA + Math.floor(L / 90) * 90 - Math.floor(RA / 90) * 90) / 15;
        const sinDec = 0.39782 * Math.sin(L * rad), cosDec = Math.cos(Math.asin(sinDec));
        const H = Math.acos((Math.cos(90.833 * rad) - sinDec * Math.sin(lat * rad)) / (cosDec * Math.cos(lat * rad))) / rad / 15;
        const ut = ((((H + RA - 0.06571 * t - 6.622) - lngHour) % 24) + 24) % 24;
        return new Date(Date.UTC(y, m - 1, d) + Math.round(ut * 36e5));
    }
    function lastShabbat(now) {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map(x => [x.type, x.value]));
        const back = { Fri: 0, Sat: 1, Sun: 2, Mon: 3, Tue: 4, Wed: 5, Thu: 6 }[p.weekday] || 0;
        const win = f => { const s = new Date(f.getTime() + 864e5); return { start: new Date(sunsetUtc(f.getUTCFullYear(), f.getUTCMonth() + 1, f.getUTCDate()) - 40 * 6e4), end: new Date(+sunsetUtc(s.getUTCFullYear(), s.getUTCMonth() + 1, s.getUTCDate()) + 40 * 6e4) }; };
        let fri = new Date(Date.UTC(+p.year, +p.month - 1, +p.day - back)), w = win(fri);
        if (w.start > now) w = win(new Date(fri.getTime() - 7 * 864e5));
        return w;
    }
    // מי כתב בשבת האחרונה (מוצג עד יומיים אחרי צאת שבת)
    const shab = new Set();
    async function loadShabbat() {
        const w = lastShabbat(new Date());
        shab.clear();
        if (new Date() < w.end || Date.now() - w.end > 2 * 864e5) return;
        const { data } = await I().db.from('wa_messages').select('phone').eq('direction', 'in').gte('created_at', w.start.toISOString()).lt('created_at', w.end.toISOString()).limit(1000);
        for (const r of data || []) shab.add(r.phone);
        if (shab.size) I().rerender();
    }
    function settings(bot) {
        const box = $('#shop-settings'); if (!box) return;
        const w = lastShabbat(new Date(Date.now() + 7 * 864e5));
        const t = d => d.toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });
        box.innerHTML = `<div class="row"><span>🕯️ הבוט נח בשבת</span><label class="switch"><input type="checkbox" id="shab-on" ${bot.pauseOnShabbat ? 'checked' : ''}><i></i></label></div>
            <div id="shab-more" ${bot.pauseOnShabbat ? '' : 'hidden'}>
                <p class="muted small">בשבת כל לקוח שכותב מקבל פעם אחת את ההודעה הזו. במוצאי שבת הבוט עונה לכל מי שכתב. השבת הקרובה: ${esc(t(w.start))} עד ${esc(t(w.end))} (זמני ירושלים).</p>
                <textarea id="shab-msg" rows="2" class="shop-field" maxlength="500">${esc(bot.shabbatMessage || DEFAULT_SHABBAT)}</textarea>
                <div class="shop-foot"><button class="ghost" id="shab-save" type="button">שמירת ההודעה</button></div>
            </div>`;
    }
    document.addEventListener('change', async e => {
        if (e.target.id !== 'shab-on') return;
        const on = e.target.checked;
        const ok = await saveBot(v => ({ ...v, pauseOnShabbat: on, shabbatMessage: v.shabbatMessage || DEFAULT_SHABBAT }));
        if (!ok) { e.target.checked = !on; return; }
        $('#shab-more').hidden = !on;
        I().toast(on ? 'בשבת הבוט שולח הודעה אחת ועונה במוצאי שבת' : 'הבוט עונה גם בשבת');
    });
    document.addEventListener('click', async e => {
        if (e.target.id !== 'shab-save') return;
        const text = $('#shab-msg').value.trim();
        if (!text) { I().toast('ההודעה ריקה', true); return; }
        e.target.disabled = true;
        if (await saveBot(v => ({ ...v, shabbatMessage: text }))) I().toast('נשמר');
        e.target.disabled = false;
    });

    function init() { wire(); loadShabbat(); }
    window.ElyaShop = { init, chat, tools, range, settings, shabPhones: () => shab, lastShabbat };
})();
