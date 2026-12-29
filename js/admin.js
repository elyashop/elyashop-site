/* Elyashop — פאנל ניהול. התחברות אמיתית דרך Supabase Auth. */
(function () {
    'use strict';

    const cfg = window.ELYA_CONFIG || {};
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = n => '₪' + (Math.round(Number(n || 0) * 100) / 100).toLocaleString('he-IL');
    const fmtDate = d => new Date(d).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' });

    const STATUS = { new: 'חדשה', confirmed: 'אושרה', paid: 'שולמה', shipped: 'נשלחה', delivered: 'נמסרה', cancelled: 'בוטלה' };
    const CONTENT_FIELDS = [
        ['announcement', 'פס הודעה בראש האתר', 'wide'],
        ['promo', 'פס מבצע מודגש (כתום, מתחת לפס ההודעה)', 'wide'], ['promoUntil', 'פס המבצע נעלם אחרי', '', 'date'], ['promoCode', 'קוד בפס המבצע (לחיצה מעתיקה אותו)'],
        ['heroBadge', 'תגית מעל הכותרת'], ['heroTitle', 'כותרת ראשית — שורה 1'], ['heroTitle2', 'כותרת ראשית — שורה 2'],
        ['heroText', 'טקסט פתיחה', 'wide', 'textarea'],
        ['shabbatTitle', 'כותרת אזור השבת'], ['shabbatText', 'טקסט אזור השבת', 'wide', 'textarea'],
        ['installTitle', 'כותרת אזור ההתקנה'], ['installText', 'טקסט אזור ההתקנה', 'wide', 'textarea'],
        ['footerAbout', 'משפט על החנות בתחתית', 'wide']
    ];
    const CATS = { lighting: 'מתגי תאורה', shutters: 'תריסים', boiler: 'דוד ושקעים', shabbat: 'שבת וחיישנים', other: 'אחר' };

    let state = { orders: [], products: [], content: {}, faq: [], testimonials: [], settings: {}, policies: [] };
    // לשימוש המודעות וההוצאות (js/admin-ads.js, js/expenses.js)
    window.ELYA_ADMIN = { db, $, $$, esc, fmtDate, toast, fail, busy, state: () => state, goTab: t => goTab(t) };

    function toast(msg, isErr) {
        const t = $('#toast');
        t.textContent = msg;
        t.className = 'toast show' + (isErr ? ' err' : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { t.className = 'toast'; }, isErr ? 4000 : 2200);
    }
    function fail(error, what) {
        console.error(error);
        toast(`שגיאה ב${what}: ${error.message || error}`, true);
    }
    async function busy(btn, fn) {
        if (btn) btn.disabled = true;
        try { await fn(); } finally { if (btn) btn.disabled = false; }
    }

    // ---------- התחברות ----------
    async function boot() {
        const { data: { session } } = await db.auth.getSession();
        if (!session) return showLogin();
        if (await ElyaMFA.needed(db)) {
            if (!(await ElyaMFA.ask(db))) return showLogin();
        }
        const { data: isAdmin, error } = await db.rpc('is_admin');
        if (error || !isAdmin) {
            await db.auth.signOut();
            return showLogin('המשתמש הזה אינו מנהל בחנות.');
        }
        $('#me-email').textContent = session.user.email;
        $('#me-email-side').textContent = session.user.email;
        $('#login-view').hidden = true;
        $('#app-view').hidden = false;
        await Promise.all([loadOrders(), loadProducts(), loadConfig(), loadCoupons(), loadAdNames(), loadWaiting()]);
        await loadReviews();
        renderDashboard();
        updateBadges();
        document.dispatchEvent(new CustomEvent('elya:ready'));
        renderMfa();
    }
    function showLogin(msg) {
        $('#app-view').hidden = true;
        $('#login-view').hidden = false;
        $('#login-error').textContent = msg || '';
    }
    $('#login-form').addEventListener('submit', async e => {
        e.preventDefault();
        const btn = e.submitter;
        await busy(btn, async () => {
            const { error } = await db.auth.signInWithPassword({ email: $('#login-email').value.trim(), password: $('#login-password').value });
            if (error) { $('#login-error').textContent = 'אימייל או סיסמה שגויים'; return; }
            $('#login-password').value = '';
            await boot();
        });
    });
    // ---------- אימות דו-שלבי ----------
    async function renderMfa() {
        const box = $('#mfa-box'); if (!box) return;
        let on = [];
        try { on = await ElyaMFA.active(db); } catch (e) { box.innerHTML = '<p class="muted small">לא הצלחתי לבדוק את מצב האימות.</p>'; return; }
        box.innerHTML = on.length
            ? `<p>✅ <b>פעיל.</b> בכל כניסה לפאנל ולאפליקציית הצ'אטים תתבקשו להקליד קוד מאפליקציית האימות.</p>
               <button type="button" class="btn" id="mfa-off">ביטול האימות הדו-שלבי</button>`
            : `<p>⚠️ <b>כבוי.</b> כרגע מספיקה סיסמה כדי להיכנס לפאנל.</p>
               <button type="button" class="btn primary" id="mfa-on">הפעלת אימות דו-שלבי</button>`;
        $('#mfa-off')?.addEventListener('click', e => busy(e.target, async () => {
            if (!confirm('לבטל את האימות הדו-שלבי? אחרי זה אפשר יהיה להיכנס עם סיסמה בלבד.')) return;
            try { await ElyaMFA.disable(db); toast('האימות הדו-שלבי בוטל'); } catch (er) { fail(er, 'ביטול האימות'); }
            renderMfa();
        }));
        $('#mfa-on')?.addEventListener('click', e => busy(e.target, async () => {
            let f;
            try { f = await ElyaMFA.enroll(db); } catch (er) { return fail(er, 'הפעלת האימות'); }
            box.innerHTML = `
                <ol class="small" style="padding-inline-start:18px;margin:0 0 10px">
                    <li>פתחו את Google Authenticator בטלפון ולחצו על +.</li>
                    <li>סרקו את הקוד, או הקלידו ידנית את המפתח שמתחתיו.</li>
                    <li>הקלידו כאן את 6 הספרות שמופיעות באפליקציה.</li>
                </ol>
                <img src="${ElyaMFA.esc(f.qr)}" alt="קוד QR לאפליקציית האימות" width="180" height="180" style="background:#fff;padding:8px;border-radius:8px;display:block;margin:0 auto">
                <p class="small muted" style="text-align:center">מפתח ידני: <code dir="ltr" style="user-select:all;word-break:break-all">${ElyaMFA.esc(f.secret)}</code></p>
                <form id="mfa-confirm" style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
                    <input id="mfa-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required dir="ltr" placeholder="123456" aria-label="קוד אימות" style="width:130px;text-align:center;font-size:18px;letter-spacing:4px">
                    <button class="btn primary" type="submit">אישור והפעלה</button>
                    <button class="btn" type="button" id="mfa-cancel">ביטול</button>
                </form>`;
            $('#mfa-cancel').addEventListener('click', async () => { try { await ElyaMFA.disable(db); } catch (_) {} renderMfa(); });
            $('#mfa-confirm').addEventListener('submit', ev => { ev.preventDefault(); busy(ev.submitter, async () => {
                try { await ElyaMFA.confirm(db, f.id, $('#mfa-code').value.trim()); }
                catch (er) { toast('הקוד שגוי. בדקו שהשעה בטלפון נכונה ונסו שוב.', true); return; }
                toast('האימות הדו-שלבי הופעל ✅');
                renderMfa();
            }); });
        }));
    }

    $('#logout').addEventListener('click', async () => { await db.auth.signOut(); showLogin(); });

    $('#password-form').addEventListener('submit', async e => {
        e.preventDefault();
        await busy(e.submitter, async () => {
            const { error } = await db.auth.updateUser({ password: $('#new-password').value });
            if (error) return fail(error, 'החלפת סיסמה');
            $('#new-password').value = '';
            toast('הסיסמה הוחלפה');
        });
    });

    // ---------- לשוניות ----------
    // לשוניות שעברו: וואטסאפ ולקוחות לאפליקציה; תבניות, תוכן האתר וביקורות לתוך ההגדרות
    const MOVED = { whatsapp: 'inbox', customers: 'inbox#crm', messages: 'settings:messages', content: 'settings:content', reviews: 'settings:reviews' };
    const SUBS = { store: 'החנות', content: 'תוכן האתר', reviews: 'ביקורות', messages: 'הודעות ללקוח', payments: 'קבלות וסליקה', account: 'חשבון' };
    let curSub = 'store';
    function showSub(sub) {
        if (!SUBS[sub]) sub = 'store';
        curSub = sub;
        $$('#subtabs [data-sub]').forEach(b => { const on = b.dataset.sub === sub; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
        $$('[data-subpanel]').forEach(p => { p.hidden = p.dataset.subpanel !== sub; });
    }
    function goTab(tab) {
        if (MOVED[tab]) { if (MOVED[tab].startsWith('inbox')) { location.href = MOVED[tab]; return; } tab = MOVED[tab]; }
        let sub = '';
        [tab, sub = ''] = String(tab).split(':');
        const b = $(`#tabs button[data-tab="${tab}"]`);
        if (!b) return;
        $$('#tabs button, #bottom-nav [data-tab]').forEach(x => x.classList.toggle('active', x.dataset.tab === tab));
        $('#bottom-nav [data-more]').classList.toggle('active', !['dashboard', 'orders', 'products'].includes(tab));
        $$('[data-panel]').forEach(p => { p.hidden = p.dataset.panel !== tab; });
        $('#page-title').textContent = $('span', b).textContent;
        if (tab === 'settings') showSub(sub || curSub);
        if (tab === 'dashboard') renderDashboard();
        document.dispatchEvent(new CustomEvent('elya:tab', { detail: tab }));
        closeMenu();
        window.scrollTo(0, 0);
        history.replaceState(null, '', '#' + tab + (tab === 'settings' && curSub !== 'store' ? ':' + curSub : ''));
    }
    $('#tabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-tab]');
        if (b) goTab(b.dataset.tab);
    });
    $('#bottom-nav').addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.more !== undefined) { $('#sidebar').classList.add('open'); $('#scrim').hidden = false; }
        else if (b.dataset.tab) goTab(b.dataset.tab);
    });
    $('#subtabs').addEventListener('click', e => {
        const b = e.target.closest('[data-sub]');
        if (!b) return;
        showSub(b.dataset.sub);
        history.replaceState(null, '', '#settings' + (curSub !== 'store' ? ':' + curSub : ''));
    });
    document.addEventListener('click', e => {
        const g = e.target.closest('[data-goto]');
        if (!g) return;
        if (g.dataset.filter !== undefined) { $('#orders-filter').value = g.dataset.filter; renderOrders(); }
        goTab(g.dataset.goto);
    });
    const closeMenu = () => { $('#sidebar').classList.remove('open'); $('#scrim').hidden = true; };
    $('#menu-btn').addEventListener('click', () => { $('#sidebar').classList.add('open'); $('#scrim').hidden = false; });
    $('#scrim').addEventListener('click', closeMenu);

    function updateBadges() {
        const set = (k, n) => $$(`[data-badge="${k}"]`).forEach(el => { el.textContent = n; el.hidden = !n; });
        set('orders', state.orders.filter(o => o.status === 'new').length);
        set('reviews', state.pendingReviews || 0);
        set('settings', state.pendingReviews || 0);
        set('more', state.pendingReviews || 0);
        set('products', lowStock().length);
        set('chats', state.waitingChats || 0);
    }
    function lowStock() {
        const th = Number((state.settings || {}).lowStockThreshold ?? 2);
        return state.products.flatMap(p => p.product_variants.filter(v => v.active !== false && v.stock !== null && v.stock !== undefined && v.stock <= th)
            .map(v => ({ p, v })));
    }

    // ---------- הזמנות ----------
    // צ'אטים שממתינים לתשובה שלך (כמו "ממתינים לך" באפליקציה)
    async function loadWaiting() {
        const { data, error } = await db.from('wa_conversations').select('phone, mode, human_until, handoff_reason, archived').neq('archived', true).limit(500);
        if (error) { state.waitingChats = 0; return; }
        const now = new Date();
        state.waitingChats = (data || []).filter(c => (c.mode === 'human' && c.human_until && new Date(c.human_until) > now)
            || (String(c.phone).startsWith('web:') && c.handoff_reason)).length;
    }
    async function loadOrders() {
        const { data, error } = await db.from('orders').select('*').order('created_at', { ascending: false }).limit(500);
        if (error) return fail(error, 'טעינת הזמנות');
        state.orders = data;
        renderOrders();
    }
    function waLink(phone, text) {
        let d = String(phone).replace(/\D/g, '');
        if (d.startsWith('0')) d = '972' + d.slice(1);
        return 'https://wa.me/' + d + (text ? '?text=' + encodeURIComponent(text) : '');
    }
    // שם המודעה מתוך התבניות שנבנו בניהול (meta.<מזהה>)
    let adNames = {};
    function adName(src) { const id = String(src).slice(5); return adNames[id] || (/^\d+$/.test(id) ? 'מודעה במנהל המודעות' : 'מודעה'); }
    async function loadAdNames() {
        try {
            const { data } = await db.from('site_config').select('value').eq('key', 'site_ad_templates').maybeSingle();
            adNames = Object.fromEntries((data?.value?.list || []).map(t => [t.id, t.name || t.headline || 'מודעה']));
        } catch (e) { /* ignore */ }
    }
    // מאיפה הגיע הלקוח (נשמר באתר כשמגיעים ממודעת Meta)
    function srcPill(o) {
        if (!o.source) return '';
        if (o.source === 'meta') return '<span class="pill src-meta" title="הלקוח הגיע מלחיצה על מודעה בפייסבוק או באינסטגרם">📣 מטא</span>';
        if (String(o.source).startsWith('meta.')) return `<span class="pill src-meta" title="הלקוח הגיע ממודעה מסוימת במטא">📣 מטא · ${esc(adName(o.source))}</span>`;
        if (o.source === 'whatsapp') return '<span class="pill src-meta" title="הלקוח הזמין דרך הסל שהבוט בווטסאפ הכין לו">💬 ווטסאפ</span>';
        return `<span class="badge" title="מקור הגעה">${esc(o.source)}</span>`;
    }
    // מה חסר להזמנה עכשיו (לפי המלאי הנוכחי), ומה כבר בדרך מהספק
    function supply(o) {
        if (!['new', 'confirmed', 'paid'].includes(o.status)) return [];
        const vm = new Map((state.products || []).flatMap(p => (p.product_variants || []).map(v => [v.id, v])));
        const seen = new Set();
        return (o.items || []).flatMap(i => {
            const v = vm.get(i.variant_id);
            if (!v || seen.has(v.id) || v.stock == null || v.stock >= 0) return [];
            seen.add(v.id);
            const inc = Number((v._priv || {}).incoming) || 0;
            return [{ i, v, inc, ok: inc >= -v.stock }];
        });
    }
    function supplyHtml(o) {
        return supply(o).map(({ i, v, inc, ok }) => {
            const pr = v._priv || {}, url = pr.supplier_url ? (pr.ali_id ? `https://www.aliexpress.com/item/${pr.ali_id}.html` : pr.supplier_url) : '';
            return `<div class="small supply ${ok ? 'coming' : 'need'}">${ok ? '🚚' : '⚠️'} <b>${esc(i.name)}${i.option && i.option !== 'דגם סטנדרטי' ? ' · ' + esc(i.option) : ''}</b>: ${ok ? `חסר במלאי, ${inc} בדרך מהספק` : `חסר במלאי, צריך להזמין מהספק${inc ? ` (רק ${inc} בדרך)` : ''}`}
                ${!ok && /^https?:\/\//.test(url) ? ` <a class="btn small" href="${esc(url)}" target="_blank" rel="noopener noreferrer">לאליאקספרס ↗</a>` : ''} <a class="btn small" href="stock#${ok ? 'coming' : 'order'}" target="_blank" rel="noopener">למלאי ↗</a></div>`;
        }).join('');
    }
    // ---------- מוצר חסר: הודעה מוכנה ללקוח. לא נשלחת לבד. אותו נוסח גם ב-supabase/44_delay_message.sql ----------
    const DELAY_MARK = '⏳ הלקוח עודכן על זמן האספקה';
    const needsDelayMsg = o => supply(o).length > 0 && !String(o.admin_notes || '').includes(DELAY_MARK);
    const delayText = (o, d) => `שלום ${String(o.customer_name || '').trim().split(/\s+/)[0]}, לגבי הזמנה ${o.order_number} מ-Elyashop: האספקה תיקח יותר מהרגיל, עד ${d ? d.split('-').reverse().slice(0, 2).map(Number).join('.') : '[תאריך]'}. אם זה מתאים לך, לא צריך לעשות כלום. אם לא, אפשר לבטל${o.payment_status === 'paid' ? ' ולקבל החזר מלא' : ''}.`;
    function delayHtml(o) {
        if (!needsDelayMsg(o)) return '';
        return `<div class="delay-box"><b>✍️ הודעה מוכנה ללקוח על זמן האספקה</b> <span class="muted small">לא נשלחה</span>
            <label class="small">עד איזה תאריך להבטיח? <input type="date" data-delay-date></label>
            <textarea data-delay-text rows="4" aria-label="ההודעה ללקוח">${esc(delayText(o))}</textarea>
            <div class="order-actions"><button type="button" class="btn small primary" data-delay-wa>💬 לפתוח בוואטסאפ</button><button type="button" class="btn small" data-delay-copy>📋 העתקה</button><button type="button" class="btn small" data-delay-done>כבר עדכנתי אותו ✓</button></div></div>`;
    }
    document.addEventListener('input', e => {
        if (!e.target.matches('[data-delay-date]')) return;
        const o = state.orders.find(x => String(x.id) === e.target.closest('.order').dataset.id);
        e.target.closest('.delay-box').querySelector('[data-delay-text]').value = delayText(o, e.target.value);
    });
    document.addEventListener('click', async e => {
        const b = e.target.closest('[data-delay-wa],[data-delay-copy],[data-delay-done]'); if (!b) return;
        const box = b.closest('.delay-box'), o = state.orders.find(x => String(x.id) === b.closest('.order').dataset.id), text = box.querySelector('[data-delay-text]').value.trim(), day = box.querySelector('[data-delay-date]').value;
        if (b.matches('[data-delay-done]')) {
            await busy(b, async () => {
                const note = `${DELAY_MARK} ${new Date().toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })}${day ? `, עד ${day.split('-').reverse().slice(0, 2).map(Number).join('.')}` : ''}`;
                const cur = await db.from('orders').select('admin_notes').eq('id', o.id).maybeSingle();
                if (cur.error) return fail(cur.error, 'הסימון');
                const notes = [cur.data?.admin_notes, note].filter(Boolean).join('\n');
                const { error } = await db.from('orders').update({ admin_notes: notes }).eq('id', o.id);
                if (error) return fail(error, 'הסימון');
                o.admin_notes = notes; const n = b.closest('.order').querySelector('[data-notes]'); if (n) n.value = notes;
                box.remove(); toast('סומן שהלקוח עודכן');
            });
            return;
        }
        if (/\[תאריך\]/.test(text)) { toast('צריך לבחור תאריך קודם', true); box.querySelector('[data-delay-date]').focus(); return; }
        if (b.matches('[data-delay-wa]')) { window.open(waLink(o.phone, text), '_blank', 'noopener'); toast('ההודעה נפתחה בוואטסאפ. אחרי ששלחת, לסמן "כבר עדכנתי אותו"'); return; }
        try { await navigator.clipboard.writeText(text); toast('ההודעה הועתקה'); } catch (_) { toast('לא הצלחתי להעתיק', true); }
    });
    function orderHtml(o, compact) {
        return `
        <div class="order s-${esc(o.status)}" data-id="${o.id}">
            <div class="order-head">
                <div><strong>${esc(o.order_number)}</strong> · ${esc(o.customer_name)} · <span class="muted">${esc(fmtDate(o.created_at))}</span></div>
                <div><strong>${esc(money(o.total))}</strong> <span class="pill ${esc(o.status)}">${esc(STATUS[o.status])}</span> ${payPill(o)} ${srcPill(o)}</div>
            </div>
            ${compact ? '' : `
            <ul class="order-items">
                ${o.items.map(i => `<li>${esc(i.name)} (${esc(i.option)}) ×${i.qty} — ${esc(money(i.price * i.qty))}</li>`).join('')}
            </ul>
            <div class="small">
                פריטים ${esc(money(o.items_total))}
                ${Number(o.discount) > 0 ? ` · הנחה ${esc(o.coupon_code)} -${esc(money(o.discount))}` : ''}
                · משלוח ${Number(o.shipping) === 0 ? 'חינם' : esc(money(o.shipping))}
            </div>
            <div class="small">📞 ${esc(o.phone)}${o.email ? ` · ✉️ <a href="mailto:${esc(o.email)}">${esc(o.email)}</a>` : ''} · ${o.delivery === 'pickup' ? '🏬 איסוף עצמי' : '📍 ' + esc(o.address)}${o.notes ? ` · 📝 ${esc(o.notes)}` : ''}</div>
            <div class="order-actions">
                <select data-status>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === o.status ? 'selected' : ''}>${v}</option>`).join('')}</select>
                <a class="btn small" target="_blank" rel="noopener" href="${esc(waLink(o.phone, `היי ${o.customer_name}, לגבי הזמנה ${o.order_number} מ-Elyashop`))}">💬 וואטסאפ ללקוח</a>
                <button type="button" class="btn small primary" data-compose>✉️ הודעה ללקוח</button>
                <a class="btn small" href="slip?ids=${o.id}" target="_blank">🖨️ תעודת משלוח</a>
                ${window.ElyaShipper ? window.ElyaShipper.buttons(o) : ''}
                <button type="button" class="btn small" data-edit-order>✏️ עריכת הזמנה</button>
                <input data-notes placeholder="הערה פנימית" value="${esc(o.admin_notes || '')}" style="flex:1;min-width:160px">
            </div>
            <div class="order-actions">
                <input data-track-num placeholder="מספר מעקב משלוח" value="${esc(o.tracking_number || '')}" dir="ltr" style="flex:1;min-width:160px">
                <input data-track-url placeholder="קישור למעקב (לא חובה)" value="${esc(o.tracking_url || '')}" dir="ltr" style="flex:2;min-width:200px">
            </div>
            ${window.ElyaShipper ? window.ElyaShipper.box(o) : ''}
            ${payRow(o)}
            ${supplyHtml(o)}
            ${delayHtml(o)}
            ${statusLogHtml(o)}
            ${messagesHtml(o)}
            <div class="order-editor" hidden></div>
            <div class="composer" hidden></div>`}
        </div>`;
    }
    // ---------- תשלום ----------
    const PAY_VIA = { bit: 'ביט', paybox: 'פייבוקס', transfer: 'העברה בנקאית', cash: 'מזומן', card_phone: 'אשראי בטלפון' };
    const ownRec = () => window.ELYA_OWN_RECEIPTS(state.settings);
    function payPill(o) {
        if (o.payment_status === 'paid') {
            const via = o.payment_method === 'card' ? 'אשראי באתר' : (PAY_VIA[(o.payment_info || {}).via] || 'שולם');
            return `<span class="pill paid" title="${esc(fmtDate(o.paid_at))}">💳 ${esc(via)}</span>`;
        }
        if (o.payment_status === 'refunded') return '<span class="pill cancelled">הוחזר</span>';
        if (o.payment_method === 'card' && o.payment_status === 'pending') return '<span class="pill new">ממתין לאשראי</span>';
        return '<span class="pill new">📱 תשלום בתיאום</span>';
    }
    function payRow(o) {
        if (o.payment_status === 'paid') {
            const i = o.payment_info || {};
            return `<div class="small">שולם ${esc(fmtDate(o.paid_at))}${o.payment_id ? ` · מזהה תשלום: ${esc(o.payment_id)}` : ''}${i.last4 ? ` · כרטיס ${esc(i.last4)}` : ''}${o.payment_method === 'card' && !i.own_receipt && !i.no_receipt ? ' · הקבלה הופקה אוטומטית ב-SUMIT' : ''}${i.document_number ? ` · קבלה ${esc(i.document_number)}` : ''}${i.own_receipt ? ` · <a href="receipt?n=${esc(i.document_number)}" target="_blank" rel="noopener">צפייה והדפסה</a>` : ''}${i.receipt_url ? ` · <a href="${esc(i.receipt_url)}" target="_blank" rel="noopener">צפייה בקבלה</a>` : ''}${i.silent ? ' · סומן ידנית, בלי SUMIT' : i.no_receipt ? (ownRec() ? ` · <button type="button" class="btn small" data-own-receipt="${esc(i.via)}">🧾 הפקת קבלה</button>` : ' · <b style="color:#c53030">בלי קבלה – להפיק ב-SUMIT</b>') : ''}</div>`;
        }
        if (o.status === 'cancelled') return '';
        return `<div class="order-actions">
                <select data-pay-via aria-label="סימון תשלום שהתקבל">
                    <option value="">🧾 התקבל תשלום? בחרו איך — תופק קבלה</option>
                    ${Object.entries(PAY_VIA).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
                </select>
                <select data-pay-silent aria-label="סימון כשולם בלי SUMIT">
                    <option value="">✓ סימון כשולם בלי SUMIT</option>
                    ${Object.entries(PAY_VIA).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
                </select>
                <button type="button" class="btn small" data-pay-link>💳 קישור לתשלום באשראי</button>

            </div>`;
    }
    $('#orders-list').addEventListener('click', async e => {
        const btn = e.target.closest('[data-pay-link]');
        if (!btn) return;
        const o = state.orders.find(x => x.id === Number(btn.closest('.order').dataset.id));
        await busy(btn, async () => {
            const { data, error } = await db.functions.invoke('pay', { body: { action: 'link', order: o.order_number } });
            const url = data && data.url;
            if (error || !url) { toast((data && data.error) || 'לא הצלחנו ליצור קישור לתשלום', true); return; }
            try { await navigator.clipboard.writeText(url); } catch (_) { /* ignore */ }
            const text = `היי ${String(o.customer_name || '').split(' ')[0]}, זה הקישור לתשלום מאובטח על הזמנה ${o.order_number} ב-Elyashop (${money(o.total)}):\n${url}\nהקישור בתוקף ל-3 ימים.${ownRec() ? '' : ' אחרי התשלום הקבלה תישלח אליך.'}`;
            window.open(waLink(o.phone, text), '_blank', 'noopener');
            toast('הקישור הועתק ונפתח בוואטסאפ ללקוח');
        });
    });
    $('#orders-list').addEventListener('change', async e => {
        const el = e.target.closest('[data-pay-via]');
        if (!el || !el.value) return;
        const via = el.value;
        const id = Number(el.closest('.order').dataset.id);
        const o = state.orders.find(x => x.id === id);
        el.disabled = true;
        const { data, error } = await db.functions.invoke('pay', { body: { action: 'receipt', order: o.order_number, via } });
        el.disabled = false;
        if (error || !data || !data.ok) {
            const msg = (data && data.error) || (error && error.message) || 'שגיאה';
            if (!confirm(`הקבלה לא הופקה (${msg}).\nלסמן את ההזמנה כשולמה בלי קבלה? אחר כך תצטרך להפיק אותה ${ownRec() ? 'מתוך ההזמנה' : 'ידנית ב-SUMIT'}.`)) { el.value = ''; return; }
            const patch = { payment_status: 'paid', paid_at: new Date().toISOString(), payment_info: { via, by: 'admin', no_receipt: true },
                ...(['new', 'confirmed'].includes(o.status) ? { status: 'paid' } : {}) };
            const r = await db.from('orders').update(patch).eq('id', id);
            if (r.error) { el.value = ''; return fail(r.error, 'סימון תשלום'); }
        }
        const { data: fresh } = await db.from('orders').select('*').eq('id', id);
        if (fresh && fresh[0]) Object.assign(o, fresh[0]);
        renderOrders();
        if (data && data.ok) {
            toast(`שולם ב${PAY_VIA[via]} · קבלה ${data.document_number || ''} הופקה${data.own ? '. להדפיס ולצרף לחבילה' : o.email ? ' ונשלחה ללקוח במייל' : ''}`);
            if (data.url) window.open(data.url, '_blank', 'noopener');
        }
    });

    // ---------- קבלה של החנות להזמנה ששולמה ועוד אין לה קבלה ----------
    $('#orders-list').addEventListener('click', async e => {
        const btn = e.target.closest('[data-own-receipt]');
        if (!btn) return;
        const o = state.orders.find(x => x.id === Number(btn.closest('.order').dataset.id));
        await busy(btn, async () => {
            const { data, error } = await db.functions.invoke('pay', { body: { action: 'receipt', order: o.order_number, via: btn.dataset.ownReceipt } });
            if (error || !data || !data.ok) { toast((data && data.error) || 'הקבלה לא הופקה', true); return; }
            toast(`קבלה ${data.document_number} הופקה`);
            window.open(data.url, '_blank', 'noopener');
            await loadOrders();
        });
    });

    // ---------- סימון כשולם בלי SUMIT ----------
    $('#orders-list').addEventListener('change', async e => {
        const el = e.target.closest('[data-pay-silent]');
        if (!el || !el.value) return;
        const via = el.value;
        const id = Number(el.closest('.order').dataset.id);
        const o = state.orders.find(x => x.id === id);
        el.disabled = true;
        const patch = { payment_status: 'paid', paid_at: new Date().toISOString(), payment_info: { via, by: 'admin', silent: true },
            ...(['new', 'confirmed'].includes(o.status) ? { status: 'paid' } : {}) };
        const { error } = await db.from('orders').update(patch).eq('id', id);
        el.disabled = false;
        if (error) { el.value = ''; return fail(error, 'סימון תשלום'); }
        const { data: fresh } = await db.from('orders').select('*').eq('id', id);
        Object.assign(o, (fresh && fresh[0]) || patch);
        renderOrders();
        toast(`סומן כשולם ב${PAY_VIA[via]}`);
    });

    // ---------- עריכת הזמנה ----------
    function editLineHtml(l) {
        return `<div class="order-actions" data-eline data-variant="${esc(l.variant_id || '')}" data-name="${esc(l.name)}" data-option="${esc(l.option || '')}" data-sku="${esc(l.sku || '')}">
            <span style="flex:2;min-width:200px">${esc(l.name)}${l.option ? ' (' + esc(l.option) + ')' : ''}</span>
            <label class="small">מחיר <input data-eprice type="number" min="0" step="0.01" value="${esc(l.price)}" style="width:90px"></label>
            <label class="small">כמות <input data-eqty type="number" min="1" max="99" value="${esc(l.qty)}" style="width:70px"></label>
            <button type="button" class="btn small" data-edel aria-label="הסרת פריט">✕</button></div>`;
    }
    function editorLines(box) {
        return $$('[data-eline]', box).map(r => ({
            variant_id: r.dataset.variant || null, name: r.dataset.name, option: r.dataset.option, sku: r.dataset.sku || null,
            price: Math.round((Number($('[data-eprice]', r).value) || 0) * 100) / 100,
            qty: Math.max(1, Math.min(99, parseInt($('[data-eqty]', r).value, 10) || 1))
        }));
    }
    function editorCalc(box, o) {
        const lines = editorLines(box);
        const itemsTotal = lines.reduce((a, l) => a + l.price * l.qty, 0);
        const discount = Number($('[data-ediscount]', box).value) || 0;
        const shipping = Number($('[data-eship]', box).value) || 0;
        const total = Math.round((itemsTotal - discount + shipping) * 100) / 100;
        const diff = Math.round((total - Number(o.total)) * 100) / 100;
        $('[data-etotal]', box).innerHTML = `פריטים ${esc(money(itemsTotal))} · סה"כ <strong>${esc(money(total))}</strong>` +
            (diff ? ` <span style="color:#c53030">(${diff > 0 ? '+' : '-'}${esc(money(Math.abs(diff)))} מהסכום הקודם)</span>` : '') +
            (diff && o.payment_status === 'paid' ? ' <b style="color:#c53030">· ההזמנה כבר שולמה</b>' : '');
        return { lines, itemsTotal: Math.round(itemsTotal * 100) / 100, discount, shipping, total, diff };
    }
    function openEditor(orderEl) {
        const o = state.orders.find(x => x.id === Number(orderEl.dataset.id));
        const box = $('.order-editor', orderEl);
        if (!box.hidden) { box.hidden = true; return; }
        const pickup = o.delivery === 'pickup';
        const street = o.street || (!o.city && !pickup ? o.address : '') || '';
        box.hidden = false;
        box.innerHTML = `
            <h3 style="margin:.8rem 0 .4rem">עריכת הזמנה ${esc(o.order_number)}</h3>
            <div class="grid-form">
                <label>שם<input data-ename maxlength="100" value="${esc(o.customer_name)}"></label>
                <label>טלפון<input data-ephone dir="ltr" maxlength="20" value="${esc(o.phone)}"></label>
                <label>אימייל<input data-eemail type="email" dir="ltr" maxlength="200" value="${esc(o.email || '')}"></label>
                <label>משלוח<select data-edelivery><option value="delivery" ${pickup ? '' : 'selected'}>משלוח</option><option value="pickup" ${pickup ? 'selected' : ''}>איסוף עצמי</option></select></label>
                <label>עיר<input data-ecity maxlength="80" value="${esc(o.city || '')}"></label>
                <label>רחוב ומספר<input data-estreet maxlength="200" value="${esc(street)}"></label>
                <label class="wide">הערות הלקוח<input data-enotes maxlength="1000" value="${esc(o.notes || '')}"></label>
            </div>
            <div data-elines style="margin-top:.6rem">${o.items.map(editLineHtml).join('')}</div>
            <div class="order-actions">
                <select data-eadd style="flex:2;min-width:220px"><option value="">➕ הוספת מוצר מהחנות</option>${manualVariants().map(v => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('')}</select>
                <input data-ecname placeholder="או פריט חופשי – שם" maxlength="200" style="flex:1;min-width:140px">
                <input data-ecprice type="number" min="0" step="0.01" placeholder="מחיר" style="width:90px">
                <button type="button" class="btn small" data-ecadd>הוספה</button>
            </div>
            <div class="order-actions">
                <label class="small">הנחה ₪ <input data-ediscount type="number" min="0" step="0.01" value="${esc(o.discount)}" style="width:90px"></label>
                <label class="small">דמי משלוח ₪ <input data-eship type="number" min="0" step="0.01" value="${esc(o.shipping)}" style="width:90px"></label>
                <span class="small" data-etotal style="flex:1"></span>
            </div>
            <div class="order-actions">
                <button type="button" class="btn small primary" data-esave>💾 שמירת השינויים</button>
                <button type="button" class="btn small" data-eclose>ביטול</button>
            </div>`;
        editorCalc(box, o);
    }
    function findVariant(id) {
        for (const p of state.products || []) for (const v of p.product_variants) if (v.id === id) return { p, v };
        return null;
    }
    $('#orders-list').addEventListener('input', e => {
        const box = e.target.closest('.order-editor'); if (!box) return;
        editorCalc(box, state.orders.find(x => x.id === Number(box.closest('.order').dataset.id)));
    });
    $('#orders-list').addEventListener('change', e => {
        const sel = e.target.closest('[data-eadd]'); if (!sel || !sel.value) return;
        const box = sel.closest('.order-editor');
        const f = findVariant(sel.value); sel.value = '';
        if (!f) return;
        const same = $$('[data-eline]', box).find(r => r.dataset.variant === f.v.id);
        if (same) { const q = $('[data-eqty]', same); q.value = (parseInt(q.value, 10) || 0) + 1; }
        else $('[data-elines]', box).insertAdjacentHTML('beforeend', editLineHtml({ variant_id: f.v.id, name: f.p.name, option: f.v.option, sku: f.v.sku, price: Number(f.v.price), qty: 1 }));
        editorCalc(box, state.orders.find(x => x.id === Number(box.closest('.order').dataset.id)));
    });
    $('#orders-list').addEventListener('click', async e => {
        const orderEl = e.target.closest('.order'); if (!orderEl) return;
        if (e.target.closest('[data-edit-order]')) { openEditor(orderEl); return; }
        const box = e.target.closest('.order-editor'); if (!box) return;
        const o = state.orders.find(x => x.id === Number(orderEl.dataset.id));
        if (e.target.closest('[data-eclose]')) { box.hidden = true; return; }
        if (e.target.closest('[data-edel]')) { e.target.closest('[data-eline]').remove(); editorCalc(box, o); return; }
        if (e.target.closest('[data-ecadd]')) {
            const name = $('[data-ecname]', box).value.trim(), price = Number($('[data-ecprice]', box).value);
            if (!name || !(price >= 0) || $('[data-ecprice]', box).value === '') { toast('צריך שם ומחיר לפריט', true); return; }
            $('[data-elines]', box).insertAdjacentHTML('beforeend', editLineHtml({ variant_id: null, name, option: '', price, qty: 1 }));
            $('[data-ecname]', box).value = ''; $('[data-ecprice]', box).value = '';
            editorCalc(box, o); return;
        }
        if (!e.target.closest('[data-esave]')) return;
        const c = editorCalc(box, o);
        if (!c.lines.length) { toast('בהזמנה צריך להיות לפחות פריט אחד', true); return; }
        const name = $('[data-ename]', box).value.trim(), phone = $('[data-ephone]', box).value.trim();
        if (name.length < 2) { toast('נא למלא שם', true); return; }
        if (!phone) { toast('נא למלא טלפון', true); return; }
        if (c.total < 0) { toast('הסכום יוצא שלילי, בדוק את ההנחה', true); return; }
        if (c.diff && o.payment_status === 'paid' &&
            !confirm(`ההזמנה כבר שולמה (${money(o.total)}). הסכום החדש ${money(c.total)}, ${c.diff > 0 ? 'הלקוח צריך להשלים' : 'צריך להחזיר ללקוח'} ${money(Math.abs(c.diff))}.\nלשמור?`)) return;
        const delivery = $('[data-edelivery]', box).value;
        const city = $('[data-ecity]', box).value.trim(), street = $('[data-estreet]', box).value.trim();
        const stamp = `✏️ נערכה ${fmtDate(new Date())}${c.diff ? `: ${money(o.total)} → ${money(c.total)}` : ''}`;
        const patch = {
            customer_name: name, phone, email: $('[data-eemail]', box).value.trim().toLowerCase() || null,
            delivery, city: city || null, street: street || null,
            address: delivery === 'pickup' ? 'איסוף עצמי' : ([street, city].filter(Boolean).join(', ') || o.address),
            notes: $('[data-enotes]', box).value.trim() || null,
            items: c.lines, items_total: c.itemsTotal, discount: c.discount, shipping: c.shipping, total: c.total,
            admin_notes: [o.admin_notes, stamp].filter(Boolean).join('\n')
        };
        const btn = e.target.closest('[data-esave]'); btn.disabled = true;
        const { error } = await db.from('orders').update(patch).eq('id', o.id);
        btn.disabled = false;
        if (error) return fail(error, 'שמירת ההזמנה');
        // עדכון המלאי לפי ההפרש בכמויות
        const qtyMap = items => items.reduce((m, l) => (l.variant_id ? m.set(l.variant_id, (m.get(l.variant_id) || 0) + Number(l.qty)) : m), new Map());
        const before = qtyMap(o.items), after = qtyMap(c.lines);
        for (const vid of new Set([...before.keys(), ...after.keys()])) {
            const d = (after.get(vid) || 0) - (before.get(vid) || 0);
            const f = findVariant(vid);
            if (!d || !f || f.v.stock === null || f.v.stock === undefined) continue;
            const r = await db.from('product_variants').update({ stock: f.v.stock - d }).eq('id', vid);
            if (!r.error) f.v.stock -= d;
        }
        Object.assign(o, patch);
        renderOrders();
        toast('ההזמנה עודכנה');
    });

    // ---------- תשלום או קבלה ידנית (בלי הזמנה מהאתר) ----------
    function manualVariants() {
        return (state.products || []).flatMap(p => p.product_variants.filter(v => v.active !== false)
            .map(v => ({ id: v.id, label: `${p.name}${p.product_variants.length > 1 ? ' · ' + v.option : ''} — ${money(v.price)}`, price: Number(v.price) })));
    }
    function manualLineHtml() {
        return `<div class="order-actions" data-mline>
            <select data-mvar style="flex:2;min-width:220px"><option value="">— בחירת מוצר —</option>${manualVariants().map(v => `<option value="${esc(v.id)}" data-price="${v.price}">${esc(v.label)}</option>`).join('')}</select>
            <input data-mqty type="number" min="1" max="99" value="1" style="width:70px" aria-label="כמות">
            <button type="button" class="btn small" data-mdel>✕</button></div>`;
    }
    function manualTotal() {
        const box = $('#manual-pay');
        let t = 0;
        $$('[data-mline]', box).forEach(l => { const opt = $('[data-mvar]', l).selectedOptions[0]; if (opt && opt.value) t += Number(opt.dataset.price) * (parseInt($('[data-mqty]', l).value, 10) || 1); });
        const cp = Number($('#m-cprice').value) || 0, cq = parseInt($('#m-cqty').value, 10) || 1;
        if ($('#m-cname').value.trim() && cp > 0) t += cp * cq;
        t += Number($('#m-ship').value) || 0;
        $('#m-total').textContent = money(t);
        return t;
    }
    function openManual() {
        const box = $('#manual-pay');
        if (!box.hidden) { box.hidden = true; return; }
        box.hidden = false;
        box.innerHTML = `
            <h2 style="margin-top:0">תשלום או קבלה ידנית</h2>
            <p class="small muted">ללקוח שקנה בוואטסאפ, בטלפון או באיסוף. נוצרת הזמנה בפאנל, ואחר כך שולחים לו קישור לתשלום באשראי, או מפיקים קבלה על תשלום שכבר התקבל.</p>
            <div class="grid-form">
                <label>שם הלקוח *<input id="m-name" maxlength="100"></label>
                <label>טלפון<input id="m-phone" dir="ltr" maxlength="20" placeholder="050-1234567"></label>
                <label>אימייל (לשליחת הקבלה)<input id="m-email" type="email" dir="ltr" maxlength="200"></label>
            </div>
            <h3 style="margin:1rem 0 .3rem">מוצרים</h3>
            <div id="m-lines">${manualLineHtml()}</div>
            <button type="button" class="btn small" id="m-addline">+ עוד מוצר</button>
            <div class="grid-form" style="margin-top:.8rem">
                <label>פריט חופשי (לא חובה)<input id="m-cname" maxlength="120" placeholder="למשל: התקנה"></label>
                <label>מחיר (₪)<input id="m-cprice" type="number" min="0" step="1"></label>
                <label>כמות<input id="m-cqty" type="number" min="1" value="1"></label>
                <label>משלוח (₪)<input id="m-ship" type="number" min="0" step="1" value="0"></label>
            </div>
            <p style="font-size:1.2rem;margin:.8rem 0">סה"כ: <strong id="m-total">₪0</strong></p>
            <div class="order-actions">
                <button type="button" class="btn primary" id="m-link">💳 יצירת קישור לתשלום ושליחה בוואטסאפ</button>
                <span class="muted">או</span>
                <select id="m-via" style="width:auto"><option value="">🧾 הפקת קבלה — שולם ב...</option>${Object.entries(PAY_VIA).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
                <button type="button" class="btn" id="m-receipt">הפקת קבלה</button>
                <button type="button" class="btn small" id="m-close">סגירה</button>
            </div>`;
        manualTotal();
    }
    async function submitManual(mode, btn) {
        const lines = $$('#m-lines [data-mline]').map(l => ({ variant_id: $('[data-mvar]', l).value, qty: $('[data-mqty]', l).value })).filter(l => l.variant_id);
        const custom = $('#m-cname').value.trim() ? [{ name: $('#m-cname').value.trim(), price: $('#m-cprice').value, qty: $('#m-cqty').value }] : [];
        const customer = { name: $('#m-name').value.trim(), phone: $('#m-phone').value.trim(), email: $('#m-email').value.trim() };
        const via = $('#m-via').value;
        if (!customer.name) { toast('חסר שם לקוח', true); return; }
        if (!lines.length && !custom.length) { toast('לא נבחרו מוצרים', true); return; }
        if (mode === 'receipt' && !via) { toast('בחרו איך הלקוח שילם', true); return; }
        if (mode === 'link' && !customer.phone) { toast('כדי לשלוח בוואטסאפ צריך טלפון', true); return; }
        await busy(btn, async () => {
            const { data, error } = await db.functions.invoke('pay', { body: { action: 'manual', mode, via, customer, lines, custom, shipping: $('#m-ship').value } });
            if (error || !data || data.error) { toast((data && data.error) || 'הפעולה נכשלה', true); return; }
            if (mode === 'link') {
                try { await navigator.clipboard.writeText(data.url); } catch (_) { /* ignore */ }
                const text = `היי ${customer.name.split(' ')[0]}, זה הקישור לתשלום מאובטח על הזמנה ${data.order} ב-Elyashop (${money(data.total)}):\n${data.url}\nהקישור בתוקף ל-3 ימים.${ownRec() ? '' : ' אחרי התשלום הקבלה תישלח אליך.'}`;
                window.open(waLink(customer.phone, text), '_blank', 'noopener');
                toast(`נוצרה הזמנה ${data.order}. הקישור הועתק ונפתח בוואטסאפ`);
            } else {
                toast(`נוצרה הזמנה ${data.order} · קבלה ${data.document_number || ''} הופקה${data.own ? '. להדפיס ולמסור ללקוח' : customer.email ? ' ונשלחה במייל' : ''}`);
                if (data.url) window.open(data.url, '_blank', 'noopener');
            }
            $('#manual-pay').hidden = true;
            await loadOrders();
        });
    }
    document.addEventListener('click', e => {
        if (e.target.closest('#manual-open')) { openManual(); return; }
        if (!e.target.closest('#manual-pay')) return;
        if (e.target.closest('#m-addline')) { $('#m-lines').insertAdjacentHTML('beforeend', manualLineHtml()); return; }
        if (e.target.closest('[data-mdel]')) { e.target.closest('[data-mline]').remove(); manualTotal(); return; }
        if (e.target.closest('#m-close')) { $('#manual-pay').hidden = true; return; }
        if (e.target.closest('#m-link')) { submitManual('link', e.target.closest('#m-link')); return; }
        if (e.target.closest('#m-receipt')) { submitManual('receipt', e.target.closest('#m-receipt')); }
    });
    document.addEventListener('input', e => { if (e.target.closest('#manual-pay')) manualTotal(); });
    document.addEventListener('change', e => { if (e.target.closest('#manual-pay')) manualTotal(); });

    function statusLogHtml(o) {
        const log = Array.isArray(o.status_log) ? o.status_log : [];
        if (log.length < 2) return '';
        return `<div class="small muted" style="margin-top:.4rem">היסטוריה: ${log.map(x => `${esc(STATUS[x.status] || x.status)} ${esc(fmtDate(x.at))}`).join(' ← ')}</div>`;
    }
    function messagesHtml(o) {
        const m = Array.isArray(o.messages) ? o.messages : [];
        if (!m.length) return '';
        const tpl = id => ((state.templates || []).find(t => t.id === id) || {}).title || id || 'הודעה';
        return `<div class="small muted">הודעות שנשלחו: ${m.map(x => `${x.channel === 'email' ? '✉️' : '💬'} ${esc(tpl(x.template))} (${esc(fmtDate(x.at))})`).join(' · ')}</div>`;
    }

    // ---------- הודעות ללקוח מתבנית ----------
    function fillTemplate(t, o) {
        const s = state.settings || {};
        const site = String(s.siteUrl || 'https://www.elyashop.net').replace(/\/$/, '');
        const vars = {
            name: String(o.customer_name || '').split(' ')[0], fullName: o.customer_name || '', order: o.order_number || '',
            total: money(o.total), items: (o.items || []).map(i => `• ${i.name} · ${i.option} ×${i.qty}`).join('\n'),
            tracking: o.tracking_number || '—', trackingUrl: o.tracking_url || '',
            statusLink: `${site}/track?o=${o.order_number}`, reviewLink: `${site}/review?o=${encodeURIComponent(o.order_number || '')}&k=${encodeURIComponent(o.review_token || '')}`, store: s.storeName || 'Elyashop',
            whatsapp: s.whatsappDisplay || '', pickupAddress: (state.pickup_private || {}).address || s.pickupAddressPrivate || s.pickupAddress || 'נקודת האיסוף'
        };
        return String(t || '').replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
    }
    function openComposer(orderEl, preferId) {
        const o = state.orders.find(x => x.id === Number(orderEl.dataset.id));
        const box = $('.composer', orderEl);
        const list = state.templates || [];
        const pick = list.find(t => t.id === preferId) || list.find(t => t.autoStatus === o.status) || list[0];
        box.hidden = false;
        box.innerHTML = `
            <div class="grid-form" style="margin-top:.6rem">
                <label>תבנית<select data-tpl>${list.map(t => `<option value="${esc(t.id)}" ${pick && t.id === pick.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}<option value="">— הודעה חופשית —</option></select></label>
                <label>נושא (למייל)<input data-subj></label>
                <label class="wide">תוכן ההודעה (אפשר לערוך לפני שליחה)<textarea data-body rows="7"></textarea></label>
            </div>
            <div class="order-actions">
                <button type="button" class="btn small primary" data-send-wa>💬 שליחה בוואטסאפ</button>
                <button type="button" class="btn small primary" data-send-mail ${o.email ? '' : 'disabled title="ללקוח אין אימייל"'}>✉️ שליחה במייל${o.email ? '' : ' (אין אימייל)'}</button>
                <button type="button" class="btn small" data-close-composer>סגירה</button>
            </div>`;
        const apply = () => {
            const t = list.find(x => x.id === $('[data-tpl]', box).value);
            $('[data-subj]', box).value = t ? fillTemplate(t.subject, o) : '';
            $('[data-body]', box).value = t ? fillTemplate(t.body, o) : '';
        };
        $('[data-tpl]', box).addEventListener('change', apply);
        apply();
    }
    $('#orders-list').addEventListener('click', async e => {
        const orderEl = e.target.closest('.order');
        if (!orderEl) return;
        const o = state.orders.find(x => x.id === Number(orderEl.dataset.id));
        const box = $('.composer', orderEl);
        if (e.target.closest('[data-compose]')) { box.hidden ? openComposer(orderEl) : (box.hidden = true); return; }
        if (e.target.closest('[data-close-composer]')) { box.hidden = true; return; }
        const tplId = box && $('[data-tpl]', box) ? $('[data-tpl]', box).value || 'custom' : 'custom';
        if (e.target.closest('[data-send-wa]')) {
            const body = $('[data-body]', box).value.trim();
            if (!body) { toast('ההודעה ריקה', true); return; }
            window.open(waLink(o.phone, body), '_blank', 'noopener');
            const { error } = await db.rpc('admin_log_message', { p_order_id: o.id, p_channel: 'whatsapp', p_template: tplId });
            if (!error) { (o.messages = o.messages || []).push({ channel: 'whatsapp', template: tplId, at: new Date().toISOString() }); }
            box.hidden = true; renderOrders();
            return;
        }
        if (e.target.closest('[data-send-mail]')) {
            const btn = e.target.closest('[data-send-mail]');
            const subject = $('[data-subj]', box).value.trim(), body = $('[data-body]', box).value.trim();
            if (!subject || !body) { toast('חסר נושא או תוכן', true); return; }
            await busy(btn, async () => {
                const { error } = await db.rpc('admin_send_email', { p_order_id: o.id, p_subject: subject, p_body: body, p_template: tplId });
                if (error) return fail(error, 'שליחת המייל');
                (o.messages = o.messages || []).push({ channel: 'email', template: tplId, at: new Date().toISOString() });
                toast('המייל נשלח ללקוח');
                renderOrders();
            });
        }
    });
    function renderOrders() {
        const f = $('#orders-filter').value;
        const q = $('#orders-search').value.trim().toLowerCase();
        const list = state.orders.filter(o => (!f || o.status === f) &&
            (!q || [o.order_number, o.customer_name, o.phone, o.email || ''].some(x => String(x).toLowerCase().includes(q))));
        $('#orders-list').innerHTML = list.length ? list.map(o => orderHtml(o)).join('') : '<p class="muted">אין הזמנות להצגה</p>';
        const cnt = k => state.orders.filter(o => !k || o.status === k).length;
        $('#orders-chips').innerHTML = [['', 'הכול'], ...Object.entries(STATUS)].map(([k, v]) =>
            `<button type="button" data-chip="${k}" class="${f === k ? 'on' : ''}">${v}<b>${cnt(k)}</b></button>`).join('');
        updateBadges();
    }
    $('#orders-chips').addEventListener('click', e => {
        const b = e.target.closest('[data-chip]'); if (!b) return;
        $('#orders-filter').value = b.dataset.chip; renderOrders();
    });
    $('#orders-filter').addEventListener('change', renderOrders);
    $('#orders-search').addEventListener('input', renderOrders);
    $('#orders-refresh').addEventListener('click', e => busy(e.target, loadOrders));
    function filteredOrders() {
        const f = $('#orders-filter').value, q = $('#orders-search').value.trim().toLowerCase();
        return state.orders.filter(o => (!f || o.status === f) &&
            (!q || [o.order_number, o.customer_name, o.phone, o.email || ''].some(x => String(x).toLowerCase().includes(q))));
    }
    $('#orders-print').addEventListener('click', () => {
        const list = filteredOrders().filter(o => ['confirmed', 'paid'].includes(o.status));
        if (!list.length) { toast('אין הזמנות שאושרו או שולמו ברשימה', true); return; }
        window.open('slip?ids=' + list.map(o => o.id).join(','), '_blank');
    });
    $('#orders-export').addEventListener('click', () => {
        const list = filteredOrders();
        const cols = [['מספר הזמנה', o => o.order_number], ['תאריך', o => fmtDate(o.created_at)], ['סטטוס', o => STATUS[o.status]],
            ['שם', o => o.customer_name], ['טלפון', o => o.phone], ['אימייל', o => o.email || ''],
            ['משלוח', o => o.delivery === 'pickup' ? 'איסוף עצמי' : o.address],
            ['פריטים', o => o.items.map(i => `${i.name} (${i.option}) x${i.qty}`).join(' | ')],
            ['סכום פריטים', o => o.items_total], ['הנחה', o => o.discount], ['קופון', o => o.coupon_code || ''], ['מקור', o => o.source === 'meta' ? 'מטא' : String(o.source || '').startsWith('meta.') ? 'מטא · ' + adName(o.source) : o.source === 'whatsapp' ? 'ווטסאפ' : (o.source || '')],
            ['דמי משלוח', o => o.shipping], ['סה"כ', o => o.total], ['מספר מעקב', o => o.tracking_number || ''], ['הערות', o => o.notes || '']];
        const cell = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
        const csv = '\ufeff' + [cols.map(c => c[0]).join(','), ...list.map(o => cols.map(c => cell(c[1](o))).join(','))].join('\r\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        a.download = `elyashop-orders-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        toast(`יוצאו ${list.length} הזמנות`);
    });
    $('#orders-list').addEventListener('change', async e => {
        const el = e.target.closest('[data-status],[data-notes],[data-track-num],[data-track-url]');
        if (!el) return;
        const id = Number(el.closest('.order').dataset.id);
        const val = el.value.trim() || null;
        const patch = el.matches('[data-status]') ? { status: el.value }
            : el.matches('[data-notes]') ? { admin_notes: val }
            : el.matches('[data-track-num]') ? { tracking_number: val } : { tracking_url: val };
        if (patch.tracking_url && !/^https?:\/\//.test(patch.tracking_url)) { toast('הקישור צריך להתחיל ב-https://', true); return; }
        const { error } = await db.from('orders').update(patch).eq('id', id);
        if (error) return fail(error, 'עדכון הזמנה');
        if (patch.status) {
            // רענון כדי לקבל את יומן הסטטוסים וההודעות שנשלחו אוטומטית
            const { data } = await db.from('orders').select('*').eq('id', id);
            if (data && data[0]) Object.assign(state.orders.find(o => o.id === id), data[0]);
            else Object.assign(state.orders.find(o => o.id === id), patch);
            renderOrders();
            const o = state.orders.find(x => x.id === id);
            const auto = (state.templates || []).find(t => t.autoStatus === patch.status);
            const sentNow = auto && o.email && state.settings.customerEmails;
            toast(sentNow ? `נשמר, ונשלח ללקוח מייל: ${auto.title}` : 'נשמר');
            const tpl = (state.templates || []).find(t => t.autoStatus === patch.status || t.id === patch.status);
            const orderEl = $(`#orders-list .order[data-id="${id}"]`);
            if (tpl && orderEl && !sentNow) openComposer(orderEl, tpl.id);
            return;
        }
        Object.assign(state.orders.find(o => o.id === id), patch);
        toast('נשמר');
    });

    // ---------- דשבורד ----------
    // התקופה נבחרת בכפתורים שמעל הדשבורד (admin-range.js), ומשותפת לכרטיס המבקרים
    $('#period').outerHTML = window.ElyaRange.html('dash', '30');
    document.addEventListener('elya:range', e => { if (e.detail.scope === 'dash') renderDashboard(); });
    function costMap() {
        const m = new Map();
        state.products.forEach(p => p.product_variants.forEach(v => { if (v._priv && v._priv.cost !== null && v._priv.cost !== undefined) m.set(v.id, Number(v._priv.cost)); }));
        return m;
    }
    function periodStats(from, to) {
        const list = state.orders.filter(o => o.status !== 'cancelled' && new Date(o.created_at) >= from && new Date(o.created_at) < to);
        const revenue = list.reduce((a, o) => a + Number(o.total), 0);
        const costs = costMap();
        let cogs = 0, known = 0, units = 0;
        list.forEach(o => o.items.forEach(i => { units += i.qty; if (costs.has(i.variant_id)) { cogs += costs.get(i.variant_id) * i.qty; known += Number(i.price) * i.qty; } }));
        const phones = new Set(list.map(o => String(o.phone).replace(/\D/g, '').slice(-9)));
        return { list, revenue, count: list.length, avg: list.length ? revenue / list.length : 0, units, cogs, known, customers: phones.size };
    }
    function delta(cur, prev) {
        if (!prev) return cur ? '<span class="delta up">חדש בתקופה</span>' : '<span class="delta flat">—</span>';
        const d = Math.round((cur - prev) / prev * 100);
        return `<span class="delta ${d > 0 ? 'up' : d < 0 ? 'down' : 'flat'}">${d > 0 ? '▲' : d < 0 ? '▼' : ''} ${Math.abs(d)}% מהתקופה הקודמת</span>`;
    }
    function renderDashboard() {
        const day = 864e5, r = window.ElyaRange.get('dash');
        const from = new Date(r.from + 'T00:00:00'), to = new Date(Date.parse(r.to + 'T00:00:00') + day);
        const prevFrom = new Date(from.getTime() - r.days * day);
        const cur = periodStats(from, to), prev = periodStats(prevFrom, from);
        const profit = cur.known ? cur.known - cur.cogs : null;
        const kpis = [
            ['מכירות', money(cur.revenue), delta(cur.revenue, prev.revenue)],
            ['הזמנות', cur.count, delta(cur.count, prev.count)],
            ['ממוצע להזמנה', money(cur.avg), delta(cur.avg, prev.avg)],
            ['רווח גולמי משוער', profit === null ? '—' : money(profit),
                profit === null ? '<span class="delta flat">מלא עלויות בדגמים כדי לראות</span>' : `<span class="delta flat">על ${Math.round(cur.known / (cur.revenue || 1) * 100)}% מהמכירות שיש להן עלות</span>`]
        ];
        $('#kpis').innerHTML = kpis.map(([l, v, d]) => `<div class="kpi"><div class="lbl">${l}</div><div class="val">${esc(v)}</div>${d}</div>`).join('');

        // גרף מכירות: לפי שעה ביום אחד, לפי יום עד חודשיים, לפי שבוע או חודש בתקופות ארוכות
        const hourly = r.days === 1;
        const pts = cur.list.map(o => {
            const t = new Date(o.created_at);
            return { date: t.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }), hour: Number(t.toLocaleString('en-US', { timeZone: 'Asia/Jerusalem', hour: 'numeric', hour12: false })) % 24, revenue: Number(o.total) || 0, orders: 1 };
        });
        window.ElyaChart.mount($('#sales-chart'), {
            from: r.from, to: r.to, hourly, points: pts,
            metrics: [{ key: 'revenue', label: 'מכירות ₪', fmt: money, axis: v => '₪' + (v >= 1e4 ? Math.round(v / 1000) + 'K' : Math.round(v).toLocaleString('he-IL')) }, { key: 'orders', label: 'הזמנות' }]
        });
        $('#chart-note').textContent = r.label;
        // לטיפול עכשיו
        const cnt = st => state.orders.filter(o => o.status === st).length;
        const short = state.orders.filter(o => supply(o).some(x => !x.ok)).length, onWay = state.orders.filter(o => { const s = supply(o); return s.length && s.every(x => x.ok); }).length;
        const todo = [
            [cnt('new'), 'הזמנות חדשות לאשר', 'orange', 'orders', 'new'],
            [cnt('confirmed'), 'ממתינות לתשלום', 'blue', 'orders', 'confirmed'],
            [cnt('paid'), 'שולמו, צריך לשלוח', 'green', 'orders', 'paid'],
            [state.orders.filter(needsDelayMsg).length, 'לקוחות לעדכן שמוצר מתעכב', 'orange', 'orders', ''],
            [short, 'הזמנות שצריך להזמין להן מהספק', 'red', 'orders', ''],
            [onWay, 'הזמנות שמחכות לסחורה שבדרך', 'blue', 'orders', ''],
            [state.pendingReviews || 0, 'ביקורות לאישור', 'purple', 'settings:reviews', null]
        ];
        const chats = state.waitingChats || 0;
        $('#todo').innerHTML = `<a class="todo-item${chats ? '' : ' zero'}" href="inbox#wait" target="_blank" rel="noopener"><b class="n teal">${chats}</b><span>צ'אטים שמחכים לתשובה שלך</span>↗</a>`
            + todo.map(([n, t, c, tab, f]) => `<button type="button" class="todo-item${n ? '' : ' zero'}" data-goto="${tab}"${f !== null ? ` data-filter="${f}"` : ''}><b class="n ${c}">${n}</b><span>${t}</span>←</button>`).join('');

        // מוצרים מובילים בתקופה
        const agg = new Map();
        cur.list.forEach(o => o.items.forEach(i => { const k = i.name; const a = agg.get(k) || { qty: 0, sum: 0 }; a.qty += i.qty; a.sum += Number(i.price) * i.qty; agg.set(k, a); }));
        const top = [...agg.entries()].sort((a, b) => b[1].sum - a[1].sum).slice(0, 6);
        const topMax = top.length ? top[0][1].sum : 1;
        $('#top-products').innerHTML = top.length ? top.map(([name, a]) => `<div class="rank"><span>${esc(name)}</span><b>${money(a.sum)} · ${a.qty} יח'</b><div class="meter"><i style="width:${Math.round(a.sum / topMax * 100)}%"></i></div></div>`).join('') : '<p class="muted">אין מכירות בתקופה</p>';

        // מלאי
        const ls = lowStock();
        const tracked = state.products.reduce((a, p) => a + p.product_variants.filter(v => v.stock !== null && v.stock !== undefined).length, 0);
        $('#stock-watch').innerHTML = ls.length ? ls.slice(0, 8).map(({ p, v }) => `<div class="mini-row"><span>${esc(p.name)} · ${esc(v.option)}</span><b style="color:${v.stock <= 0 ? 'var(--red)' : '#8A5A0B'}">${v.stock}</b></div>`).join('') + (ls.length > 8 ? `<p class="muted small">ועוד ${ls.length - 8}</p>` : '')
            : `<p class="muted">${tracked ? 'אין מוצרים במלאי נמוך 👍' : 'עוד לא הזנת מלאי לאף דגם. אפשר בלשונית מוצרים.'}</p>`;
        $('#stock-watch').insertAdjacentHTML('beforeend', '<p style="margin:.6rem 0 0"><a class="btn small" href="stock#order" target="_blank" rel="noopener">🛒 מה להזמין מאליאקספרס ↗</a></p>');

        // פילוח לפי סטטוס (כל הזמנים)
        $('#status-split').innerHTML = Object.entries(STATUS).map(([k, v]) => `<div class="mini-row"><span class="pill ${k}">${v}</span><b>${cnt(k)}</b></div>`).join('')
            + `<div class="mini-row"><span>לקוחות בתקופה</span><b>${cur.customers}</b></div>`;

        const recent = state.orders.slice(0, 6);
        $('#recent-orders').innerHTML = recent.length ? recent.map(o => orderHtml(o, true)).join('') : '<p class="muted">עדיין אין הזמנות</p>';
        const rv = (state.reviews || []).slice(0, 4);
        $('#recent-reviews').innerHTML = rv.length ? rv.map(r => `<div class="mini-row"><span>${'★'.repeat(r.rating)} ${esc(r.display_name)}<br><span class="muted small">${esc(String(r.text).slice(0, 60))}${String(r.text).length > 60 ? '…' : ''}</span></span>${r.approved ? '' : '<span class="pill new">לאישור</span>'}</div>`).join('') : '<p class="muted">עדיין אין ביקורות</p>';
    }

    // ---------- מוצרים ----------
    async function loadProducts() {
        const { data, error } = await db.from('products')
            .select('*, product_variants(*)').order('sort_order');
        if (error) return fail(error, 'טעינת מוצרים');
        const priv = await db.from('variant_private').select('*');
        const pmap = new Map((priv.data || []).map(x => [x.variant_id, x]));
        const wasOpen = new Set((state.products || []).filter(p => p._open).map(p => p.id));
        state.products = data.map(p => ({ ...p, _open: wasOpen.has(p.id), product_variants: p.product_variants.sort((a, b) => a.sort_order - b.sort_order)
            .map(v => ({ ...v, _priv: pmap.get(v.id) || {} })) }));
        renderProducts();
        if (state.orders && !document.querySelector('#orders-list .order-editor:not([hidden]), #orders-list .composer:not([hidden]), #orders-list .shipper-box:not([hidden])')) renderOrders();
    }
    function variantRow(v) {
        return `
        <tr data-vid="${esc(v.id || '')}">
            <td><input data-f="option" value="${esc(v.option)}" required style="min-width:130px"></td>
            <td><input data-f="price" type="number" min="0" step="0.01" value="${esc(v.price)}" style="width:90px"></td>
            <td><input data-f="compare_at_price" type="number" min="0" step="0.01" value="${v.compare_at_price ?? ''}" placeholder="—" title="מחיר לפני מבצע. ריק = אין מבצע" style="width:90px"></td>
            <td><input data-f="sku" value="${esc(v.sku || '')}" style="width:130px"></td>
            <td><input data-f="stock" type="number" step="1" value="${v.stock ?? ''}" placeholder="—" style="width:80px${v.stock !== null && v.stock !== undefined && v.stock <= 0 ? ';border-color:#e53e3e;color:#c53030;font-weight:700' : ''}" title="מוסתר מהלקוחות"></td>
            <td><div class="img-cell">
                <input data-f="incoming" type="number" min="0" step="1" value="${(v._priv || {}).incoming || ''}" placeholder="0" style="width:64px" title="הוזמן מהספק ועוד לא הגיע">
                ${v.id && (v._priv || {}).incoming > 0 ? `<button type="button" class="btn small" data-receive="${esc(v.id)}" title="הסחורה הגיעה: מעביר את הכמות שבדרך למלאי">✓ הגיע</button>` : ''}
            </div></td>
            <td><div class="img-cell">
                <input data-f="supplier_url" value="${esc((v._priv || {}).supplier_url || '')}" placeholder="קישור לאליאקספרס" dir="ltr" style="width:170px">
                ${(v._priv || {}).supplier_url ? `<a class="btn small" href="${esc(v._priv.supplier_url)}" target="_blank" rel="noopener noreferrer" title="פתיחת המוצר אצל הספק">🔗</a>` : ''}
            </div></td>
            <td><input data-f="cost" type="number" min="0" step="0.01" value="${(v._priv || {}).cost ?? ''}" placeholder="—" style="width:80px" title="עלות אצל הספק, לפני הנחה (רק אתה רואה)">${(v._priv || {}).cost != null ? `<div class="muted small" style="white-space:nowrap">טווח <span dir="ltr">₪${Math.max(0, Math.round(v._priv.cost - 5))}–${Math.round(Number(v._priv.cost) + 5)}</span></div>` : ''}</td>
            <td><div class="img-cell">
                <img class="thumb" src="${esc(v.image_url || '')}" alt="" onerror="this.style.visibility='hidden'" onload="this.style.visibility=''">
                <input data-f="image_url" type="hidden" value="${esc(v.image_url || '')}">
                <button type="button" class="btn small" data-upload="variant" title="העלאת תמונה לאפשרות הזו">📷 תמונה</button>
            </div></td>
            <td><input data-f="active" type="checkbox" ${v.active !== false ? 'checked' : ''} style="width:auto"></td>
            <td><button type="button" class="btn small danger" data-del-variant title="מחק">✕</button></td>
        </tr>`;
    }
    function productSummary(p) {
        const vs = p.product_variants || [];
        const prices = vs.map(v => Number(v.price)).filter(n => !isNaN(n));
        const min = prices.length ? Math.min(...prices) : 0, max = prices.length ? Math.max(...prices) : 0;
        const tracked = vs.filter(v => v.stock !== null && v.stock !== undefined);
        const th = Number((state.settings || {}).lowStockThreshold ?? 2);
        const low = tracked.filter(v => v.stock <= th).length;
        return `
            <button type="button" class="prod-sum" data-toggle-product aria-expanded="${p._open ? 'true' : 'false'}">
                <img src="${esc(p.image_url || (vs[0] && vs[0].image_url) || 'images/placeholder.svg')}" alt="" onerror="this.src='images/placeholder.svg'">
                <span class="ps-name"><b>${esc(p.name || 'מוצר חדש')}</b><small>${esc(CATS[p.category] || '')} · ${vs.length} ${vs.length === 1 ? 'דגם' : 'דגמים'}${p.active ? '' : ' · מוסתר'}</small></span>
                <span class="ps-price">${min === max ? money(min) : money(min) + '–' + money(max)}</span>
                <span class="ps-stock">${tracked.length ? (low ? `<span class="pill new">${low} במלאי נמוך</span>` : '<span class="pill paid">מלאי תקין</span>') : '<span class="muted small">בלי מעקב מלאי</span>'}</span>
                <span class="ps-chev" aria-hidden="true">▾</span>
            </button>`;
    }
    function productHtml(p) {
        return `
        <div class="product ${p.active ? '' : 'inactive'}${p._open ? ' open' : ''}" data-pid="${esc(p.id)}">
            ${productSummary(p)}
            <div class="product-body"${p._open ? '' : ' hidden'}>
            <div class="product-top">
                <div class="main-img">
                    <img data-main-preview src="${esc(p.image_url || '')}" alt="" onerror="this.style.visibility='hidden'" onload="this.style.visibility=''">
                    <button type="button" class="btn small" data-upload="main">📷 החלפת תמונה</button>
                </div>
                <div class="grid-form">
                    <label>שם המוצר<input data-p="name" value="${esc(p.name)}" required></label>
                    <label>סדר הופעה<input data-p="sort_order" type="number" value="${esc(p.sort_order)}"></label>
                    <input data-p="image_url" type="hidden" value="${esc(p.image_url || '')}">
                    <label style="flex-direction:row;align-items:center;gap:.5rem"><input data-p="active" type="checkbox" ${p.active ? 'checked' : ''} style="width:auto"> מוצג באתר</label>
                    <label>קטגוריה<select data-p="category">${Object.entries(CATS).map(([k, v]) => `<option value="${k}" ${p.category === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
                    <label>צבע (לבן / שחור)<input data-p="color" value="${esc(p.color || '')}"></label>
                    <input data-p="group_id" type="hidden" value="${esc(p.group_id || p.id)}">
                    <label>תגית על התמונה<input data-p="badge" value="${esc(p.badge || '')}" placeholder="למשל: חדש, מבצע"></label>
                    <label style="flex-direction:row;align-items:center;gap:.5rem"><input data-p="featured" type="checkbox" ${p.featured ? 'checked' : ''} style="width:auto"> בנמכרים ביותר</label>
                    <label class="wide">תיאור<textarea data-p="description" rows="2">${esc(p.description)}</textarea></label>
                    <label class="wide">יתרונות (שורה לכל יתרון)<textarea data-p="features" rows="3">${esc((p.features || []).join('\n'))}</textarea></label>
                    <label class="wide">מפרט (שורה לכל פרט, בצורה: שם: ערך)<textarea data-p="specs" rows="3">${esc((p.specs || []).map(x => x[0] + ': ' + x[1]).join('\n'))}</textarea></label>
                </div>
            </div>
            <div class="gallery-edit">
                <div class="small muted">תמונות נוספות בעמוד המוצר (אפשר לבחור כמה ביחד)</div>
                <input data-p="images" type="hidden" value="${esc(JSON.stringify(p.images || []))}">
                <div class="gal" data-gallery>${galleryThumbs(p.images || [])}</div>
                <button type="button" class="btn small" data-upload="gallery">📷 הוספת תמונות</button>
                <div class="small muted" style="margin-top:10px">סרטון בעמוד המוצר (MP4, עד 50MB)</div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                    <input data-p="video_url" value="${esc(p.video_url || '')}" placeholder="קישור לסרטון" style="flex:1;min-width:220px">
                    <button type="button" class="btn small" data-upload="video">🎬 העלאת סרטון</button>
                </div>
            </div>
            <div class="variants">
                <table>
                    <thead><tr><th>אפשרות</th><th>מחיר ₪</th><th title="ממלאים רק כשיש מבצע. יוצג מחוק ליד המחיר">לפני מבצע ₪</th><th>מק"ט</th><th title="רק אתה רואה. הלקוחות לא יודעים על המלאי">מלאי 🔒</th><th title="הוזמן מהספק ועוד לא הגיע. כשמגיע לוחצים ✓ הגיע">בדרך 🔒</th><th>ספק 🔒</th><th>עלות ₪ 🔒</th><th>תמונה</th><th>פעיל</th><th></th></tr></thead>
                    <tbody>${p.product_variants.map(variantRow).join('')}</tbody>
                </table>
            </div>
            <div class="row-actions">
                <button type="button" class="btn small" data-add-variant>+ אפשרות</button>
                <button type="button" class="btn primary small" data-save-product>💾 שמור מוצר</button>
                <button type="button" class="btn small danger" data-del-product>מחק מוצר</button>
            </div>
            <p class="muted small">🔒 מלאי, ספק ועלות גלויים רק לך. מלאי ריק = לא עוקבים. כשמוזמן מוצר שחסר או כמעט נגמר, יגיע אליך מייל. הלקוח יכול להזמין גם כשהמלאי 0.</p>
            </div>
        </div>`;
    }
    function galleryThumbs(list) {
        return list.map((u, i) => `
            <div class="gal-item" data-i="${i}">
                <img src="${esc(u)}" alt="">
                <button type="button" class="btn small" data-gal-main title="הפוך לתמונה הראשית">★</button>
                <button type="button" class="btn small danger" data-gal-remove title="הסר">✕</button>
            </div>`).join('');
    }
    function renderProducts() {
        const q = ($('#products-search') && $('#products-search').value || '').trim().toLowerCase();
        const cat = $('#products-cat') ? $('#products-cat').value : '';
        const list = state.products.filter(p => (!cat || p.category === cat) &&
            (!q || [p.name, ...(p.product_variants || []).map(v => v.sku || '')].some(x => String(x).toLowerCase().includes(q))));
        $('#products-list').innerHTML = list.map(productHtml).join('') || '<p class="muted">אין מוצרים</p>';
        if (typeof updateBadges === 'function' && state.orders) updateBadges();
    }
    $('#products-search').addEventListener('input', renderProducts);
    $('#products-cat').addEventListener('change', renderProducts);
    $('#products-cat').innerHTML = '<option value="">כל הקטגוריות</option>' + Object.entries(CATS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    $('#add-product').addEventListener('click', () => {
        const pid = 'p-' + Date.now().toString(36);
        const p = { id: pid, name: '', description: '', image_url: '', sort_order: state.products.length, category: 'other', group_id: pid,
                    features: [], specs: [], images: [], featured: false, badge: '', color: '', _open: true,
                    active: true, _new: true, product_variants: [{ option: 'דגם סטנדרטי', price: 0, active: true }] };
        state.products.push(p);
        $('#products-list').insertAdjacentHTML('beforeend', productHtml(p));
        $(`[data-pid="${p.id}"] [data-p="name"]`).focus();
    });
    $('#products-list').addEventListener('click', async e => {
        const card = e.target.closest('.product');
        if (!card) return;
        if (e.target.closest('[data-toggle-product]')) {
            const p = state.products.find(x => x.id === card.dataset.pid);
            const body = $('.product-body', card);
            body.hidden = !body.hidden;
            if (p) p._open = !body.hidden;
            card.classList.toggle('open', !body.hidden);
            e.target.closest('[data-toggle-product]').setAttribute('aria-expanded', String(!body.hidden));
            return;
        }
        if (e.target.closest('[data-add-variant]')) {
            $('tbody', card).insertAdjacentHTML('beforeend', variantRow({ option: '', price: 0, active: true }));
        } else if (e.target.closest('[data-gal-remove]') || e.target.closest('[data-gal-main]')) {
            const inp = $('[data-p="images"]', card);
            const list = JSON.parse(inp.value || '[]');
            const i = Number(e.target.closest('.gal-item').dataset.i);
            if (e.target.closest('[data-gal-main]')) {
                const oldMain = $('[data-p="image_url"]', card).value;
                $('[data-p="image_url"]', card).value = list[i];
                $('[data-main-preview]', card).src = list[i];
                if (oldMain) list[i] = oldMain; else list.splice(i, 1);
            } else list.splice(i, 1);
            inp.value = JSON.stringify(list);
            $('[data-gallery]', card).innerHTML = galleryThumbs(list);
            await busy(null, () => saveProduct(card));
        } else if (e.target.closest('[data-receive]')) {
            const vid = e.target.closest('[data-receive]').dataset.receive;
            let inc = Number($('[data-f="incoming"]', e.target.closest('tr')).value) || 0;
            if (inc > 1) {
                const a = prompt(`בדרך ${inc}. כמה הגיעו עכשיו?`, inc);
                if (a === null) return;
                const n = Number(a.trim());
                if (!Number.isInteger(n) || n < 1 || n > inc) return toast(`צריך מספר בין 1 ל-${inc}`, true);
                inc = n;
            }
            await busy(e.target, async () => {
                const { data, error } = await db.rpc('receive_incoming', { p_variant: vid, p_qty: inc || null });
                if (error) return fail(error, 'עדכון המלאי');
                toast(data === null ? 'אין כמות בדרך (אם שינית את המספר, שמור קודם)' : `הסחורה נקלטה. במלאי עכשיו: ${data}`);
                await loadProducts();
            });
        } else if (e.target.closest('[data-del-variant]')) {
            e.target.closest('tr').remove();
        } else if (e.target.closest('[data-save-product]')) {
            await busy(e.target, () => saveProduct(card));
        } else if (e.target.closest('[data-del-product]')) {
            const p = state.products.find(x => x.id === card.dataset.pid);
            if (!confirm(`למחוק את "${p.name || 'מוצר חדש'}"? (אפשר במקום זה לבטל "מוצג באתר")`)) return;
            if (!p._new) {
                const { error } = await db.from('products').delete().eq('id', p.id);
                if (error) return fail(error, 'מחיקת מוצר');
            }
            state.products = state.products.filter(x => x !== p);
            card.remove();
            toast('המוצר נמחק');
        }
    });
    // ---------- העלאת תמונות ----------
    // מקטין לריבוע 1200×1200 על רקע לבן, כמו שאר תמונות האתר
    async function prepareImage(file) {
        const bmp = await createImageBitmap(file);
        const S = 1200, c = document.createElement('canvas');
        c.width = c.height = S;
        const x = c.getContext('2d');
        x.fillStyle = '#FFFFFF'; x.fillRect(0, 0, S, S);
        const sc = Math.min(S * 0.92 / bmp.width, S * 0.92 / bmp.height);
        const w = bmp.width * sc, h = bmp.height * sc;
        x.imageSmoothingQuality = 'high';
        x.drawImage(bmp, (S - w) / 2, (S - h) / 2, w, h);
        return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.86));
    }
    function pickFiles(multiple) {
        return new Promise(res => {
            const inp = document.createElement('input');
            inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = !!multiple;
            inp.addEventListener('change', () => res(Array.from(inp.files || [])), { once: true });
            inp.click();
        });
    }
    async function uploadOne(file, base) {
        const blob = await prepareImage(file);
        const path = `products/${base.replace(/[^A-Za-z0-9_-]/g, '_')}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.jpg`;
        const { error } = await db.storage.from('product-images').upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000' });
        if (error) throw error;
        return db.storage.from('product-images').getPublicUrl(path).data.publicUrl;
    }
    async function uploadVideo(btn) {
        const card = btn.closest('.product');
        const inp = document.createElement('input');
        inp.type = 'file'; inp.accept = 'video/mp4,video/webm';
        const file = await new Promise(res => { inp.onchange = () => res(inp.files[0]); inp.click(); });
        if (!file) return;
        if (file.size > 50 * 1024 * 1024) { toast('הסרטון גדול מ-50MB', true); return; }
        const old = btn.textContent;
        btn.disabled = true; btn.textContent = 'מעלה סרטון...';
        try {
            const ext = /webm/.test(file.type) ? 'webm' : 'mp4';
            const path = `videos/${card.dataset.pid.replace(/[^A-Za-z0-9_-]/g, '_')}-${Date.now().toString(36)}.${ext}`;
            const { error } = await db.storage.from('product-images').upload(path, file, { contentType: file.type || 'video/mp4', cacheControl: '31536000' });
            if (error) throw error;
            $('[data-p="video_url"]', card).value = db.storage.from('product-images').getPublicUrl(path).data.publicUrl;
            await saveProduct(card);
        } catch (err) {
            fail(err, 'העלאת הסרטון');
        } finally {
            btn.disabled = false; btn.textContent = old;
        }
    }
    async function uploadImage(btn) {
        if (btn.dataset.upload === 'video') return uploadVideo(btn);
        const card = btn.closest('.product');
        const isGallery = btn.dataset.upload === 'gallery';
        const files = (await pickFiles(isGallery)).filter(f => /^image\//.test(f.type));
        if (!files.length) return;
        const old = btn.textContent;
        btn.disabled = true;
        try {
            const row = btn.closest('tr');
            const base = (row ? $('[data-f="sku"]', row).value.trim() : '') || card.dataset.pid;
            if (isGallery) {
                const inp = $('[data-p="images"]', card);
                const list = JSON.parse(inp.value || '[]');
                for (let i = 0; i < files.length; i++) {
                    btn.textContent = `מעלה ${i + 1} מתוך ${files.length}...`;
                    list.push(await uploadOne(files[i], base));
                    inp.value = JSON.stringify(list);
                    $('[data-gallery]', card).innerHTML = galleryThumbs(list);
                }
                await saveProduct(card);
                return;
            }
            btn.textContent = 'מעלה...';
            const url = await uploadOne(files[0], base);
            if (row) {
                $('[data-f="image_url"]', row).value = url;
                $('img.thumb', row).src = url;
            } else {
                $('[data-p="image_url"]', card).value = url;
                $('[data-main-preview]', card).src = url;
            }
            await saveProduct(card);
        } catch (err) {
            fail(err, 'העלאת התמונה' + (/bucket|not found|row-level/i.test(err.message || '') ? ' (צריך להריץ את 05_storage.sql ב-Supabase)' : ''));
        } finally {
            btn.disabled = false; btn.textContent = old;
        }
    }
    $('#products-list').addEventListener('click', e => {
        const b = e.target.closest('[data-upload]');
        if (b) uploadImage(b);
    });

    async function saveProduct(card) {
        const pid = card.dataset.pid;
        const p = state.products.find(x => x.id === pid);
        const val = f => $(`[data-p="${f}"]`, card);
        const prod = {
            id: pid,
            name: val('name').value.trim(),
            description: val('description').value.trim(),
            image_url: val('image_url').value.trim() || null,
            sort_order: parseInt(val('sort_order').value, 10) || 0,
            active: val('active').checked,
            category: val('category').value,
            color: val('color').value.trim() || null,
            group_id: val('group_id').value.trim() || pid,
            badge: val('badge').value.trim() || null,
            featured: val('featured').checked,
            images: JSON.parse(val('images').value || '[]'),
            video_url: val('video_url').value.trim() || null,
            features: val('features').value.split('\n').map(x => x.trim()).filter(Boolean),
            specs: val('specs').value.split('\n').map(x => x.split(/:\s*/)).filter(x => x.length >= 2 && x[0].trim())
                .map(x => [x[0].trim(), x.slice(1).join(': ').trim()]),
            updated_at: new Date().toISOString()
        };
        if (!prod.name) { toast('חסר שם מוצר', true); return; }
        const rows = $$('tbody tr', card).map((tr, i) => {
            const g = f => $(`[data-f="${f}"]`, tr);
            const stock = g('stock').value.trim();
            const v = {
                product_id: pid, option: g('option').value.trim(), price: Number(g('price').value),
                compare_at_price: g('compare_at_price').value.trim() === '' ? null : Number(g('compare_at_price').value),
                sku: g('sku').value.trim() || null, stock: stock === '' ? null : parseInt(stock, 10),
                image_url: g('image_url').value.trim() || null, active: g('active').checked, sort_order: i
            };
            if (tr.dataset.vid) v.id = tr.dataset.vid;
            Object.defineProperty(v, '_priv', { enumerable: false, value: {
                supplier_url: g('supplier_url').value.trim() || null,
                cost: g('cost').value.trim() === '' ? null : Number(g('cost').value),
                incoming: Math.max(0, parseInt(g('incoming').value, 10) || 0),
                ali_id: (g('supplier_url').value.trim() || null) === (((p.product_variants || []).find(x => x.id === v.id) || {})._priv || {}).supplier_url ? ((((p.product_variants || []).find(x => x.id === v.id) || {})._priv || {}).ali_id ?? null) : null } });
            return v;
        });
        if (!rows.length) { toast('מוצר צריך לפחות אפשרות אחת', true); return; }
        if (rows.some(v => !v.option || !(v.price >= 0))) { toast('לכל אפשרות צריך שם ומחיר', true); return; }
        if (rows.some(v => v.compare_at_price !== null && !(v.compare_at_price > v.price))) { toast('המחיר לפני מבצע חייב להיות גבוה מהמחיר הנוכחי', true); return; }

        let { error } = await db.from('products').upsert(prod);
        if (error) return fail(error, 'שמירת מוצר');
        const keep = rows.filter(v => v.id).map(v => v.id);
        const removed = p.product_variants.filter(v => v.id && !keep.includes(v.id)).map(v => v.id);
        if (removed.length) {
            ({ error } = await db.from('product_variants').delete().in('id', removed));
            if (error) return fail(error, 'מחיקת אפשרות');
        }
        const existing = rows.filter(v => v.id), fresh = rows.filter(v => !v.id);
        if (existing.length) { ({ error } = await db.from('product_variants').upsert(existing)); if (error) return fail(error, 'שמירת אפשרויות'); }
        if (fresh.length) { ({ error } = await db.from('product_variants').insert(fresh)); if (error) return fail(error, 'הוספת אפשרויות'); }
        // מידע פרטי (ספק ועלות): לפי מיקום השורה, אחרי שלכל דגם יש מזהה
        if (rows.some(v => v._priv.supplier_url || v._priv.cost !== null || v._priv.incoming || v.id)) {
            const { data: ids } = await db.from('product_variants').select('id,sort_order').eq('product_id', pid);
            const byOrder = new Map((ids || []).map(x => [x.sort_order, x.id]));
            const privRows = rows.map(v => ({ variant_id: v.id || byOrder.get(v.sort_order), ...v._priv, updated_at: new Date().toISOString() }))
                .filter(x => x.variant_id && (x.supplier_url || x.cost !== null || x.incoming || existing.some(e => e.id === x.variant_id)));
            if (privRows.length) { ({ error } = await db.from('variant_private').upsert(privRows)); if (error) return fail(error, 'שמירת פרטי ספק'); }
        }
        toast('המוצר נשמר ומופיע באתר');
        await loadProducts();
    }

    // ---------- קופונים ----------
    async function loadCoupons() {
        const { data, error } = await db.from('coupons').select('*').order('created_at', { ascending: false });
        if (error) return fail(error, 'טעינת קופונים');
        $('#coupons-list').innerHTML = data.length ? `
            <table class="stack-table">
                <thead><tr><th>קוד</th><th>הנחה</th><th>מינימום</th><th>שימושים</th><th>תוקף</th><th>פעיל</th><th></th></tr></thead>
                <tbody>${data.map(c => `
                    <tr data-code="${esc(c.code)}">
                        <td data-label="קוד"><strong>${esc(c.code)}</strong></td>
                        <td data-label="הנחה">${c.kind === 'percent' ? esc(Number(c.amount)) + '%' : esc(money(c.amount))}</td>
                        <td data-label="מינימום">${Number(c.min_order) ? esc(money(c.min_order)) : '—'}</td>
                        <td data-label="שימושים">${c.used_count}${c.max_uses ? ' / ' + c.max_uses : ''}</td>
                        <td data-label="תוקף">${c.expires_at ? esc(new Date(c.expires_at).toLocaleDateString('he-IL')) : '—'}</td>
                        <td data-label="פעיל"><input type="checkbox" data-c-active ${c.active ? 'checked' : ''} style="width:auto" aria-label="קופון פעיל"></td>
                        <td><button class="btn small danger" data-c-del>מחק</button></td>
                    </tr>`).join('')}</tbody>
            </table>` : '<p class="muted">אין קופונים</p>';
    }
    $('#coupon-form').addEventListener('submit', async e => {
        e.preventDefault();
        const exp = $('#c-exp').value;
        const c = {
            code: $('#c-code').value.trim().toUpperCase().replace(/\s+/g, ''),
            kind: $('#c-kind').value,
            amount: Number($('#c-amount').value),
            min_order: Number($('#c-min').value || 0),
            max_uses: $('#c-max').value ? parseInt($('#c-max').value, 10) : null,
            expires_at: exp ? new Date(exp + 'T23:59:59').toISOString() : null
        };
        if (c.kind === 'percent' && c.amount > 100) { toast('אחוז הנחה לא יכול לעלות על 100', true); return; }
        await busy(e.submitter, async () => {
            const { error } = await db.from('coupons').insert(c);
            if (error) return fail(error, error.code === '23505' ? 'יצירת קופון (הקוד כבר קיים)' : 'יצירת קופון');
            e.target.reset();
            toast('הקופון נוצר');
            await loadCoupons();
        });
    });
    $('#coupons-list').addEventListener('change', async e => {
        if (!e.target.matches('[data-c-active]')) return;
        const code = e.target.closest('tr').dataset.code;
        const { error } = await db.from('coupons').update({ active: e.target.checked }).eq('code', code);
        if (error) return fail(error, 'עדכון קופון');
        toast('נשמר');
    });
    $('#coupons-list').addEventListener('click', async e => {
        if (!e.target.matches('[data-c-del]')) return;
        const code = e.target.closest('tr').dataset.code;
        if (!confirm(`למחוק את הקופון ${code}?`)) return;
        const { error } = await db.from('coupons').delete().eq('code', code);
        if (error) return fail(error, 'מחיקת קופון');
        await loadCoupons();
    });

    // ---------- תוכן והגדרות ----------
    async function loadConfig() {
        const { data, error } = await db.from('site_config').select('key,value');
        if (error) return fail(error, 'טעינת תוכן');
        for (const r of data) state[r.key] = r.value;
        renderContent();
        renderSettings();
        renderTemplates();
    }
    function renderContent() {
        $('#content-fields').innerHTML = CONTENT_FIELDS.map(([k, label, wide, type]) => `
            <label class="${wide || ''}">${esc(label)}
                ${type === 'textarea'
                    ? `<textarea data-c="${k}" rows="3">${esc(state.content[k] || '')}</textarea>`
                    : `<input data-c="${k}"${type === 'date' ? ' type="date"' : ''} value="${esc(state.content[k] || '')}">`}
            </label>`).join('');
        $('#faq-editor').innerHTML = (state.faq || []).map(faqRow).join('');
        $('#testimonials-editor').innerHTML = (state.testimonials || []).map(testimonialRow).join('');
        $('#policies-editor').innerHTML = (state.policies || []).map(pol => `
            <label class="wide" data-policy="${esc(pol.slug)}" style="margin-bottom:1rem">${esc(pol.title)}
                <input data-pt value="${esc(pol.title)}" style="margin-bottom:.3rem">
                <textarea data-pb rows="8">${esc(pol.body)}</textarea>
            </label>`).join('');
    }
    const faqRow = f => `
        <div class="list-row" data-faq>
            <input data-q value="${esc(f.q)}" placeholder="שאלה">
            <textarea data-a rows="2" placeholder="תשובה">${esc(f.a)}</textarea>
            <button type="button" class="btn small danger" data-remove-row>✕</button>
        </div>`;
    const testimonialRow = t => `
        <div class="list-row t" data-testimonial>
            <textarea data-text rows="2" placeholder="ההמלצה">${esc(t.text)}</textarea>
            <input data-author value="${esc(t.author)}" placeholder="שם">
            <input data-location value="${esc(t.location)}" placeholder="עיר">
            <button type="button" class="btn small danger" data-remove-row>✕</button>
        </div>`;
    $('#add-faq').addEventListener('click', () => $('#faq-editor').insertAdjacentHTML('beforeend', faqRow({ q: '', a: '' })));
    $('#add-testimonial').addEventListener('click', () => $('#testimonials-editor').insertAdjacentHTML('beforeend', testimonialRow({ text: '', author: '', location: '' })));
    document.addEventListener('click', e => { if (e.target.matches('[data-remove-row]')) e.target.closest('.list-row').remove(); });

    $('#save-content').addEventListener('click', e => busy(e.target, async () => {
        const content = {};
        $$('[data-c]').forEach(el => { content[el.dataset.c] = el.value.trim(); });
        const faq = $$('[data-faq]').map(r => ({ q: $('[data-q]', r).value.trim(), a: $('[data-a]', r).value.trim() })).filter(f => f.q && f.a);
        const testimonials = $$('[data-testimonial]').map(r => ({
            text: $('[data-text]', r).value.trim(), author: $('[data-author]', r).value.trim(), location: $('[data-location]', r).value.trim()
        })).filter(t => t.text);
        const now = new Date().toISOString();
        const policies = $$('[data-policy]').map(l => ({ slug: l.dataset.policy, title: $('[data-pt]', l).value.trim(), body: $('[data-pb]', l).value.trim() }));
        const { error } = await db.from('site_config').upsert([
            { key: 'content', value: { ...state.content, ...content }, updated_at: now },
            { key: 'policies', value: policies, updated_at: now },
            { key: 'faq', value: faq, updated_at: now },
            { key: 'testimonials', value: testimonials, updated_at: now }
        ]);
        if (error) return fail(error, 'שמירת תוכן');
        Object.assign(state, { content: { ...state.content, ...content }, faq, testimonials, policies });
        toast('נשמר! השינויים כבר באתר');
    }));

    // ---------- ביקורות ----------
    async function loadReviews() {
        const { data, error } = await db.from('reviews').select('*').order('created_at', { ascending: false });
        if (error) { $('#reviews-list').innerHTML = '<p class="muted">צריך להריץ את 10_private_stock_reviews.sql</p>'; return; }
        const num = new Map(state.orders.map(o => [o.id, o.order_number]));
        $('#reviews-list').innerHTML = data.length ? data.map(r => `
            <div class="card" data-review="${r.id}" style="${r.approved ? '' : 'border-right:5px solid #ed8936'}">
                <div class="order-head">
                    <div><strong>${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</strong> · ${esc(r.display_name)}${r.city ? ' · ' + esc(r.city) : ''} <span class="muted small">${esc(fmtDate(r.created_at))}${num.get(r.order_id) ? ' · ' + esc(num.get(r.order_id)) : ''}${r.coupon_code ? ' · קופון ' + esc(r.coupon_code) : ''}</span></div>
                    <span class="badge">${r.edit_open ? 'ממתינה לעדכון מהלקוח' : r.approved ? 'מוצגת באתר' : 'ממתינה לאישור'}</span>
                </div>
                <p style="margin:.6rem 0">${esc(r.text)}</p>
                <div class="order-actions">
                    <button type="button" class="btn small ${r.approved ? '' : 'primary'}" data-approve="${r.approved ? 0 : 1}">${r.approved ? 'הסתרה מהאתר' : '✓ אישור והצגה באתר'}</button>
                    ${(r.order_id || r.contact_phone) && r.coupon_code ? `<button type="button" class="btn small" data-reopen-review>${r.edit_open ? 'העתקת ההודעה שוב' : 'בקשת עדכון מהלקוח'}</button>` : ''}
                    <button type="button" class="btn small danger" data-del-review>מחיקה</button>
                </div>
            </div>`).join('') : '<p class="muted">עדיין אין ביקורות. הן יגיעו מהקוד שבתעודת המשלוח.</p>';
        const pending = data.filter(r => !r.approved).length;
        state.pendingReviews = pending;
        state.reviews = data;
        updateBadges();
    }
    $('#manual-review').addEventListener('submit', e => {
        e.preventDefault();
        busy(e.submitter, async () => {
            const row = {
                display_name: $('#mr-name').value.trim(), city: $('#mr-city').value.trim() || null,
                rating: Number($('#mr-rating').value), text: $('#mr-text').value.trim(), approved: $('#mr-approved').checked
            };
            if (!row.display_name || row.text.length < 2) return toast('צריך שם וטקסט', true);
            const { error } = await db.from('reviews').insert(row);
            if (error) return fail(error, 'שמירת הביקורת');
            e.target.reset(); $('#mr-approved').checked = true;
            toast(row.approved ? 'הביקורת נשמרה ומוצגת באתר' : 'הביקורת נשמרה, עדיין מוסתרת');
            loadReviews();
        });
    });

    $('#reviews-list').addEventListener('click', async e => {
        const card = e.target.closest('[data-review]'); if (!card) return;
        const id = Number(card.dataset.review);
        if (e.target.closest('[data-approve]')) {
            const { error } = await db.from('reviews').update({ approved: e.target.closest('[data-approve]').dataset.approve === '1' }).eq('id', id);
            if (error) return fail(error, 'עדכון ביקורת');
            await loadReviews(); toast('נשמר');
        } else if (e.target.closest('[data-reopen-review]')) {
            // פותח מחדש את קישור הביקורת: הלקוח מעדכן את אותה ביקורת, בלי קופון חדש
            const r = (state.reviews || []).find(x => x.id === id);
            let num = '', token = '', fullName = '';
            const o = r && r.order_id && state.orders.find(x => x.id === r.order_id);
            if (o) { num = o.order_number; token = o.review_token; fullName = o.customer_name; }
            else if (r && r.contact_phone) {
                const { data: c } = await db.from('contacts').select('name,review_token').eq('phone', r.contact_phone).maybeSingle();
                if (c) { num = 'C'; token = c.review_token; fullName = c.name; }
            }
            if (!token) return toast('לא מצאתי את הלקוח של הביקורת', true);
            if (!r.edit_open) {
                const { error } = await db.from('reviews').update({ edit_open: true, approved: false }).eq('id', id);
                if (error) return fail(error, 'פתיחת הביקורת לעדכון');
            }
            const site = String((state.settings || {}).siteUrl || 'https://www.elyashop.net').replace(/\/$/, '');
            const link = `${site}/review?o=${encodeURIComponent(num)}&k=${encodeURIComponent(token)}`;
            const name = String(fullName || r.display_name || '').split(' ')[0];
            const msg = `היי${name ? ' ' + name : ''}, תודה רבה על הביקורת 🙏\n` +
                `נשמח מאוד אם תוסיף משפט או שניים על המוצר ועל החוויה שלך, זה ממש עוזר ללקוחות אחרים להחליט.\n` +
                `אפשר לעדכן כאן (הקופון שקיבלת נשאר בתוקף):\n${link}\n\nתודה, ${(state.settings || {}).storeName || 'Elyashop'}`;
            try { await navigator.clipboard.writeText(msg); toast('הביקורת נפתחה לעדכון, וההודעה הועתקה'); }
            catch (_) { prompt('העתיקו את ההודעה:', msg); }
            await loadReviews();
        } else if (e.target.closest('[data-del-review]') && confirm('למחוק את הביקורת? הקופון של הלקוח יישאר בתוקף.')) {
            const { error } = await db.from('reviews').delete().eq('id', id);
            if (error) return fail(error, 'מחיקת ביקורת');
            await loadReviews();
        }
    });

    // ---------- עורך תבניות ----------
    function templateRow(t) {
        return `
        <div class="card" data-template="${esc(t.id)}">
            <div class="grid-form">
                <label>שם התבנית<input data-t="title" value="${esc(t.title)}"></label>
                <label>שליחה אוטומטית במייל כשהסטטוס משתנה ל-
                    <select data-t="autoStatus"><option value="">— לא אוטומטי —</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${t.autoStatus === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
                </label>
                <label class="wide">נושא המייל<input data-t="subject" value="${esc(t.subject)}"></label>
                <label class="wide">תוכן<textarea data-t="body" rows="6">${esc(t.body)}</textarea></label>
            </div>
            <button type="button" class="btn small danger" data-remove-template style="margin-top:.5rem">מחיקת התבנית</button>
        </div>`;
    }
    function renderTemplates() {
        $('#templates-editor').innerHTML = (state.templates || []).map(templateRow).join('');
    }
    $('#add-template').addEventListener('click', () => {
        $('#templates-editor').insertAdjacentHTML('beforeend', templateRow({ id: 't' + Date.now().toString(36), title: 'תבנית חדשה', autoStatus: '', subject: '', body: 'היי {name}, ' }));
    });
    $('#templates-editor').addEventListener('click', e => {
        if (e.target.closest('[data-remove-template]') && confirm('למחוק את התבנית?')) e.target.closest('[data-template]').remove();
    });
    $('#save-templates').addEventListener('click', e => busy(e.target, async () => {
        const list = $$('[data-template]').map(c => {
            const g = k => $(`[data-t="${k}"]`, c).value.trim();
            return { id: c.dataset.template, title: g('title') || 'ללא שם', autoStatus: g('autoStatus'), subject: g('subject'), body: g('body') };
        });
        const used = list.filter(t => t.autoStatus).map(t => t.autoStatus);
        if (new Set(used).size !== used.length) { toast('אפשר רק תבנית אוטומטית אחת לכל סטטוס', true); return; }
        const { error } = await db.from('site_config').upsert({ key: 'templates', value: list, updated_at: new Date().toISOString() });
        if (error) return fail(error, 'שמירת התבניות');
        state.templates = list;
        toast('התבניות נשמרו');
    }));

    const SETTING_KEYS = ['storeName', 'siteUrl', 'whatsapp', 'whatsappDisplay', 'email', 'notifyEmail', 'mailFrom', 'hours', 'shippingCost', 'freeShippingFrom',
        'deliveryTime', 'pickupAddress', 'warranty', 'returnDays', 'lowStockThreshold', 'reviewCouponPercent', 'reviewCouponDays', 'businessName', 'businessId', 'businessAddress', 'businessType', 'accessibilityCoordinator', 'policiesUpdated'];
    function renderSettings() {
        SETTING_KEYS.forEach(k => { $('#s-' + k).value = state.settings[k] ?? ''; });
        $('#s-pickupAddressPrivate').value = (state.pickup_private || {}).address || state.settings.pickupAddressPrivate || '';
        $('#s-pickupEnabled').checked = !!state.settings.pickupEnabled;
        $('#s-customerEmails').checked = !!state.settings.customerEmails;
        $('#s-cardPayments').checked = !!state.settings.cardPayments;
        $('#s-showReviews').checked = !!state.settings.showReviews;
        $('#s-allowLeadNotice').checked = !!state.settings.allowLeadNotice;
        $('#s-maxPayments').value = state.settings.maxPayments || 1;
    }
    $('#settings-form').addEventListener('submit', async e => {
        e.preventDefault();
        const s = { ...state.settings };
        SETTING_KEYS.forEach(k => { s[k] = $('#s-' + k).value.trim(); });
        s.whatsapp = s.whatsapp.replace(/\D/g, '');
        s.shippingCost = Number(s.shippingCost);
        s.freeShippingFrom = Number(s.freeShippingFrom);
        s.returnDays = Number(s.returnDays) || 14;
        s.lowStockThreshold = Math.max(0, parseInt(s.lowStockThreshold, 10) || 0);
        s.reviewCouponPercent = Math.min(100, Math.max(1, Number(s.reviewCouponPercent) || 10));
        s.reviewCouponDays = Math.max(1, parseInt(s.reviewCouponDays, 10) || 90);
        s.pickupEnabled = $('#s-pickupEnabled').checked;
        s.customerEmails = $('#s-customerEmails').checked;
        s.cardPayments = $('#s-cardPayments').checked;
        s.showReviews = $('#s-showReviews').checked;
        s.allowLeadNotice = $('#s-allowLeadNotice').checked;
        s.maxPayments = Math.min(12, Math.max(1, parseInt($('#s-maxPayments').value, 10) || 1));
        if (!/^972\d{8,9}$/.test(s.whatsapp)) { toast('מספר וואטסאפ צריך להתחיל ב-972, בלי 0 בהתחלה', true); return; }
        await busy(e.submitter, async () => {
            const pp = { address: $('#s-pickupAddressPrivate').value.trim() };
            const { error: e1 } = await db.from('site_config').upsert({ key: 'pickup_private', value: pp, updated_at: new Date().toISOString() });
            if (e1) return fail(e1, 'שמירת כתובת האיסוף');
            delete s.pickupAddressPrivate;
            const { error } = await db.from('site_config').upsert({ key: 'settings', value: s, updated_at: new Date().toISOString() });
            if (error) return fail(error, 'שמירת הגדרות');
            state.settings = s; state.pickup_private = pp;
            toast('ההגדרות נשמרו');
        });
    });

    // פתיחה בלשונית מהכתובת (#orders וכו')
    window.addEventListener('load', () => {
        const tab = decodeURIComponent(location.hash.slice(1));
        if (tab && ($(`#tabs button[data-tab="${tab.split(':')[0]}"]`) || MOVED[tab])) goTab(tab);
    });

    boot().catch(err => { console.error(err); showLogin('לא הצלחנו להתחבר לשרת. בדקו את הגדרות החיבור.'); });
})();
