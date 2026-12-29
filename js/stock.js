/* Elyashop — אפליקציית המלאי: מה להחזיק, מה בהזמנה מראש, ומה להזמין בהזמנה המרוכזת לספק.
   המכירות נספרות מכל ההזמנות במערכת: אתר, וואטסאפ והזמנות ידניות מהפאנל. */
(function () {
    'use strict';

    // חזרה ממסך האישור של אליאקספרס: /stock?code=...&state=... (נקרא ונמחק מהכתובת לפני הכל)
    const BACK = (() => {
        const sp = new URLSearchParams(location.search), code = sp.get('code');
        if (!code) return null;
        history.replaceState(null, '', location.pathname + '#coming');
        return { code, state: sp.get('state') || '' };
    })();
    const cfg = window.ELYA_CONFIG || {};
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = n => '₪' + (Math.round(Number(n || 0) * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 });
    const DAY = 864e5;
    const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
    const DEF = { leadDays: 14, orderDay: 0, usdRate: 3.6, autoKeepMin: 3 };
    const PACE_LONG = 730;   // שנתיים: קצב בסיסי
    const PACE_SHORT = 90;   // שלושה חודשים: תופס עלייה במכירות מהר
    const CYCLE = 7;         // הזמנה מרוכזת פעם בשבוע
    const BUY_KEY = 'elya-buy';
    const MODES = { keep: 'מחזיקים במלאי', order: 'הזמנה מראש', off: 'לא מזמינים יותר' };

    const S = {
        tab: 'order', filter: 'all', q: '',
        set: { ...DEF }, rows: [], pos: [], measuredLead: null,
        qty: new Map(),       // שינויים ידניים בכמות להזמנה
        skip: new Set(),      // שורות שהורדת מההזמנה
        extra: new Set(),     // מוצרים שהוספת ידנית
        openId: null,         // המוצר שפתוח בדף המוצר
        editLink: false,      // מצב שינוי קישור בדף המוצר
        buy: null,            // קנייה מודרכת באליאקספרס: { list:[{id,qty,st}], i, no }
        recv: null,           // הזמנה שמסמנים בה מה הגיע
        edit: null,           // הזמנה שעורכים בה מספר הזמנה ומעקב
        ali: null,            // מצב החיבור לאליאקספרס (ali-api)
        ao: null,             // הזמנה אוטומטית שמכינים: { key, lines, off }
        parcels: [], orderNo: new Map(),
        share: null,          // קישור ששותף מאפליקציה אחרת (אליאקספרס)
    };

    // שיתוף מאליאקספרס: האפליקציה נפתחת עם ?title=&text=&url=
    function readShare() {
        const sp = new URLSearchParams(location.search);
        if (!['title', 'text', 'url'].some(k => sp.get(k))) return;
        const title = sp.get('title') || '', text = sp.get('text') || '', url = sp.get('url') || '';
        const raw = firstUrl(url) || firstUrl(text) || firstUrl(title);
        const name = (text || title).replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim().slice(0, 140);
        S.share = { raw, name, q: '', all: true, state: raw ? 'loading' : 'none', res: null, shown: false };
        history.replaceState(null, '', location.pathname + location.hash);
    }

    function toast(msg, isErr) {
        const t = $('#toast');
        t.textContent = msg;
        t.className = 'toast show' + (isErr ? ' err' : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { t.className = 'toast'; }, isErr ? 4500 : 2400);
    }
    const fail = (e, what) => { console.error(e); toast(`שגיאה ב${what}: ${e.message || e}`, true); };
    async function busy(btn, fn) { if (btn) btn.disabled = true; try { await fn(); } finally { if (btn) btn.disabled = false; } }

    // ---------- קישורים לספק ----------
    // כל קישור של אליאקספרס נשמר כקישור ישיר למוצר: https://www.aliexpress.com/item/<מספר>.html
    // קישור כזה נפתח באפליקציה של אליאקספרס ישר על המוצר, ולא על דף הבית.
    const ALI_HOST = /(^|\.)aliexpress\.[a-z.]{2,8}$/i;
    function aliId(s) {
        let t = String(s || '');
        for (let i = 0; i < 4; i++) {
            const m = t.match(/\/item\/(?:[^/?#"']*\/)?(\d{8,20})\.html/i) || t.match(/\/i\/(\d{8,20})\.html/i)
                || t.match(/[?&;](?:productIds?|itemId|item_id|objectId)=(\d{8,20})/i);
            if (m) return m[1];
            let d = t; try { d = decodeURIComponent(t); } catch (_) { /* keep */ }
            if (d === t) break;
            t = d;
        }
        return null;
    }
    const firstUrl = s => (String(s || '').match(/https?:\/\/[^\s<>"']+/i) || [])[0] || '';
    const aliUrl = id => `https://www.aliexpress.com/item/${id}.html`;
    function directLink(saved) {
        const id = aliId(saved);
        if (id) return aliUrl(id);
        return /^https?:\/\//i.test(saved || '') ? saved : '';
    }
    const isAli = u => { try { return ALI_HOST.test(new URL(u).hostname); } catch (_) { return false; } };
    // מנקה קישור שהודבק או שותף: מחזיר { url, id, warn }
    async function cleanLink(raw) {
        const u = firstUrl(raw);
        if (!u) return { url: '', id: null, warn: 'לא מצאתי קישור. צריך להדביק קישור שמתחיל ב-https://' };
        const id = aliId(u);
        if (id) return { url: aliUrl(id), id };
        if (!isAli(u)) return { url: u, id: null };          // ספק אחר: נשמר כמו שהוא
        try {
            const { data, error } = await db.functions.invoke('ali-link', { body: { url: u } });
            if (!error && data && data.ok && data.id) return { url: aliUrl(data.id), id: data.id };
            return { url: u, id: null, warn: (data && data.error) || 'לא הצלחתי לפתוח את הקישור הקצר, אז הוא נשמר כמו שהוא' };
        } catch (_) {
            return { url: u, id: null, warn: 'לא הצלחתי לפתוח את הקישור הקצר, אז הוא נשמר כמו שהוא' };
        }
    }
    async function saveLink(ids, url) {
        const now = new Date().toISOString();
        const { error } = await db.from('variant_private').upsert(ids.map(id => ({ variant_id: id, supplier_url: url || null, ali_id: null, updated_at: now })));
        if (error) { fail(error, 'שמירת הקישור'); return false; }
        return true;
    }

    // קישורים קצרים (a.aliexpress.com) הופכים ברקע לקישור ישיר, שנפתח באפליקציה על המוצר עצמו.
    // הקישור המקורי נשאר שמור. נשמר רק מספר מוצר שהגיע מההפניה של אליאקספרס, לא ניחוש מתוך הדף.
    const TRY_KEY = 'elya-ali-tried';
    let resolving = false;
    async function directAll() {
        if (resolving) return;
        resolving = true;
        try {
            let tried = {}; try { tried = JSON.parse(localStorage.getItem(TRY_KEY) || '{}') || {}; } catch (_) { /* ignore */ }
            const by = new Map();
            for (const r of S.rows) { const u = r.pr.supplier_url; if (u && !r.aliId && isAli(u) && !(Date.now() - (tried[u] || 0) < 3 * DAY)) by.set(u, [...(by.get(u) || []), r.id]); }
            let n = 0;
            for (const [u, ids] of by) {
                let ok = false;
                try {
                    const { data, error } = await db.functions.invoke('ali-link', { body: { url: u } });
                    if (!error && data && data.ok && data.via === 'redirect') {
                        // רק אם הקישור לא השתנה בינתיים
                        const w = await db.from('variant_private').update({ ali_id: data.id }).in('variant_id', ids).eq('supplier_url', u);
                        ok = !w.error;
                    }
                } catch (_) { /* נשאר הקישור הקצר */ }
                if (ok) n++; else tried[u] = Date.now();
            }
            try { localStorage.setItem(TRY_KEY, JSON.stringify(tried)); } catch (_) { /* ignore */ }
            if (n) await load();
        } finally { resolving = false; }
    }

    // ---------- כניסה ----------
    async function boot() {
        const { data: { session } } = await db.auth.getSession();
        if (!session) return showLogin();
        if (await ElyaMFA.needed(db)) { if (!(await ElyaMFA.ask(db))) return showLogin(); }
        const { data: isAdmin } = await db.rpc('is_admin');
        if (!isAdmin) { await db.auth.signOut(); return showLogin('המשתמש הזה אינו מנהל בחנות.'); }
        $('#login').hidden = true;
        $('#app').hidden = false;
        const t = location.hash.slice(1);
        if (['order', 'coming', 'items'].includes(t)) S.tab = t;
        try { S.buy = JSON.parse(localStorage.getItem(BUY_KEY) || 'null'); } catch (_) { S.buy = null; }
        await load();
        directAll();
        aliBoot();
        if (S.share && !S.share.shown) openShare();
    }
    function showLogin(msg) {
        $('#app').hidden = true;
        $('#login').hidden = false;
        $('#login-error').textContent = msg || '';
    }
    $('#login-form').addEventListener('submit', async e => {
        e.preventDefault();
        const { error } = await db.auth.signInWithPassword({ email: $('#login-email').value.trim(), password: $('#login-password').value });
        if (error) { $('#login-error').textContent = 'אימייל או סיסמה שגויים'; return; }
        $('#login-password').value = '';
        boot();
    });

    // ---------- נתונים ----------
    async function load() {
        const [prods, priv, ords, pos, set, exp, prc] = await Promise.all([
            db.from('products').select('id,name,image_url,active,sort_order,product_variants(id,option,image_url,stock,active,sort_order,sku)').order('sort_order'),
            db.from('variant_private').select('*'),
            db.from('orders').select('id,order_number,created_at,status,items').neq('status', 'cancelled').order('created_at', { ascending: false }).limit(5000),
            db.from('purchase_orders').select('*').order('ordered_at', { ascending: false }).limit(200),
            db.from('inventory_settings').select('value').eq('id', 1).maybeSingle(),
            db.from('expenses').select('spent_on,items').eq('category', 'supplier').order('spent_on', { ascending: false }).limit(500),
            db.from('parcels').select('*').order('changed_at', { ascending: false }).limit(200),
        ]);
        for (const [r, w] of [[prods, 'טעינת המוצרים'], [priv, 'טעינת המלאי'], [ords, 'טעינת ההזמנות'], [pos, 'טעינת ההזמנות מהספק']]) {
            if (r.error) return fail(r.error, w);
        }
        S.set = { ...DEF, ...((set.data || {}).value || {}) };
        S.pos = pos.data || [];
        S.parcels = prc.data || [];
        S.orderNo = new Map((ords.data || []).map(o => [o.id, o]));

        // זמן הגעה אמיתי מההזמנות שהגיעו
        const got = S.pos.filter(p => p.status === 'received' && p.received_at);
        S.measuredLead = got.length ? Math.max(1, Math.round(got.reduce((a, p) => a + (new Date(p.received_at) - new Date(p.ordered_at)) / DAY, 0) / got.length)) : null;
        const lead = S.measuredLead || Number(S.set.leadDays) || 14;

        // מכירות לכל דגם מכל ההזמנות (אתר, וואטסאפ, ידני)
        const now = Date.now(), sold = new Map(), openOrders = new Map(); // דגם → מספרי הזמנות פתוחות של לקוחות
        for (const o of ords.data || []) {
            const age = (now - new Date(o.created_at)) / DAY;
            for (const l of Array.isArray(o.items) ? o.items : []) {
                if (!l || !l.variant_id) continue;
                const q = Number(l.qty) || 0;
                if (['new', 'confirmed', 'paid'].includes(o.status) && q > 0) openOrders.set(l.variant_id, [...(openOrders.get(l.variant_id) || []), o.order_number]);
                const s = sold.get(l.variant_id) || { all: 0, long: 0, short: 0, last: null, orders: 0 };
                s.all += q; s.orders += 1;
                if (age <= PACE_LONG) s.long += q;
                if (age <= PACE_SHORT) s.short += q;
                if (!s.last || new Date(o.created_at) > s.last) s.last = new Date(o.created_at);
                sold.set(l.variant_id, s);
            }
        }
        // עלות: מהמוצר, ואם אין אז מהקבלה האחרונה מהספק
        const lastCost = new Map();
        for (const e of exp.data || []) for (const it of Array.isArray(e.items) ? e.items : []) {
            if (it && it.variant_id && !lastCost.has(it.variant_id) && Number(it.price) > 0) lastCost.set(it.variant_id, Number(it.price));
        }
        // כמה מכל דגם יושב בהזמנות פתוחות לספק
        const inPo = new Map();
        for (const p of S.pos.filter(p => p.status === 'ordered')) for (const it of p.items || []) {
            inPo.set(it.variant_id, (inPo.get(it.variant_id) || 0) + (Number(it.qty) - Number(it.received || 0)));
        }

        const pmap = new Map((priv.data || []).map(x => [x.variant_id, x]));
        const keepMin = Number(S.set.autoKeepMin) || 3;
        S.rows = [];
        for (const p of prods.data || []) {
            if (!p.active) continue;
            const vs = (p.product_variants || []).filter(v => v.active !== false).sort((a, b) => a.sort_order - b.sort_order);
            for (const v of vs) {
                const pr = pmap.get(v.id) || {};
                const s = sold.get(v.id) || { all: 0, long: 0, short: 0, last: null, orders: 0 };
                const rate = Math.max(s.long / PACE_LONG, s.short / PACE_SHORT);      // יחידות ליום
                const auto = s.long >= keepMin ? 'keep' : 'order';
                const mode = pr.stock_mode || auto;
                const cover = rate * (lead + CYCLE);
                const defMin = Math.max(1, Math.ceil(cover));
                const defTarget = defMin + Math.max(2, Math.ceil(rate * 30));
                const min = pr.min_qty ?? defMin;
                const target = Math.max(pr.target_qty ?? defTarget, min + 1);
                const counted = v.stock !== null && v.stock !== undefined;
                const stock = counted ? v.stock : 0;
                const incoming = Number(pr.incoming) || 0;
                const net = stock + incoming;
                const waiting = Math.max(0, -stock);
                let need = 0;
                if (mode === 'keep') need = net <= min ? target - net : 0;
                else need = Math.max(0, -net);
                const uncovered = Math.max(0, waiting - incoming);
                const status = uncovered > 0 ? 'wait' : need > 0 ? 'buy' : incoming > 0 ? 'coming' : mode === 'keep' ? 'ok' : mode;
                S.rows.push({
                    id: v.id, p, v, name: p.name, option: v.option === 'דגם סטנדרטי' ? '' : v.option,
                    img: v.image_url || p.image_url || 'images/placeholder.svg',
                    pr, s, rate, auto, mode, min, target, defMin, defTarget, counted, stock, incoming, net, waiting, uncovered, need, status,
                    loose: Math.max(0, incoming - (inPo.get(v.id) || 0)),
                    cost: pr.cost != null ? Number(pr.cost) : (lastCost.get(v.id) ?? null),
                    supplier: pr.supplier_url && pr.ali_id ? aliUrl(pr.ali_id) : directLink(pr.supplier_url),
                    aliId: aliId(pr.supplier_url) || (pr.supplier_url && pr.ali_id) || null,
                    pick: pr.ali_option || '',
                    who: [...new Set(openOrders.get(v.id) || [])],
                    daysLeft: rate > 0 && stock > 0 ? stock / rate : null,
                });
            }
        }
        render();
        if (S.openId && !$('#item').hidden) renderItemSheet();
        if (S.share && !$('#share').hidden) renderShare();
        if (!$('#buy').hidden && S.buy && !$('#buy-box').contains(document.activeElement)) renderBuy();
    }

    // ---------- תאריכים ----------
    const fmtD = d => new Date(d).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
    function nextOrderDay() {
        const d = new Date(), want = Number(S.set.orderDay) || 0;
        const add = (want - d.getDay() + 7) % 7;
        d.setDate(d.getDate() + add);
        return { date: d, today: add === 0 };
    }
    function left(days) {
        if (days == null) return '';
        if (days < 14) return `ייגמר בעוד כ-${Math.max(1, Math.round(days))} ימים`;
        if (days < 60) return `ייגמר בעוד כ-${Math.round(days / 7)} שבועות`;
        if (days < 365) return `ייגמר בעוד כ-${Math.round(days / 30)} חודשים`;
        return 'מספיק ליותר משנה';
    }
    const title = r => esc(r.name) + (r.option ? ` · ${esc(r.option)}` : '');

    // ---------- תצוגה ----------
    function render() {
        $$('#tabs [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
        $$('[data-panel]').forEach(p => { p.hidden = p.dataset.panel !== S.tab; });
        const list = basket();
        const setBadge = (k, n) => $$(`[data-badge="${k}"]`).forEach(el => { el.textContent = n; el.hidden = !n; });
        setBadge('order', list.length);
        setBadge('coming', S.pos.filter(p => p.status === 'ordered').length + S.rows.filter(r => r.loose > 0).length);
        if (S.tab === 'order') renderOrder(list);
        if (S.tab === 'coming') renderComing();
        if (S.tab === 'items') renderItems();
    }

    // מה נכנס להזמנה הבאה
    function basket() {
        const out = [];
        for (const r of S.rows) {
            const auto = r.need > 0;
            if (!auto && !S.extra.has(r.id)) continue;
            const qty = S.qty.has(r.id) ? S.qty.get(r.id) : Math.max(1, r.need);
            out.push({ r, qty, on: !S.skip.has(r.id) && qty > 0 });
        }
        const rank = { wait: 0, buy: 1 };
        return out.sort((a, b) => (rank[a.r.status] ?? 2) - (rank[b.r.status] ?? 2) || b.r.rate - a.r.rate);
    }
    const whoOf = r => r.waiting > 0 && r.who.length ? ` · ${r.who.map(esc).join(', ')}` : '';
    // כפתור שפותח את המוצר אצל הספק
    const openBtn = (r, cls = 'btn sm ali') => r.supplier ? `<a class="${cls}" href="${esc(r.supplier)}" target="_blank" rel="noopener noreferrer">${isAli(r.supplier) ? 'לאליאקספרס' : 'לספק'} ↗</a>` : `<button type="button" class="btn sm" data-link-for="${esc(r.id)}">+ קישור לספק</button>`;
    function reason(r) {
        if (r.uncovered > 0) return `<div class="why red">לקוח מחכה ל-${r.uncovered}${r.incoming ? ` (עוד ${r.incoming} כבר בדרך)` : ''}${whoOf(r)}</div>`;
        if (r.mode === 'keep' && r.need > 0) return `<div class="why amber">${r.counted ? `במלאי ${r.stock}` : 'לא נספר'}${r.incoming ? ` + ${r.incoming} בדרך` : ''}. מחזיקים לפחות ${r.min}, ממלאים עד ${r.target}</div>`;
        if (r.need > 0) return `<div class="why amber">הוזמן ע"י לקוחות: ${r.need}</div>`;
        return '<div class="why">הוספת ידנית</div>';
    }

    function renderOrder(list) {
        const box = $('[data-panel="order"]');
        const waitN = S.rows.filter(r => r.uncovered > 0).length;
        const keepN = S.rows.filter(r => r.mode === 'keep').length;
        const comingUnits = S.rows.reduce((a, r) => a + r.incoming, 0);
        const nd = nextOrderDay();
        let html = `<div class="stats">
            <div class="stat ${waitN ? 'red' : ''}"><b>${waitN}</b><span>לקוחות מחכים לסחורה</span></div>
            <div class="stat ${list.length ? 'amber' : ''}"><b>${list.length}</b><span>להזמין עכשיו</span></div>
            <div class="stat ${comingUnits ? 'blue' : ''}"><b>${comingUnits}</b><span>יחידות בדרך</span></div>
        </div>`;
        if (waitN) html += `<div class="banner red">⚠️ <span>לקוחות מחכים ל-${waitN} ${waitN === 1 ? 'מוצר' : 'מוצרים'} שאין במלאי. כדאי להזמין כבר היום ולא לחכות ליום ההזמנה.</span></div>`;

        html += `<div class="card"><h2>ההזמנה הבאה לספק</h2>
            <p class="lead">${nd.today ? 'היום יום ההזמנה המרוכזת.' : `ההזמנה המרוכזת הבאה: יום ${DAYS[nd.date.getDay()]}, ${fmtD(nd.date)}.`} מחזיקים במלאי ${keepN} מוצרים שנמכרים הרבה. כל השאר בהזמנה מראש.</p>`;
        if (!list.length) {
            html += `<div class="empty"><b>👍</b>אין מה להזמין עכשיו. כל מה שמחזיקים במלאי מעל המינימום, ואין לקוחות שמחכים.</div>`;
        } else {
            html += list.map(({ r, qty, on }) => `
                <div class="row${on ? '' : ' off'}" data-id="${esc(r.id)}">
                    <img src="${esc(r.img)}" alt="" loading="lazy" onerror="this.src='images/placeholder.svg'" data-open="${esc(r.id)}">
                    <div><div class="name" data-open="${esc(r.id)}">${title(r)}</div>${reason(r)}
                        <div class="sub">${r.cost != null ? `${money(r.cost)} ליחידה` : 'אין עלות שמורה'}${r.pick ? ` · לבחור שם: <b dir="auto">${esc(r.pick)}</b>` : ''}</div></div>
                    <input type="checkbox" class="chk" data-on ${on ? 'checked' : ''} aria-label="להזמין">
                    <div class="extra"><span class="step"><button type="button" data-dec aria-label="פחות">−</button><input type="number" min="0" max="999" value="${qty}" data-qty aria-label="כמות"><button type="button" data-inc aria-label="יותר">+</button></span>
                    ${openBtn(r)}
                    ${r.cost != null ? `<span class="muted small">${money(r.cost * qty)}</span>` : ''}</div>
                </div>`).join('');
        }
        const others = S.rows.filter(r => !list.some(x => x.r.id === r.id) && r.mode !== 'off');
        html += `<div class="add"><select id="add-sel" aria-label="להוסיף מוצר להזמנה"><option value="">+ להוסיף מוצר להזמנה</option>${others.map(r => `<option value="${esc(r.id)}">${title(r)}</option>`).join('')}</select></div></div>`;

        const on = list.filter(x => x.on);
        if (on.length) {
            const units = on.reduce((a, x) => a + x.qty, 0);
            const known = on.filter(x => x.r.cost != null);
            const total = known.reduce((a, x) => a + x.r.cost * x.qty, 0);
            const usd = total / (Number(S.set.usdRate) || 3.6);
            const missing = on.length - known.length;
            const vat = usd > 75 ? `מעל 75$: צפוי מע"מ יבוא של 18%, בערך ${money(total * 0.18)}. כעוסק פטור אי אפשר לקזז אותו.` : 'עד 75$. שים לב: הזמנות מאותו ספק בתוך 72 שעות נספרות יחד במכס.';
            html += `<div class="sum">
                <div class="tot"><span>${on.length} מוצרים · ${units} יחידות</span><b>${money(total)} <span class="muted small">(≈$${Math.round(usd)})</span></b></div>
                <p class="note">${missing ? `ל-${missing} מוצרים אין עלות שמורה, אז הסכום חלקי. ` : ''}${vat} אומדן בלבד, בלי משלוח.</p>
                <div class="acts">${S.ali && S.ali.connected ? '<button class="primary" data-ali="open">⚡ ליצור הזמנה באליאקספרס</button>' : ''}<button class="${S.ali && S.ali.connected ? 'btn sm' : 'primary'}" id="buy-start">🛒 ${S.buy ? 'להמשיך בקנייה' : S.ali && S.ali.connected ? 'קנייה ידנית' : 'להתחיל קנייה באליאקספרס'}</button><button class="btn sm" id="copy-list">📋 העתקת הרשימה</button><button class="btn sm" id="mark-ordered">כבר הזמנתי ✓</button></div>
            </div>`;
        }
        box.innerHTML = html;
    }

    const itName = it => esc(it.name) + (it.option && it.option !== 'דגם סטנדרטי' ? ` · ${esc(it.option)}` : '');
    const codes = s => String(s || '').split(/[\s,;]+/).filter(x => /^[\w-]{5,40}$/.test(x)).slice(0, 10);
    function openQty(p) {
        const m = new Map();
        for (const it of p.items || []) { const q = Number(it.qty) - Number(it.received || 0); if (q > 0) m.set(it.variant_id, { it, q: q + (m.get(it.variant_id)?.q || 0) }); }
        return m;
    }
    function renderComing() {
        const box = $('[data-panel="coming"]');
        const open = S.pos.filter(p => p.status === 'ordered');
        const lead = S.measuredLead || Number(S.set.leadDays) || 14;
        const loose = S.rows.filter(r => r.loose > 0), rowOf = new Map(S.rows.map(r => [r.id, r]));
        let html = '';
        html += `<p class="muted small" style="margin:.1rem 0 .7rem"><a href="https://www.aliexpress.com/p/order/index.html" target="_blank" rel="noopener noreferrer">ההזמנות שלי באליאקספרס ↗</a></p>`;
        html += trackBar();
        if (!open.length && !loose.length) html += `<div class="card"><div class="empty"><b>📦</b>אין כרגע סחורה בדרך.</div></div>`;
        for (const p of open) {
            const days = Math.floor((Date.now() - new Date(p.ordered_at)) / DAY);
            const eta = new Date(new Date(p.ordered_at).getTime() + lead * DAY);
            const late = Date.now() > eta.getTime();
            html += `<div class="card" data-po="${p.id}">
                <div class="po-head"><h3>הזמנה מ-${fmtD(p.ordered_at)}${p.supplier ? ` · ${esc(p.supplier)}` : ''}</h3>
                <span class="${late ? 'late' : 'muted'} small">${late ? `מאחרת: היה צפוי עד ${fmtD(eta)}` : `לפני ${days} ימים · צפוי עד ${fmtD(eta)}`}</span></div>
                <ul class="po-items">${(p.items || []).map(it => { const r = rowOf.get(it.variant_id), g = Number(it.received || 0); return `<li><span>${r && r.supplier ? `<a href="${esc(r.supplier)}" target="_blank" rel="noopener noreferrer">${itName(it)}</a>` : itName(it)}${r && r.waiting > 0 && r.who.length ? ` <span class="why red">מחכים: ${r.who.map(esc).join(', ')}</span>` : ''}</span><b>${g ? `הגיעו ${g} מתוך ${Number(it.qty)}` : `× ${Number(it.qty)}`}</b></li>`; }).join('')}</ul>
                ${p.note ? `<p class="muted small">${esc(p.note)}</p>` : ''}
                ${S.parcels.filter(x => x.kind === 'supplier' && x.ref_id === p.id).map(parcelHtml).join('')}
                ${S.edit === p.id ? `<form class="po-edit" data-po-form="${p.id}">
                    <label>מספר הזמנה באליאקספרס<input name="no" dir="ltr" maxlength="300" value="${esc(p.order_no || '')}" placeholder="אפשר כמה, עם פסיק ביניהם"></label>
                    <label>מספר מעקב<input name="tr" dir="ltr" maxlength="300" value="${esc(p.tracking || '')}" placeholder="אפשר כמה, עם פסיק ביניהם"></label>
                    <div class="link-acts"><button class="primary">שמירה</button><button type="button" class="btn" data-po-edit="">ביטול</button></div></form>`
                : `<div class="po-meta small">${codes(p.order_no).map(c => `<a href="https://www.aliexpress.com/p/order/detail.html?orderId=${encodeURIComponent(c)}" target="_blank" rel="noopener noreferrer">הזמנה <span dir="ltr">${esc(c)}</span> ↗</a>`).join('')}${codes(p.tracking).map(c => `<a href="https://t.17track.net/en#nums=${encodeURIComponent(c)}" target="_blank" rel="noopener noreferrer">מעקב <span dir="ltr">${esc(c)}</span> ↗</a>`).join('')}<button type="button" class="linkish" data-po-edit="${p.id}">${p.order_no || p.tracking ? '✏️ עריכה' : '+ מספר הזמנה ומעקב'}</button></div>`}
                ${S.recv === p.id ? `<form class="po-edit" data-recv-form="${p.id}"><p class="small" style="margin:0"><b>מה הגיע עכשיו?</b></p>
                    ${[...openQty(p)].map(([vid, x]) => `<label class="po-q"><span>${itName(x.it)} <span class="muted">(מחכים ל-${x.q})</span></span><input type="number" inputmode="numeric" min="0" max="${x.q}" step="1" name="${esc(vid)}" value="0"></label>`).join('')}
                    <div class="link-acts"><button class="primary">להכניס למלאי</button><button type="button" class="btn" data-recv="">ביטול</button></div></form>`
                : `<div class="acts" style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="primary" data-receive="${p.id}" style="flex:1">הכל הגיע ✓</button>${[...openQty(p).values()].reduce((a, x) => a + x.q, 0) > 1 ? `<button class="btn" data-recv="${p.id}">הגיע חלק</button>` : ''}<button class="btn danger" data-cancel="${p.id}">${(p.items || []).some(i => Number(i.received) > 0) ? 'השאר לא יגיע' : 'ביטול'}</button></div>`}
            </div>`;
        }
        if (loose.length) {
            html += `<div class="card"><h2>עוד בדרך (מקבלות)</h2><p class="lead">כמויות שנכנסו ל"בדרך" מקבלות של הספק, בלי הזמנה מכאן.</p>
                ${loose.map(r => `<div class="row" data-id="${esc(r.id)}"><img src="${esc(r.img)}" alt="" loading="lazy" onerror="this.src='images/placeholder.svg'">
                    <div><div class="name">${title(r)}</div><div class="sub">${r.loose} בדרך</div></div>
                    ${r.loose === 1 ? `<button class="btn sm" data-loose="${esc(r.id)}">הגיע ✓</button>` : `<div class="extra"><span class="small">כמה הגיעו?</span><span class="step"><button type="button" data-ldec aria-label="פחות">−</button><input type="number" inputmode="numeric" min="1" max="${r.loose}" value="${r.loose}" data-lqty aria-label="כמה הגיעו"><button type="button" data-linc aria-label="יותר">+</button></span><button class="btn sm" data-loose="${esc(r.id)}">הגיע ✓</button></div>`}</div>`).join('')}</div>`;
        }
        const mine = S.parcels.filter(x => x.kind === 'customer' && S.orderNo.has(x.ref_id) && (S.orderNo.get(x.ref_id).status !== 'delivered' || Date.now() - new Date(x.changed_at) < 7 * DAY));
        if (mine.length) html += `<div class="card"><h2>משלוחים ללקוחות</h2>${mine.map(x => `<div class="prc-row"><b>${esc(S.orderNo.get(x.ref_id).order_number)}</b>${parcelHtml(x)}</div>`).join('')}</div>`;
        const done = S.pos.filter(p => p.status === 'received').slice(0, 10);
        if (done.length) {
            html += `<div class="card"><h2>הגיעו לאחרונה</h2>
                ${done.map(p => `<div class="po-head" style="padding:.35rem 0;border-top:1px solid var(--line)"><span>${fmtD(p.ordered_at)} · ${(p.items || []).reduce((a, i) => a + Number(i.qty), 0)} יחידות</span><span class="muted small">הגיע אחרי ${Math.max(1, Math.round((new Date(p.received_at) - new Date(p.ordered_at)) / DAY))} ימים</span></div>`).join('')}
                ${S.measuredLead ? `<p class="muted small">בממוצע לוקח ${S.measuredLead} ימים. המערכת משתמשת במספר הזה.</p>` : ''}</div>`;
        }
        box.innerHTML = html;
    }

    const FILTERS = [['all', 'הכל'], ['keep', 'מחזיקים במלאי'], ['order', 'הזמנה מראש'], ['need', 'להזמין'], ['off', 'לא מזמינים']];
    const STATUS = { wait: 'לקוח מחכה', buy: 'להזמין', coming: 'בדרך', ok: 'תקין', order: 'הזמנה מראש', off: 'לא מזמינים' };
    function renderItems() {
        const box = $('[data-panel="items"]');
        const count = k => S.rows.filter(r => k === 'all' ? true : k === 'need' ? r.need > 0 : r.mode === k).length;
        const q = S.q.trim().toLowerCase();
        const rows = S.rows.filter(r => (S.filter === 'all' || (S.filter === 'need' ? r.need > 0 : r.mode === S.filter))
            && (!q || (r.name + ' ' + r.option + ' ' + (r.v.sku || '')).toLowerCase().includes(q)));
        const prevQ = document.activeElement && document.activeElement.id === 'items-q';
        box.innerHTML = `<input type="search" class="search" id="items-q" placeholder="חיפוש מוצר" value="${esc(S.q)}">
            <div class="chips">${FILTERS.map(([k, l]) => `<button data-filter="${k}" class="${S.filter === k ? 'on' : ''}">${l} <b>${count(k)}</b></button>`).join('')}</div>
            <div class="card">${rows.length ? rows.map(itemRow).join('') : '<div class="empty">אין מוצרים כאן</div>'}</div>
            <p class="muted small">המכירות נספרות מכל ההזמנות במערכת: מהאתר, מהוואטסאפ ומהזמנות ידניות. "אוטומטי" נקבע לפי כמה נמכר בשנתיים האחרונות.</p>`;
        if (prevQ) { const i = $('#items-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
    }
    function itemRow(r) {
        const st = r.status;
        const sold = r.s.long ? `נמכרו ${r.s.long} בשנתיים` : r.s.all ? `נמכרו ${r.s.all} (מזמן)` : 'עוד לא נמכר';
        return `<div class="row" data-id="${esc(r.id)}">
            <img src="${esc(r.img)}" alt="" loading="lazy" onerror="this.src='images/placeholder.svg'" data-open="${esc(r.id)}">
            <div data-open="${esc(r.id)}"><div class="name">${title(r)} <span class="go" aria-hidden="true">‹</span></div>
                <div class="sub">${sold}${r.incoming ? ` · ${r.incoming} בדרך` : ''}${r.mode === 'keep' && r.daysLeft != null ? ` · ${left(r.daysLeft)}` : ''}</div></div>
            <span class="pill ${st}">${STATUS[st]}</span>
            <div class="extra fields">${openBtn(r)}
                <label>מלאי <input type="number" class="stock-in" data-stock value="${r.counted ? r.stock : ''}" placeholder="לא נספר" step="1"></label>
                <select data-mode aria-label="מה עושים עם המוצר">
                    <option value="" ${!r.pr.stock_mode ? 'selected' : ''}>אוטומטי (${MODES[r.auto]})</option>
                    ${Object.entries(MODES).map(([k, l]) => `<option value="${k}" ${r.pr.stock_mode === k ? 'selected' : ''}>${l}</option>`).join('')}
                </select>
                ${r.mode === 'keep' ? `<label>מינימום <input type="number" min="0" max="999" data-min value="${r.pr.min_qty ?? ''}" placeholder="${r.defMin}"></label>
                <label>ממלאים עד <input type="number" min="1" max="999" data-target value="${r.pr.target_qty ?? ''}" placeholder="${Math.max(r.defTarget, r.min + 1)}"></label>` : ''}
            </div>
        </div>`;
    }

    // ---------- פעולות ----------
    function savePriv(id, patch) {
        const r = S.rows.find(x => x.id === id);
        return db.from('variant_private').upsert({ variant_id: id, ...patch, updated_at: new Date().toISOString() }).then(({ error }) => {
            if (error) return fail(error, 'השמירה');
            Object.assign(r.pr, patch);
            toast('נשמר');
            load();
        });
    }

    document.addEventListener('click', async e => {
        const tab = e.target.closest('#tabs [data-tab]');
        if (tab) { S.tab = tab.dataset.tab; history.replaceState(null, '', '#' + S.tab); render(); window.scrollTo(0, 0); return; }
        const f = e.target.closest('[data-filter]');
        if (f) { S.filter = f.dataset.filter; renderItems(); return; }

        const row = e.target.closest('[data-panel="order"] .row');
        if (row && (e.target.closest('[data-inc]') || e.target.closest('[data-dec]'))) {
            const inp = $('[data-qty]', row);
            const v = Math.max(0, Math.min(999, (parseInt(inp.value, 10) || 0) + (e.target.closest('[data-inc]') ? 1 : -1)));
            S.qty.set(row.dataset.id, v);
            if (v > 0) S.skip.delete(row.dataset.id);
            render();
            return;
        }
        if (e.target.closest('#copy-list')) {
            const on = basket().filter(x => x.on);
            const text = 'הזמנה Elyashop ' + new Date().toLocaleDateString('he-IL') + '\n' +
                on.map(({ r, qty }) => `- ${r.name}${r.option ? ' · ' + r.option : ''} × ${qty}${r.supplier ? '\n  ' + r.supplier : ''}`).join('\n');
            try { await navigator.clipboard.writeText(text); toast('הרשימה הועתקה'); } catch (_) { toast('לא הצלחתי להעתיק', true); }
            return;
        }
        const mo = e.target.closest('#mark-ordered');
        if (mo) {
            const on = basket().filter(x => x.on);
            const units = on.reduce((a, x) => a + x.qty, 0);
            if (!confirm(`לסמן שהזמנת ${units} יחידות מהספק? הן יופיעו ב"בדרך" עד שתסמן שהגיעו.`)) return;
            await busy(mo, async () => { if (await createPo(on.map(({ r, qty }) => ({ r, qty })))) { clearBuy(); toast('ההזמנה נשמרה. מחכים לה ב"בדרך"'); await load(); } });
            return;
        }
        const rc = e.target.closest('[data-receive]');
        if (rc) {
            if (!confirm('כל מה שנשאר בהזמנה הזאת הגיע? הכמויות יעברו למלאי.')) return;
            const ids = ((S.pos.find(p => p.id === Number(rc.dataset.receive)) || {}).items || []).map(i => i.variant_id);
            await busy(rc, async () => {
                const { error } = await db.rpc('po_receive', { p_id: Number(rc.dataset.receive) });
                if (error) return fail(error, 'קליטת הסחורה');
                toast('הסחורה נקלטה במלאי');
                await load();
                ready(ids);
            });
            return;
        }
        const cc = e.target.closest('[data-cancel]');
        if (cc) {
            if (!confirm('לסגור את ההזמנה? מה שעוד לא הגיע יירד מ"בדרך". זה לא מבטל כלום באליאקספרס.')) return;
            await busy(cc, async () => {
                const { error } = await db.rpc('po_cancel', { p_id: Number(cc.dataset.cancel) });
                if (error) return fail(error, 'ביטול ההזמנה');
                toast('ההזמנה בוטלה');
                await load();
            });
            return;
        }
        const st = e.target.closest('[data-ldec],[data-linc]');
        if (st) { const i = $('[data-lqty]', st.closest('.row')); i.value = Math.max(1, Math.min(Number(i.max), (parseInt(i.value, 10) || 1) + (st.matches('[data-linc]') ? 1 : -1))); return; }
        const ls = e.target.closest('[data-loose]');
        if (ls) {
            const r = S.rows.find(x => x.id === ls.dataset.loose);
            const inp = $('[data-lqty]', ls.closest('.row')), n = inp ? parseInt(inp.value, 10) : r.loose;
            if (!(n >= 1 && n <= r.loose)) return toast(`צריך מספר בין 1 ל-${r.loose}`, true);
            if (!confirm(`${n === 1 ? 'יחידה אחת' : n + ' יחידות'} של ${r.name} הגיעו?${n < r.loose ? ` עוד ${r.loose - n} יישארו "בדרך".` : ''}`)) return;
            await busy(ls, async () => {
                const { error } = await db.rpc('receive_incoming', { p_variant: r.id, p_qty: n });
                if (error) return fail(error, 'קליטת הסחורה');
                toast(n < r.loose ? `נקלטו ${n}. עוד ${r.loose - n} בדרך` : 'נקלט במלאי');
                await load();
                ready([r.id]);
            });
            return;
        }
        if (e.target.closest('#open-settings')) { openSettings(); return; }
        if (e.target.closest('[data-close]') || e.target.id === 'settings') { $('#settings').hidden = true; }
    });

    document.addEventListener('change', async e => {
        const row = e.target.closest('.row');
        if (e.target.matches('[data-on]') && row) {
            if (e.target.checked) S.skip.delete(row.dataset.id); else S.skip.add(row.dataset.id);
            render(); return;
        }
        if (e.target.matches('[data-qty]') && row) {
            S.qty.set(row.dataset.id, Math.max(0, Math.min(999, parseInt(e.target.value, 10) || 0)));
            render(); return;
        }
        if (e.target.id === 'add-sel' && e.target.value) {
            S.extra.add(e.target.value); S.skip.delete(e.target.value);
            render(); return;
        }
        if (!row) return;
        const id = row.dataset.id;
        if (e.target.matches('[data-mode]')) return savePriv(id, { stock_mode: e.target.value || null });
        if (e.target.matches('[data-min]')) { const v = e.target.value === '' ? null : Math.max(0, parseInt(e.target.value, 10) || 0); return savePriv(id, { min_qty: v }); }
        if (e.target.matches('[data-target]')) { const v = e.target.value === '' ? null : Math.max(1, parseInt(e.target.value, 10) || 1); return savePriv(id, { target_qty: v }); }
        if (e.target.matches('[data-stock]')) {
            const v = e.target.value.trim() === '' ? null : parseInt(e.target.value, 10);
            if (v !== null && Number.isNaN(v)) return;
            const { error } = await db.from('product_variants').update({ stock: v }).eq('id', id);
            if (error) return fail(error, 'עדכון המלאי');
            toast('המלאי עודכן');
            load();
        }
    });
    document.addEventListener('input', e => {
        if (e.target.id === 'items-q') { S.q = e.target.value; renderItems(); }
    });

    // ---------- הזמנה מהספק ----------
    async function createPo(list, orderNo) {
        const items = list.map(({ r, qty }) => ({ variant_id: r.id, name: r.name, option: r.v.option, qty, cost: r.cost }));
        const { data: id, error } = await db.rpc('po_create', { p_items: items, p_supplier: list.every(({ r }) => isAli(r.supplier)) ? 'AliExpress' : null, p_note: null });
        if (error) { fail(error, 'שמירת ההזמנה'); return false; }
        for (const { r } of list) { S.qty.delete(r.id); S.skip.delete(r.id); S.extra.delete(r.id); }
        if (orderNo) {
            const u = await db.from('purchase_orders').update({ order_no: orderNo }).eq('id', id);
            if (u.error) fail(u.error, 'שמירת מספר ההזמנה (ההזמנה עצמה נשמרה)');
        }
        return true;
    }
    // אחרי שסחורה נקלטה: אילו הזמנות של לקוחות אפשר כנראה לשלוח
    function ready(ids) {
        const who = [...new Set(S.rows.filter(r => ids.includes(r.id) && r.stock >= 0).flatMap(r => r.who))];
        if (who.length) alert(`הסחורה נקלטה. כדאי לבדוק אם אפשר לשלוח עכשיו: ${who.join(', ')}`);
    }
    document.addEventListener('click', e => {
        const ed = e.target.closest('[data-po-edit]');
        if (ed) { S.edit = Number(ed.dataset.poEdit) || null; S.recv = null; renderComing(); return; }
        const rv = e.target.closest('[data-recv]');
        if (rv) { S.recv = Number(rv.dataset.recv) || null; S.edit = null; renderComing(); return; }
        const lf = e.target.closest('[data-link-for]');
        if (lf) { openItem(lf.dataset.linkFor); }
    });
    document.addEventListener('submit', async e => {
        const pf = e.target.closest('[data-po-form]'), rf = e.target.closest('[data-recv-form]');
        if (!pf && !rf) return;
        e.preventDefault();
        await busy(e.submitter, async () => {
            if (pf) {
                const no = pf.elements.no.value.trim(), tr = pf.elements.tr.value.trim();
                if ((no && !codes(no).length) || (tr && !codes(tr).length)) return toast('המספר לא נראה תקין', true);
                const { error } = await db.from('purchase_orders').update({ order_no: codes(no).join(', ') || null, tracking: codes(tr).join(', ') || null }).eq('id', Number(pf.dataset.poForm));
                if (error) return fail(error, 'שמירת הפרטים');
                S.edit = null; toast('נשמר'); await load(); return;
            }
            const q = {}; rf.querySelectorAll('input[type=number]').forEach(i => { const n = Math.max(0, Math.min(Number(i.max), parseInt(i.value, 10) || 0)); if (n) q[i.name] = n; });
            if (!Object.keys(q).length) return toast('צריך לכתוב כמה הגיע', true);
            const { data, error } = await db.rpc('po_receive_items', { p_id: Number(rf.dataset.recvForm), p_items: q });
            if (error) return fail(error, 'קליטת הסחורה');
            S.recv = null;
            toast(data === 'received' ? 'הכל הגיע, ההזמנה נסגרה' : 'נקלט במלאי. השאר עדיין בדרך');
            await load();
            ready(Object.keys(q));
        });
    });

    // ---------- קנייה מודרכת: מוצר אחרי מוצר, ואז תשלום אצלם וסימון כאן ----------
    const NOTE_EN = 'Hello, please put the products inside an outer bag or carton. Please stick the shipping label and documents only on the outer packaging, with nothing stuck on the product box itself. Thank you!';
    const saveBuy = () => { try { S.buy ? localStorage.setItem(BUY_KEY, JSON.stringify(S.buy)) : localStorage.removeItem(BUY_KEY); } catch (_) { /* ignore */ } };
    function clearBuy() { S.buy = null; saveBuy(); $('#buy').hidden = true; }
    const buyRows = () => S.buy.list.map(x => ({ ...x, r: S.rows.find(r => r.id === x.id) })).filter(x => x.r);
    function startBuy() {
        if (!S.buy) {
            const on = basket().filter(x => x.on);
            if (!on.length) return;
            S.buy = { list: on.map(({ r, qty }) => ({ id: r.id, qty, st: '' })), i: 0, no: '' };
            saveBuy();
        }
        $('#buy').hidden = false;
        renderBuy();
    }
    function renderBuy() {
        const b = S.buy, box = $('#buy-box'), all = buyRows();
        if (!all.length) return clearBuy();
        const step = all[b.i];
        const head = t => `<div class="sheet-head"><h2>${t}</h2><button type="button" class="icon" data-buy="close" aria-label="סגירה">✕</button></div><div class="buy-bar"><i style="width:${Math.round(Math.min(b.i, all.length) / all.length * 100)}%"></i></div>`;
        if (step) {
            const r = step.r;
            box.innerHTML = `${head(`מוצר ${b.i + 1} מתוך ${all.length}`)}
                <div class="item-top"><img src="${esc(r.img)}" alt="" onerror="this.src='images/placeholder.svg'"><div><b>${title(r)}</b>${reason(r)}</div></div>
                <div class="buy-qty"><span>כמות להזמין</span><span class="step"><button type="button" data-buy="dec" aria-label="פחות">−</button><input type="number" min="1" max="999" value="${step.qty}" id="buy-n" aria-label="כמות"><button type="button" data-buy="inc" aria-label="יותר">+</button></span></div>
                <label>מה לבחור באליאקספרס (צבע, דגם)<input id="buy-pick" dir="auto" maxlength="120" value="${esc(r.pick)}" placeholder="למשל: White 3 gang, No Neutral"><small>כותבים פעם אחת, וזה נשמר לפעמים הבאות.</small></label>
                ${r.supplier ? openBtn(r, 'primary big') : `<div class="banner amber">אין קישור לספק למוצר הזה.</div><button type="button" class="btn" data-link-for="${esc(r.id)}">+ להוסיף קישור</button>`}
                <div class="link-acts"><button type="button" class="btn grow" data-buy="cart">הוספתי לסל ✓</button><button type="button" class="btn" data-buy="skip">לדלג</button></div>
                ${b.i ? '<button type="button" class="linkish" data-buy="back">חזרה למוצר הקודם</button>' : ''}`;
            return;
        }
        const got = all.filter(x => x.st === 'cart'), cost = got.filter(x => x.r.cost != null), sum = cost.reduce((a, x) => a + x.r.cost * x.qty, 0);
        box.innerHTML = `${head('תשלום וסיום')}
            ${got.length ? `<ul class="po-items">${got.map(x => `<li><span>${title(x.r)}${x.r.pick ? ` <span class="muted small" dir="auto">(${esc(x.r.pick)})</span>` : ''}</span><b>× ${x.qty}</b></li>`).join('')}</ul>
            ${sum ? `<p class="muted small" style="margin:0">אומדן${cost.length < got.length ? ' חלקי' : ''}: ${money(sum)}, בלי משלוח.</p>` : ''}
            <a class="primary big" href="https://www.aliexpress.com/p/shoppingcart/index.html" target="_blank" rel="noopener noreferrer">לסל ולתשלום באליאקספרס ↗</a>
            <button type="button" class="btn" data-buy="note">📋 העתקת הערה למוכר (לא להדביק כלום על קופסת המוצר)</button>
            <label>מספר הזמנה (לא חובה)<input id="buy-no" dir="ltr" maxlength="300" value="${esc(b.no)}" placeholder="אפשר כמה, עם פסיק ביניהם"></label>
            <button type="button" class="primary" data-buy="done">שילמתי, לסמן שהוזמן ✓</button>
            <p class="muted small" style="margin:0">את הקבלה אפשר להעלות אחר כך ב"הוצאות" בניהול. הכמויות לא ייספרו פעמיים.</p>` : '<div class="empty">לא סימנת אף מוצר כ"הוספתי לסל".</div>'}
            <div class="link-acts"><button type="button" class="linkish" data-buy="back">חזרה למוצרים</button><button type="button" class="linkish" data-buy="reset">ביטול הקנייה</button></div>`;
    }
    async function savePick() {
        const i = $('#buy-pick'), x = S.buy && buyRows()[S.buy.i];
        if (!i || !x || i.value.trim() === x.r.pick) return;
        const v = i.value.trim();
        const { error } = await db.from('variant_private').upsert({ variant_id: x.id, ali_option: v || null, updated_at: new Date().toISOString() });
        if (error) return fail(error, 'שמירת הבחירה');
        x.r.pick = v; x.r.pr.ali_option = v || null;
    }
    const setQty = n => { const x = buyRows()[S.buy.i]; S.buy.list.find(y => y.id === x.id).qty = Math.max(1, Math.min(999, n || 1)); saveBuy(); };
    document.addEventListener('click', async e => {
        if (e.target.closest('#buy-start')) return startBuy();
        if (e.target.id === 'buy') { $('#buy').hidden = true; render(); return; }
        const el = e.target.closest('[data-buy]'); if (!el || !S.buy) return;
        const act = el.dataset.buy, b = S.buy;
        if (act === 'close') { savePick(); $('#buy').hidden = true; render(); return; }
        if (act === 'dec' || act === 'inc') { setQty((parseInt($('#buy-n').value, 10) || 1) + (act === 'inc' ? 1 : -1)); $('#buy-n').value = buyRows()[b.i].qty; return; }
        if (act === 'cart' || act === 'skip') {
            await busy(el, async () => { await savePick(); b.list.find(y => y.id === buyRows()[b.i].id).st = act; b.i++; saveBuy(); });
            renderBuy(); return;
        }
        if (act === 'back') { b.i = Math.max(0, Math.min(b.i, buyRows().length) - 1); saveBuy(); renderBuy(); return; }
        if (act === 'reset') { if (confirm('לבטל את הקנייה? הרשימה תישאר, אבל הסימונים יימחקו.')) { clearBuy(); render(); } return; }
        if (act === 'note') { try { await navigator.clipboard.writeText(NOTE_EN); toast('ההערה הועתקה, באנגלית'); } catch (_) { toast('לא הצלחתי להעתיק', true); } return; }
        if (act === 'done') {
            const got = buyRows().filter(x => x.st === 'cart'), no = $('#buy-no').value.trim();
            if (no && !codes(no).length) return toast('מספר ההזמנה לא נראה תקין', true);
            if (!got.length || !confirm(`לסמן ${got.reduce((a, x) => a + x.qty, 0)} יחידות כ"בדרך"?`)) return;
            await busy(el, async () => {
                if (!(await createPo(got, codes(no).join(', ')))) return;
                clearBuy(); S.tab = 'coming'; toast('ההזמנה נשמרה ב"בדרך"'); await load();
            });
        }
    });
    document.addEventListener('change', e => { if (e.target.id === 'buy-pick') savePick(); if (e.target.id === 'buy-n') { setQty(parseInt(e.target.value, 10)); e.target.value = buyRows()[S.buy.i].qty; } });
    document.addEventListener('input', e => { if (e.target.id === 'buy-no' && S.buy) { S.buy.no = e.target.value; saveBuy(); } });

    // ---------- דף מוצר ----------
    function siblings(r) { return S.rows.filter(x => x.p.id === r.p.id && x.id !== r.id); }
    function openItem(id) {
        S.openId = id; S.editLink = false;
        renderItemSheet();
        $('#item').hidden = false;
    }
    function renderItemSheet() {
        const r = S.rows.find(x => x.id === S.openId);
        if (!r) { $('#item').hidden = true; return; }
        const sib = siblings(r);
        const sameAll = sib.length && sib.every(x => !x.supplier || (r.aliId && x.aliId === r.aliId));
        const sold = r.s.long ? `נמכרו ${r.s.long} בשנתיים` : r.s.all ? `נמכרו ${r.s.all} (מזמן)` : 'עוד לא נמכר';
        const editing = S.editLink || !r.supplier;
        const ali = r.supplier && isAli(r.supplier);
        $('#item-box').innerHTML = `
            <div class="sheet-head"><h2>${title(r)}</h2><button type="button" class="icon" data-close-item aria-label="סגירה">✕</button></div>
            <div class="item-top"><img src="${esc(r.img)}" alt="" onerror="this.src='images/placeholder.svg'">
                <div><div class="sub">${r.counted ? `במלאי: ${r.stock}` : 'מלאי לא נספר'}${r.incoming ? ` · ${r.incoming} בדרך` : ''}</div>
                <div class="sub">${sold} · ${MODES[r.mode]}</div>
                ${r.cost != null ? `<div class="sub">${money(r.cost)} ליחידה</div>` : ''}</div></div>
            <div class="link-box">
                <h3>קישור לספק</h3>
                ${r.supplier ? `<a class="primary big" href="${esc(r.supplier)}" target="_blank" rel="noopener noreferrer">${ali ? 'פתיחת המוצר באליאקספרס ↗' : 'פתיחה אצל הספק ↗'}</a>
                    <p class="muted small" dir="auto">${r.aliId ? `מוצר מס' ${esc(r.aliId)} באליאקספרס` : esc(r.supplier)}</p>
                    ${editing ? '' : `<div class="link-acts"><button type="button" class="btn sm" data-edit-link>שינוי קישור</button><button type="button" class="btn sm danger" data-del-link>הסרת הקישור</button></div>`}`
                : '<p class="muted small">אין עדיין קישור לספק.</p>'}
                ${editing ? `<form id="link-form" class="link-form">
                    <input id="link-in" type="url" inputmode="url" dir="ltr" placeholder="הדבקת קישור מאליאקספרס" autocomplete="off">
                    ${sib.length ? `<label class="inline chk-line"><input type="checkbox" id="link-all" ${sameAll ? 'checked' : ''}> גם ל-${sib.length} הדגמים האחרים של המוצר</label>` : ''}
                    <div class="link-acts"><button class="primary">שמירת הקישור</button>${r.supplier ? '<button type="button" class="btn" data-cancel-link>ביטול</button>' : ''}</div>
                </form>` : ''}
                <p class="muted small">טיפ: באפליקציה של אליאקספרס לוחצים "שתף" על המוצר ובוחרים "מלאי". הקישור מגיע לכאן לבד.</p>
                <label>מה לבחור באליאקספרס (צבע, דגם)<input id="item-pick" dir="auto" maxlength="120" value="${esc(r.pick)}" placeholder="למשל: White 3 gang, No Neutral"></label>
            </div>`;
    }

    // ---------- שיתוף מאליאקספרס ----------
    async function openShare() {
        const sh = S.share;
        sh.shown = true;
        S.tab = 'items';
        render();
        $('#share').hidden = false;
        renderShare();
        if (sh.raw) {
            sh.res = await cleanLink(sh.raw);
            sh.state = sh.res.url ? 'ready' : 'none';
            renderShare();
        }
    }
    function renderShare() {
        const sh = S.share;
        if (!sh) return;
        const linked = sh.res && sh.res.id ? S.rows.filter(r => r.aliId === sh.res.id) : [];
        const q = sh.q.trim().toLowerCase();
        const list = S.rows.filter(r => r.mode !== 'off' || q)
            .filter(r => !q || (r.name + ' ' + r.option + ' ' + (r.v.sku || '')).toLowerCase().includes(q))
            .sort((a, b) => (!!a.supplier - !!b.supplier));
        const status = sh.state === 'loading' ? '<p class="muted small">מאתר את המוצר באליאקספרס…</p>'
            : sh.state === 'none' ? `<div class="banner amber">${esc((sh.res && sh.res.warn) || 'לא מצאתי קישור בשיתוף. נסה לשתף שוב מתוך דף המוצר באליאקספרס.')}</div>`
            : `<p class="muted small" dir="auto">${sh.res.id ? `מוצר מס' ${esc(sh.res.id)} באליאקספרס` : esc(sh.res.url)}</p>${sh.res.warn ? `<p class="muted small">${esc(sh.res.warn)}</p>` : ''}`;
        const focused = document.activeElement && document.activeElement.id === 'share-q';
        $('#share-box').innerHTML = `
            <div class="sheet-head"><h2>קישור מאליאקספרס</h2><button type="button" class="icon" data-close-share aria-label="סגירה">✕</button></div>
            ${sh.name ? `<p class="shared-name" dir="auto">${esc(sh.name)}</p>` : ''}
            ${status}
            ${linked.length ? `<div class="banner green">כבר מקושר אל: ${linked.map(r => title(r)).join(', ')}</div>` : ''}
            ${sh.state === 'ready' ? `
                <h3 class="pick-h">לאיזה מוצר לשייך?</h3>
                <input type="search" id="share-q" class="search" placeholder="חיפוש מוצר" value="${esc(sh.q)}">
                <label class="inline chk-line"><input type="checkbox" id="share-all" ${sh.all ? 'checked' : ''}> גם לשאר הדגמים של אותו מוצר</label>
                <div class="pick-list">${list.length ? list.map(r => `<button type="button" class="row pick" data-pick="${esc(r.id)}">
                    <img src="${esc(r.img)}" alt="" loading="lazy" onerror="this.src='images/placeholder.svg'">
                    <div><div class="name">${title(r)}</div><div class="sub">${r.supplier ? (r.aliId && sh.res.id === r.aliId ? 'מקושר לזה' : 'יש קישור אחר') : 'אין קישור'}</div></div>
                    <span class="go" aria-hidden="true">‹</span></button>`).join('') : '<div class="empty">לא נמצא מוצר</div>'}</div>` : ''}`;
        if (focused) { const i = $('#share-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
    }
    function closeShare() { $('#share').hidden = true; S.share = null; }

    document.addEventListener('click', async e => {
        const op = e.target.closest('[data-open]');
        if (op && !e.target.closest('input,select,a,button')) { openItem(op.dataset.open); return; }
        if (e.target.closest('[data-close-item]') || e.target.id === 'item') { $('#item').hidden = true; S.openId = null; return; }
        if (e.target.closest('[data-close-share]') || e.target.id === 'share') { closeShare(); return; }
        if (e.target.closest('[data-edit-link]')) { S.editLink = true; renderItemSheet(); $('#link-in').focus(); return; }
        if (e.target.closest('[data-cancel-link]')) { S.editLink = false; renderItemSheet(); return; }
        const del = e.target.closest('[data-del-link]');
        if (del) {
            if (!confirm('להסיר את הקישור לספק מהמוצר הזה?')) return;
            await busy(del, async () => { if (await saveLink([S.openId], null)) { toast('הקישור הוסר'); await load(); } });
            return;
        }
        const pk = e.target.closest('[data-pick]');
        if (pk && S.share && S.share.res) {
            const r = S.rows.find(x => x.id === pk.dataset.pick);
            const ids = [r.id, ...(S.share.all ? siblings(r).map(x => x.id) : [])];
            const other = S.rows.filter(x => ids.includes(x.id) && x.supplier && !(x.aliId && x.aliId === S.share.res.id));
            if (other.length && !confirm(`ל${other.length === 1 ? 'מוצר הזה' : '-' + other.length + ' מהדגמים'} כבר יש קישור אחר. להחליף?`)) return;
            await busy(pk, async () => {
                if (!(await saveLink(ids, S.share.res.url))) return;
                closeShare();
                toast(ids.length > 1 ? `הקישור נשמר ל-${ids.length} דגמים` : 'הקישור נשמר');
                await load();
                openItem(r.id);
            });
        }
    });
    document.addEventListener('submit', async e => {
        if (e.target.id !== 'link-form') return;
        e.preventDefault();
        const r = S.rows.find(x => x.id === S.openId);
        const btn = e.submitter;
        await busy(btn, async () => {
            const res = await cleanLink($('#link-in').value);
            if (!res.url) { toast(res.warn, true); return; }
            const ids = [r.id, ...($('#link-all') && $('#link-all').checked ? siblings(r).map(x => x.id) : [])];
            if (!(await saveLink(ids, res.url))) return;
            S.editLink = false;
            toast(res.warn ? res.warn : ids.length > 1 ? `הקישור נשמר ל-${ids.length} דגמים` : 'הקישור נשמר');
            await load();
        });
    });
    document.addEventListener('input', e => {
        if (e.target.id === 'share-q' && S.share) { S.share.q = e.target.value; renderShare(); }
    });
    document.addEventListener('change', e => {
        if (e.target.id === 'item-pick' && S.openId) savePriv(S.openId, { ali_option: e.target.value.trim() || null });
        if (e.target.id === 'share-all' && S.share) S.share.all = e.target.checked;
    });

    // ---------- הגדרות ----------
    function openSettings() {
        $('#s-leadDays').value = S.set.leadDays;
        $('#s-orderDay').value = S.set.orderDay;
        $('#s-usdRate').value = S.set.usdRate;
        $('#s-autoKeepMin').value = S.set.autoKeepMin;
        $('#s-lead-measured').textContent = S.measuredLead ? `לפי ההזמנות שהגיעו זה לוקח בממוצע ${S.measuredLead} ימים, והמערכת משתמשת במספר הזה.` : 'אחרי שתסמן הזמנות שהגיעו, המערכת תחשב את זה לבד.';
        const a = S.set.ship || {};
        SHIP.forEach(k => { $('#a-' + k).value = a[k] || ''; });
        renderAliState();
        $('#settings').hidden = false;
    }
    $('#settings-form').addEventListener('submit', async e => {
        e.preventDefault();
        const ship = {}; SHIP.forEach(k => { ship[k] = $('#a-' + k).value.trim(); });
        if (Object.values(ship).some(x => /[^\x20-\x7E]/.test(x))) return toast('את הכתובת לאליאקספרס כותבים באנגלית', true);
        const v = {
            ...S.set, ship,
            leadDays: Math.max(1, Math.min(120, parseInt($('#s-leadDays').value, 10) || 14)),
            orderDay: Math.max(0, Math.min(6, parseInt($('#s-orderDay').value, 10) || 0)),
            usdRate: Math.max(1, Math.min(10, Number($('#s-usdRate').value) || 3.6)),
            autoKeepMin: Math.max(1, Math.min(99, parseInt($('#s-autoKeepMin').value, 10) || 3)),
        };
        await busy(e.submitter, async () => {
            const { error } = await db.from('inventory_settings').upsert({ id: 1, value: v, updated_at: new Date().toISOString() });
            if (error) return fail(error, 'שמירת ההגדרות');
            $('#settings').hidden = true;
            toast('ההגדרות נשמרו');
            await load();
        });
    });

    // ---------- אליאקספרס: חיבור, הזמנה אוטומטית ומעקב (פונקציית ali-api) ----------
    const SHIP = ['name', 'phone', 'street', 'street2', 'city', 'province', 'zip'];
    const STATE_KEY = 'elya-ali-state';
    const P_ST = { none: 'אין מידע', unpaid: 'עוד לא שולם', created: 'מחכה לשליחה', transit: 'בדרך', pickup: 'מחכה בנקודת איסוף', out: 'יוצא למסירה', delivered: 'נמסר', problem: 'בעיה במשלוח', cancelled: 'בוטל' };
    async function api(body) {
        const { data, error } = await db.functions.invoke('ali-api', { body });
        if (error) { let m = 'אין תשובה מהשרת'; try { m = (await error.context.json()).error || m; } catch (_) { /* ignore */ } throw new Error(m); }
        if (!data || data.ok === false) throw Object.assign(new Error((data && data.error) || 'שגיאה'), { data });
        return data;
    }
    async function aliBoot() {
        if (BACK) {
            let want = null; try { want = JSON.parse(localStorage.getItem(STATE_KEY) || 'null'); localStorage.removeItem(STATE_KEY); } catch (_) { /* ignore */ }
            // רק חיבור שהתחיל מכאן בשעה האחרונה, ועם אותו סימן
            if (!want || Date.now() - want.at > 36e5 || want.s !== BACK.state) toast('החיבור לא התחיל מהמכשיר הזה. ללחוץ שוב על חיבור לאליאקספרס בהגדרות.', true);
            else try { S.ali = await api({ action: 'finish', code: BACK.code }); toast('אליאקספרס מחובר ✓'); } catch (e) { fail(e, 'חיבור לאליאקספרס'); }
        }
        try { S.ali = await api({ action: 'status' }); } catch (_) { S.ali = null; }
        render();
    }
    function renderAliState() {
        const a = S.ali, box = $('#ali-state');
        if (!a || !a.configured) { box.innerHTML = '<p class="muted small">מחכים לאישור של אליאקספרס. אחרי שהמפתחות נכנסים ל-Supabase, יופיע כאן כפתור חיבור.</p>'; return; }
        const by = a.renewBy || a.expires;
        box.innerHTML = a.connected ? `<p class="small">✅ מחובר${a.account ? ` · <span dir="ltr">${esc(a.account)}</span>` : ''}${by ? ` · לחדש עד ${fmtD(by)}` : ''}</p><button type="button" class="btn sm" data-ali="connect">חידוש החיבור</button>`
            : '<button type="button" class="primary" data-ali="connect">חיבור לאליאקספרס</button><p class="muted small">נפתח מסך אישור של אליאקספרס. נכנסים עם החשבון שממנו קונים.</p>';
    }
    const link = u => /^https:\/\//.test(u || '') ? u : '';
    const trackUrl = x => link(x.url) && x.kind === 'customer' ? x.url : `https://t.17track.net/en#nums=${encodeURIComponent(codes(x.tracking)[0] || '')}`;
    function parcelHtml(x) {
        const ev = (Array.isArray(x.events) ? x.events : []).slice(0, 8), red = x.status === 'problem' || x.stale_at;
        return `<div class="prc ${red ? 'red' : esc(x.status)}"><div><b>${esc(P_ST[x.status] || x.status)}</b>${x.carrier ? ` · <span dir="auto">${esc(x.carrier)}</span>` : ''}${x.eta && x.status === 'transit' ? ` · צפוי ${fmtD(x.eta)}` : ''}${codes(x.tracking).length ? ` · <a href="${esc(trackUrl(x))}" target="_blank" rel="noopener noreferrer" dir="ltr">${esc(codes(x.tracking)[0])} ↗</a>` : ''}</div>
            ${x.stale_at ? '<div class="small">אין שינוי הרבה זמן. כדאי לבדוק.</div>' : ''}
            ${x.status === 'unpaid' ? '<div class="small"><a href="https://www.aliexpress.com/p/order/index.html" target="_blank" rel="noopener noreferrer">לתשלום באליאקספרס ↗</a></div>' : ''}
            ${ev.length ? `<details><summary class="small" dir="auto">${ev[0].at ? fmtD(ev[0].at) + ' · ' : ''}${esc(ev[0].text)}</summary><ul class="small">${ev.slice(1).map(e => `<li dir="auto">${e.at ? fmtD(e.at) + ' · ' : ''}${esc(e.text)}</li>`).join('') || '<li>אין עוד עדכונים</li>'}</ul></details>` : ''}
            ${x.error ? `<div class="small muted">הבדיקה האחרונה נכשלה: ${esc(x.error)}</div>` : ''}</div>`;
    }
    function trackBar() {
        const last = S.parcels.map(x => x.checked_at).filter(Boolean).sort().pop();
        return `<div class="track-bar small"><span>🔄 המעקב נבדק לבד בימים ראשון, שלישי וחמישי.${last ? ` נבדק לאחרונה ${fmtD(last)}.` : ''}${S.ali && S.ali.connected ? '' : ' הזמנות מאליאקספרס ייכנסו אחרי החיבור.'}</span><button type="button" class="btn sm" data-ali="watch">לבדוק עכשיו</button></div>`;
    }
    async function openAli() {
        const on = basket().filter(x => x.on), ok = on.filter(x => x.r.supplier && isAli(x.r.supplier) && x.r.aliId);
        if (!ok.length) return toast('אין ברשימה מוצר עם קישור ישיר לאליאקספרס', true);
        S.ao = { key: crypto.randomUUID(), items: ok.map(x => ({ id: x.r.id, qty: x.qty })), out: on.filter(x => !ok.includes(x)).map(x => x.r), ship: {}, off: new Set(), lines: null };
        $('#ali').hidden = false;
        await prepAli();
    }
    async function prepAli() {
        const o = S.ao; o.lines = null; o.err = ''; renderAli();
        try {
            const r = await api({ action: 'prepare', items: o.items });
            if (S.ao !== o) return;
            o.lines = r.lines;
            for (const l of o.lines) {
                if (l.sku) await saveSku(l.id, l.sku);
                if (l.ship.length && !l.ship.some(s => s.code === o.ship[l.id])) o.ship[l.id] = l.ship[0].code;
            }
        } catch (e) { if (S.ao !== o) return; o.lines = []; o.err = e.message; }
        renderAli();
    }
    async function saveSku(id, sku) {
        const r = S.rows.find(x => x.id === id);
        if (r && r.pr.ali_sku === sku.attr) return true;
        const { error } = await db.from('variant_private').update({ ali_sku: sku.attr, ali_sku_name: sku.name }).eq('variant_id', id);
        if (error) { fail(error, 'שמירת הדגם'); return false; }
        if (r) { r.pr.ali_sku = sku.attr; r.pr.ali_sku_name = sku.name; }
        return true;
    }
    const usd = n => '$' + (Math.round(n * 100) / 100).toFixed(2);
    const aliReady = () => (S.ao.lines || []).filter(l => l.sku && l.ship.length && !l.error && !S.ao.off.has(l.id));
    function renderAli() {
        const o = S.ao, box = $('#ali-box');
        const head = '<div class="sheet-head"><h2>הזמנה באליאקספרס</h2><button type="button" class="icon" data-ali="close" aria-label="סגירה">✕</button></div>';
        if (o.done) {
            box.innerHTML = `${head}<div class="banner green">✅ ההזמנה נוצרה, ועוד לא שולמה.</div><p class="small" style="margin:0">מספר הזמנה: <span dir="ltr">${o.done.orders.map(esc).join(', ')}</span></p>
                ${o.done.po ? '' : '<div class="banner amber">ההזמנה נוצרה שם אבל לא נשמרה כאן. לסמן "כבר הזמנתי" ברשימה, ולא להזמין שוב.</div>'}
                <a class="primary big" href="https://www.aliexpress.com/p/order/index.html" target="_blank" rel="noopener noreferrer">לתשלום באליאקספרס ↗</a><p class="muted small" style="margin:0">אם לא משלמים, אליאקספרס מבטלים אותה לבד. במקרה כזה לסגור אותה גם ב"בדרך".</p>`;
            return;
        }
        if (!o.lines) { box.innerHTML = `${head}<p class="muted">בודק מחירים, מלאי ומשלוח באליאקספרס…</p>`; return; }
        const good = aliReady(), sum = good.reduce((a, l) => a + l.sku.price * l.qty + (l.ship.find(s => s.code === o.ship[l.id]) || {}).price, 0);
        box.innerHTML = `${head}${o.err ? `<div class="banner red">${esc(o.err)}</div>` : ''}
            ${o.lines.map(l => { const r = S.rows.find(x => x.id === l.id); return `<div class="ali-line" data-line="${esc(l.id)}">
                <img src="${esc((l.sku && link(l.sku.img)) || r.img)}" alt=""><div><b>${title(r)} × ${l.qty}</b>
                ${l.title ? `<div class="muted small" dir="auto">${esc(l.title.slice(0, 80))}</div>` : ''}
                ${l.skus.length > 1 ? `<label class="small">הדגם שם${r.pick ? ` (רשמת: <span dir="auto">${esc(r.pick)}</span>)` : ''}<select data-ali-sku dir="ltr"><option value="">לבחור</option>${l.skus.map((s, i) => `<option value="${i}" ${l.sku && s.attr === l.sku.attr ? 'selected' : ''}>${esc(s.name)} · ${s.price ? usd(s.price) : ''}${s.stock ? '' : ' (אזל)'}</option>`).join('')}</select></label>` : ''}
                ${l.error ? `<div class="why red">${esc(l.error)}</div>` : l.choose ? '<div class="why amber">צריך לבחור דגם. זה נשמר לפעמים הבאות.</div>' : `<label class="small">משלוח<select data-ali-ship>${l.ship.map(s => `<option value="${esc(s.code)}" ${s.code === o.ship[l.id] ? 'selected' : ''}>${esc(s.name)} · ${s.price ? usd(s.price) : 'חינם'}${s.max ? ` · עד ${s.max} ימים` : ''}${s.tracking ? '' : ' · בלי מעקב'}</option>`).join('')}</select></label>
                <label class="inline chk-line"><input type="checkbox" data-ali-on ${o.off.has(l.id) ? '' : 'checked'}> להזמין · ${usd(l.sku.price * l.qty)}</label>`}</div></div>`; }).join('')}
            ${o.out.length ? `<p class="small why amber">לא נכללים, כי אין להם קישור ישיר: ${o.out.map(title).join(', ')}</p>` : ''}
            ${good.length ? `<div class="buy-qty"><span>סך הכל עם משלוח</span><b dir="ltr">${usd(sum)}</b></div>${sum > 75 ? '<p class="small why amber" style="margin:0">מעל 75$: צפוי מע"מ יבוא.</p>' : ''}
            <button type="button" class="primary big" data-ali="create">ליצור את ההזמנה, בלי לשלם</button><p class="muted small" style="margin:0">כלום לא מחויב כאן. משלמים באליאקספרס, והסכום הסופי מופיע שם.</p>` : ''}`;
    }
    async function createAli(el, again) {
        const o = S.ao, good = aliReady();
        if (!again && !confirm(`ליצור הזמנה של ${good.reduce((a, l) => a + l.qty, 0)} יחידות באליאקספרס? התשלום אחר כך, אצלם.`)) return;
        let retry = '';
        await busy(el, async () => {
            el.textContent = 'יוצר הזמנה… לא לסגור';
            try {
                o.done = await api({ action: 'create', key: o.key, items: good.map(l => ({ id: l.id, qty: l.qty, ship: o.ship[l.id] })), ...(again ? { again: true } : {}) });
                for (const l of good) { S.qty.delete(l.id); S.skip.delete(l.id); S.extra.delete(l.id); }
                await load();
            } catch (e) {
                if (e.data && e.data.already && !again) { retry = e.message; return; }
                // בלי תשובה ברורה: לא מציעים לנסות שוב
                if (!e.data || e.data.unknown) { o.lines = []; o.err = e.data ? e.message : 'החיבור נפל באמצע. לפני שמנסים שוב, לבדוק בהזמנות שלך באליאקספרס אם ההזמנה נוצרה.'; }
                else { o.err = e.message; o.key = crypto.randomUUID(); }
                await load();
            }
        });
        renderAli();
        if (retry && confirm(`${retry}\n\nבדקת, והיא לא שם? להזמין עכשיו?`)) { const b = $('[data-ali=create]'); if (b) createAli(b, true); }
    }
    document.addEventListener('click', async e => {
        if (e.target.id === 'ali') { $('#ali').hidden = true; return; }
        const el = e.target.closest('[data-ali]'); if (!el) return;
        const act = el.dataset.ali;
        if (act === 'close') { $('#ali').hidden = true; return; }
        if (act === 'open') return openAli();
        if (act === 'create') return createAli(el);
        if (act === 'connect') return busy(el, async () => {
            const s = crypto.randomUUID();
            try { const r = await api({ action: 'connect', state: s }); localStorage.setItem(STATE_KEY, JSON.stringify({ s, at: Date.now() })); location.href = r.url; } catch (x) { fail(x, 'חיבור לאליאקספרס'); }
        });
        if (act === 'watch') return busy(el, async () => {
            el.textContent = 'בודק…';
            try { const r = await api({ action: 'watch' }); await load(); toast(r.problems.length ? r.problems[0] : r.news.length ? r.news.join(' · ') : r.checked ? 'נבדק. אין שינוי' : 'אין כרגע משלוחים לבדוק', !!r.problems.length); } catch (x) { fail(x, 'בדיקת המעקב'); }
            el.textContent = 'לבדוק עכשיו';
        });
    });
    document.addEventListener('change', async e => {
        const row = e.target.closest('.ali-line'); if (!row || !S.ao) return;
        const id = row.dataset.line, l = S.ao.lines.find(x => x.id === id);
        if (e.target.matches('[data-ali-ship]')) S.ao.ship[id] = e.target.value;
        if (e.target.matches('[data-ali-on]')) { if (e.target.checked) S.ao.off.delete(id); else S.ao.off.add(id); }
        if (e.target.matches('[data-ali-sku]')) { const s = l.skus[Number(e.target.value)]; if (e.target.value !== '' && s && await saveSku(id, s)) return prepAli(); }
        renderAli();
    });

    document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#app').hidden) load(); });
    readShare();
    boot().catch(err => { console.error(err); showLogin('לא הצלחנו להתחבר לשרת.'); });
})();
