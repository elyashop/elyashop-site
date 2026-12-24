/* Elyashop — אפליקציית המלאי: מה להחזיק, מה בהזמנה מראש, ומה להזמין בהזמנה המרוכזת לספק.
   המכירות נספרות מכל ההזמנות במערכת: אתר, וואטסאפ והזמנות ידניות מהפאנל. */
(function () {
    'use strict';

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
    const MODES = { keep: 'מחזיקים במלאי', order: 'הזמנה מראש', off: 'לא מזמינים יותר' };

    const S = {
        tab: 'order', filter: 'all', q: '',
        set: { ...DEF }, rows: [], pos: [], measuredLead: null,
        qty: new Map(),       // שינויים ידניים בכמות להזמנה
        skip: new Set(),      // שורות שהורדת מההזמנה
        extra: new Set(),     // מוצרים שהוספת ידנית
        openId: null,         // המוצר שפתוח בדף המוצר
        editLink: false,      // מצב שינוי קישור בדף המוצר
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
        const { error } = await db.from('variant_private').upsert(ids.map(id => ({ variant_id: id, supplier_url: url || null, updated_at: now })));
        if (error) { fail(error, 'שמירת הקישור'); return false; }
        return true;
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
        await load();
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
        const [prods, priv, ords, pos, set, exp] = await Promise.all([
            db.from('products').select('id,name,image_url,active,sort_order,product_variants(id,option,image_url,stock,active,sort_order,sku)').order('sort_order'),
            db.from('variant_private').select('*'),
            db.from('orders').select('id,order_number,created_at,status,items').neq('status', 'cancelled').order('created_at', { ascending: false }).limit(5000),
            db.from('purchase_orders').select('*').order('ordered_at', { ascending: false }).limit(200),
            db.from('inventory_settings').select('value').eq('id', 1).maybeSingle(),
            db.from('expenses').select('spent_on,items').eq('category', 'supplier').order('spent_on', { ascending: false }).limit(500),
        ]);
        for (const [r, w] of [[prods, 'טעינת המוצרים'], [priv, 'טעינת המלאי'], [ords, 'טעינת ההזמנות'], [pos, 'טעינת ההזמנות מהספק']]) {
            if (r.error) return fail(r.error, w);
        }
        S.set = { ...DEF, ...((set.data || {}).value || {}) };
        S.pos = pos.data || [];

        // זמן הגעה אמיתי מההזמנות שהגיעו
        const got = S.pos.filter(p => p.status === 'received' && p.received_at);
        S.measuredLead = got.length ? Math.max(1, Math.round(got.reduce((a, p) => a + (new Date(p.received_at) - new Date(p.ordered_at)) / DAY, 0) / got.length)) : null;
        const lead = S.measuredLead || Number(S.set.leadDays) || 14;

        // מכירות לכל דגם מכל ההזמנות (אתר, וואטסאפ, ידני)
        const now = Date.now(), sold = new Map();
        for (const o of ords.data || []) {
            const age = (now - new Date(o.created_at)) / DAY;
            for (const l of Array.isArray(o.items) ? o.items : []) {
                if (!l || !l.variant_id) continue;
                const q = Number(l.qty) || 0;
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
                    supplier: directLink(pr.supplier_url),
                    aliId: aliId(pr.supplier_url),
                    daysLeft: rate > 0 && stock > 0 ? stock / rate : null,
                });
            }
        }
        render();
        if (S.openId && !$('#item').hidden) renderItemSheet();
        if (S.share && !$('#share').hidden) renderShare();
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
    function reason(r) {
        if (r.uncovered > 0) return `<div class="why red">לקוח מחכה ל-${r.uncovered}${r.incoming ? ` (עוד ${r.incoming} כבר בדרך)` : ''}</div>`;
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
                        <div class="sub">${r.cost != null ? `${money(r.cost)} ליחידה` : 'אין עלות שמורה'}${r.supplier ? ` · <a href="${esc(r.supplier)}" target="_blank" rel="noopener noreferrer">לספק ↗</a>` : ' · אין קישור לספק'}</div></div>
                    <input type="checkbox" class="chk" data-on ${on ? 'checked' : ''} aria-label="להזמין">
                    <div class="extra"><span class="step"><button type="button" data-dec aria-label="פחות">−</button><input type="number" min="0" max="999" value="${qty}" data-qty aria-label="כמות"><button type="button" data-inc aria-label="יותר">+</button></span>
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
                <div class="acts"><button class="btn" id="copy-list">📋 להעתיק רשימה</button><button class="primary" id="mark-ordered">הזמנתי מהספק ✓</button></div>
            </div>`;
        }
        box.innerHTML = html;
    }

    function renderComing() {
        const box = $('[data-panel="coming"]');
        const open = S.pos.filter(p => p.status === 'ordered');
        const lead = S.measuredLead || Number(S.set.leadDays) || 14;
        const loose = S.rows.filter(r => r.loose > 0);
        let html = '';
        if (!open.length && !loose.length) html += `<div class="card"><div class="empty"><b>📦</b>אין כרגע סחורה בדרך.</div></div>`;
        for (const p of open) {
            const days = Math.floor((Date.now() - new Date(p.ordered_at)) / DAY);
            const eta = new Date(new Date(p.ordered_at).getTime() + lead * DAY);
            const late = Date.now() > eta.getTime();
            html += `<div class="card" data-po="${p.id}">
                <div class="po-head"><h3>הזמנה מ-${fmtD(p.ordered_at)}${p.supplier ? ` · ${esc(p.supplier)}` : ''}</h3>
                <span class="${late ? 'late' : 'muted'} small">${late ? `מאחרת: היה צפוי עד ${fmtD(eta)}` : `לפני ${days} ימים · צפוי עד ${fmtD(eta)}`}</span></div>
                <ul class="po-items">${(p.items || []).map(it => `<li><span>${esc(it.name)}${it.option && it.option !== 'דגם סטנדרטי' ? ` · ${esc(it.option)}` : ''}</span><b>× ${Number(it.qty)}</b></li>`).join('')}</ul>
                ${p.note ? `<p class="muted small">${esc(p.note)}</p>` : ''}
                <div class="acts" style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="primary" data-receive="${p.id}" style="flex:1">הכל הגיע ✓</button><button class="btn danger" data-cancel="${p.id}">ביטול ההזמנה</button></div>
            </div>`;
        }
        if (loose.length) {
            html += `<div class="card"><h2>עוד בדרך (מקבלות)</h2><p class="lead">כמויות שנכנסו ל"בדרך" מקבלות של הספק, בלי הזמנה מכאן.</p>
                ${loose.map(r => `<div class="row" data-id="${esc(r.id)}"><img src="${esc(r.img)}" alt="" loading="lazy" onerror="this.src='images/placeholder.svg'">
                    <div><div class="name">${title(r)}</div><div class="sub">${r.loose} בדרך</div></div>
                    <button class="btn sm" data-loose="${esc(r.id)}">הגיע ✓</button></div>`).join('')}</div>`;
        }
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
            <div class="extra fields">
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
            await busy(mo, async () => {
                const items = on.map(({ r, qty }) => ({ variant_id: r.id, name: r.name, option: r.v.option, qty, cost: r.cost }));
                const { error } = await db.rpc('po_create', { p_items: items, p_supplier: null, p_note: null });
                if (error) return fail(error, 'שמירת ההזמנה');
                S.qty.clear(); S.skip.clear(); S.extra.clear();
                toast('ההזמנה נשמרה. מחכים לה ב"בדרך"');
                await load();
            });
            return;
        }
        const rc = e.target.closest('[data-receive]');
        if (rc) {
            if (!confirm('כל הסחורה בהזמנה הזאת הגיעה? הכמויות יעברו למלאי.')) return;
            await busy(rc, async () => {
                const { error } = await db.rpc('po_receive', { p_id: Number(rc.dataset.receive) });
                if (error) return fail(error, 'קליטת הסחורה');
                toast('הסחורה נקלטה במלאי');
                await load();
            });
            return;
        }
        const cc = e.target.closest('[data-cancel]');
        if (cc) {
            if (!confirm('לבטל את ההזמנה? הכמויות יירדו מ"בדרך".')) return;
            await busy(cc, async () => {
                const { error } = await db.rpc('po_cancel', { p_id: Number(cc.dataset.cancel) });
                if (error) return fail(error, 'ביטול ההזמנה');
                toast('ההזמנה בוטלה');
                await load();
            });
            return;
        }
        const ls = e.target.closest('[data-loose]');
        if (ls) {
            const r = S.rows.find(x => x.id === ls.dataset.loose);
            if (!confirm(`${r.loose} יחידות של ${r.name} הגיעו?`)) return;
            await busy(ls, async () => {
                const { error } = await db.rpc('receive_incoming', { p_variant: r.id, p_qty: r.loose });
                if (error) return fail(error, 'קליטת הסחורה');
                toast('נקלט במלאי');
                await load();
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
        if (e.target.id === 'share-all' && S.share) S.share.all = e.target.checked;
    });

    // ---------- הגדרות ----------
    function openSettings() {
        $('#s-leadDays').value = S.set.leadDays;
        $('#s-orderDay').value = S.set.orderDay;
        $('#s-usdRate').value = S.set.usdRate;
        $('#s-autoKeepMin').value = S.set.autoKeepMin;
        $('#s-lead-measured').textContent = S.measuredLead ? `לפי ההזמנות שהגיעו זה לוקח בממוצע ${S.measuredLead} ימים, והמערכת משתמשת במספר הזה.` : 'אחרי שתסמן הזמנות שהגיעו, המערכת תחשב את זה לבד.';
        $('#settings').hidden = false;
    }
    $('#settings-form').addEventListener('submit', async e => {
        e.preventDefault();
        const v = {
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

    document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#app').hidden) load(); });
    readShare();
    boot().catch(err => { console.error(err); showLogin('לא הצלחנו להתחבר לשרת.'); });
})();
