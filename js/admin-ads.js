/* Elyashop ניהול — מודעות לאתר (פייסבוק ואינסטגרם): בוחרים מוצרים ולאן הלחיצה מובילה, ה-AI כותב 3 גרסאות,
   רואים איך המודעה תיראה בפיד, ושומרים כתבנית. לכל תבנית יש קישור משלה, כך שבהזמנות רואים מאיזו מודעה הגיע הלקוח
   וכמה הזמנות וכסף הביאה כל מודעה. שום דבר לא מתפרסם מכאן: מעתיקים למנהל המודעות של Meta. */
(function () {
    'use strict';
    const SITE = 'https://www.elyashop.net';
    const KEY = 'site_ad_templates';
    const MAX_PRODUCTS = 3;
    const GOALS = [['launch', '✨ הכרת מוצר'], ['sale', '🏷️ מבצע'], ['trust', '🛠️ התקנה קלה'], ['shabbat', '🕯️ שבת']];
    const LANDINGS = [['product', 'לדף המוצר'], ['cart', 'לתשלום, עם המוצרים בסל'], ['home', 'לדף הבית']];
    const S = { list: [], products: null, stats: {}, view: 'list', draft: null, versions: [], busy: false, loaded: false };

    const A = () => window.ELYA_ADMIN;
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = v => '₪' + (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL');
    const img = p => !p ? '' : /^https?:\/\//.test(p) ? p : '/' + String(p).replace(/^\//, '');
    const fullImg = p => !p ? '' : /^https?:\/\//.test(p) ? p : SITE + '/' + String(p).replace(/^\//, '');
    const box = () => document.getElementById('sa-body');
    const toast = (m, bad) => A().toast(m, bad);

    async function invoke(body) {
        const { data, error } = await A().db.functions.invoke('wa-admin', { body });
        const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : data?.error;
        if (msg) throw new Error(msg);
        return data;
    }

    // ---------- נתונים ----------
    async function loadProducts() {
        if (S.products) return S.products;
        const { data, error } = await A().db.from('products')
            .select('id,name,image_url,images,sort_order,product_variants(id,option,price,image_url,active,sort_order)')
            .eq('active', true).order('sort_order');
        if (error) throw error;
        S.products = (data || []).map(p => ({ ...p, vs: (p.product_variants || []).filter(v => v.active !== false)
            .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)) })).filter(p => p.vs.length);
        return S.products;
    }
    const byId = id => (S.products || []).find(p => String(p.id) === String(id));
    const picsOf = p => [...new Set([p.image_url, ...(Array.isArray(p.images) ? p.images : []), ...p.vs.map(v => v.image_url)].filter(Boolean))].slice(0, 8);
    const fromPrice = p => Math.min(...p.vs.map(v => Number(v.price) || 0));

    async function loadList() {
        const { data, error } = await A().db.from('site_config').select('value').eq('key', KEY).maybeSingle();
        if (error) throw error;
        S.list = Array.isArray(data?.value?.list) ? data.value.list : [];
    }
    // הזמנות שהגיעו מכל מודעה (נשמר בהזמנה כ-meta.<מזהה המודעה>), בלי הזמנות שבוטלו
    async function loadStats() {
        const { data, error } = await A().db.from('orders').select('source,total,status').like('source', 'meta.ad_%').limit(2000);
        if (error) throw error;
        const st = {};
        for (const o of data || []) {
            if (o.status === 'cancelled') continue;
            const id = String(o.source).slice(5);
            const x = st[id] || (st[id] = { orders: 0, revenue: 0 });
            x.orders++; x.revenue += Number(o.total) || 0;
        }
        S.stats = st;
    }
    // קורא את הרשימה העדכנית, משנה ושומר (כדי לא לדרוס שינוי ממכשיר אחר)
    async function saveList(fn) {
        const db = A().db;
        const { data, error } = await db.from('site_config').select('value').eq('key', KEY).maybeSingle();
        if (error) throw error;
        const list = fn(Array.isArray(data?.value?.list) ? data.value.list : []);
        const { error: e2 } = await db.from('site_config').upsert({ key: KEY, value: { list }, updated_at: new Date().toISOString() });
        if (e2) throw e2;
        S.list = list;
    }

    // הקישור של המודעה: לאן מגיעים + סימון המודעה, כדי שההזמנה תדע מאיפה הלקוח בא
    function linkOf(d) {
        const ps = (d.productIds || []).map(byId).filter(Boolean);
        let path = '/';
        if (d.landing === 'product' && ps[0]) path = '/products/' + encodeURIComponent(ps[0].id) + '/';
        else if (d.landing === 'cart' && ps.length) path = '/checkout?add=' + ps.map(p => p.vs[0].id + ':1').join(',');
        const u = new URL(SITE + path);
        u.searchParams.set('utm_source', 'meta');
        u.searchParams.set('utm_medium', 'paid');
        u.searchParams.set('utm_campaign', d.id || 'ad_new');
        return u.toString().replace(/%3A/g, ':').replace(/%2C/g, ',');
    }
    const newId = () => 'ad_' + Date.now().toString(36);
    const hasCopy = d => d.headline && d.text;

    // ---------- רשימה ----------
    async function openList() {
        S.view = 'list';
        box().innerHTML = '<p class="muted">טוען…</p>';
        try { await Promise.all([loadList(), loadProducts(), loadStats().catch(() => {})]); }
        catch (e) { box().innerHTML = '<p class="muted">הטעינה נכשלה. נסה לרענן.</p>'; return; }
        if (S.view !== 'list') return;
        box().innerHTML = `
            <p class="muted small">מודעה בפייסבוק או באינסטגרם שמובילה לאתר. כל תבנית מקבלת קישור משלה, ובהזמנות רואים מאיזו מודעה הלקוח הגיע.</p>
            <button class="btn primary" type="button" data-sa-new>+ מודעה חדשה לאתר</button>
            ${S.list.length ? `<div class="sa-list">${S.list.map(t => {
                const p = byId((t.productIds || [])[0]);
                const pic = t.image || (p && picsOf(p)[0]) || '';
                const st = S.stats[t.id] || { orders: 0, revenue: 0 };
                return `<button type="button" class="sa-row" data-sa-edit="${esc(t.id)}">
                    ${pic ? `<img src="${esc(img(pic))}" alt="" loading="lazy">` : '<span class="sa-noimg">📣</span>'}
                    <span class="sa-mid"><b>${esc(t.name || t.headline)}</b><small>${esc(t.headline || '')}</small></span>
                    <span class="sa-stat"><b>${st.orders}</b><small>הזמנות${st.orders ? ' · ' + money(st.revenue) : ''}</small></span></button>`;
            }).join('')}</div>` : '<p class="muted small">עוד אין תבניות. מתחילים ב"מודעה חדשה לאתר".</p>'}`;
    }

    // ---------- עריכה ----------
    function newDraft() {
        S.draft = { id: '', name: '', productIds: [], goal: 'launch', notes: '', landing: 'product', headline: '', text: '', description: '', image: '' };
        S.versions = []; S.view = 'edit'; renderEdit();
    }
    function editDraft(id) {
        const t = S.list.find(x => String(x.id) === String(id));
        if (!t) return;
        S.draft = { goal: 'launch', notes: '', landing: 'product', description: '', ...JSON.parse(JSON.stringify(t)) };
        S.versions = []; S.view = 'edit'; renderEdit();
    }
    function keepNotes() { const n = document.getElementById('sa-notes'); if (n && S.draft) S.draft.notes = n.value; }

    function renderEdit() {
        const d = S.draft;
        const picked = d.productIds.map(byId).filter(Boolean);
        const pics = [...new Set(picked.flatMap(picsOf))];
        if (!d.image && pics.length) d.image = pics[0];
        const st = d.id && S.stats[d.id];
        box().innerHTML = `
            <div class="sa-top"><button type="button" class="btn small" data-sa-back>→ לכל המודעות</button>
                <b>${d.id ? 'עריכת מודעה' : 'מודעה חדשה'}</b>${st ? `<span class="badge">${st.orders} הזמנות · ${money(st.revenue)}</span>` : ''}</div>
            <h3 class="sa-h">1. על מה המודעה? <small>עד ${MAX_PRODUCTS} מוצרים</small></h3>
            <div class="sa-pick">${(S.products || []).map(p => {
                const on = d.productIds.includes(String(p.id)), pic = picsOf(p)[0];
                return `<button type="button" class="sa-prod ${on ? 'on' : ''}" data-sa-prod="${esc(p.id)}" aria-pressed="${on}">
                    ${pic ? `<img src="${esc(img(pic))}" alt="" loading="lazy">` : '<span class="sa-noimg">🛍️</span>'}<i>${on ? '✓' : ''}</i>
                    <span>${esc(p.name)}</span><small>${p.vs.length > 1 ? 'מ-' : ''}${money(fromPrice(p))}</small></button>`;
            }).join('')}</div>
            <h3 class="sa-h">2. מה המטרה?</h3>
            <div class="chips">${GOALS.map(([k, l]) => `<button type="button" data-sa-goal="${k}" class="${d.goal === k ? 'on' : ''}">${l}</button>`).join('')}</div>
            <h3 class="sa-h">3. לאן הלחיצה מובילה?</h3>
            <div class="chips">${LANDINGS.map(([k, l]) => `<button type="button" data-sa-land="${k}" class="${d.landing === k ? 'on' : ''}">${l}</button>`).join('')}</div>
            ${d.landing === 'product' && picked.length > 1 ? `<p class="muted small">הלחיצה תוביל לדף של "${esc(picked[0].name)}" (המוצר הראשון שבחרת).</p>` : ''}
            <textarea id="sa-notes" rows="2" maxlength="400" placeholder="משהו שחשוב לך שיופיע? (לא חובה) למשל: מבצע 10% עם הקוד WINTER10">${esc(d.notes)}</textarea>
            <button type="button" class="btn primary" data-sa-write ${picked.length ? '' : 'disabled'}>${S.busy ? 'כותב…' : hasCopy(d) ? '✨ כתוב לי גרסאות חדשות' : '✨ כתוב לי 3 גרסאות'}</button>
            ${S.versions.length ? `<div class="chips sa-vers">${S.versions.map((v, i) => `<button type="button" data-sa-ver="${i}" class="${v.headline === d.headline && v.text === d.text ? 'on' : ''}">גרסה ${i + 1}</button>`).join('')}</div>` : ''}
            ${hasCopy(d) ? `
            <div class="sa-grid">
                <div><h3 class="sa-h">4. איך זה ייראה בפיד</h3>${preview(d, pics)}
                    ${S.imageIdea ? `<p class="muted small">💡 רעיון לתמונה: ${esc(S.imageIdea)}</p>` : ''}</div>
                <div><h3 class="sa-h">5. אפשר לשנות</h3>
                    <label class="sa-lab">שם התבנית (רק בשבילך)<input data-sa-f="name" maxlength="40" value="${esc(d.name)}"></label>
                    <label class="sa-lab">הטקסט הראשי<textarea data-sa-f="text" rows="4" maxlength="500">${esc(d.text)}</textarea></label>
                    <label class="sa-lab">כותרת <small data-sa-n="headline">${d.headline.length}/40</small><input data-sa-f="headline" maxlength="60" value="${esc(d.headline)}"></label>
                    <label class="sa-lab">תיאור קצר מתחת לכותרת <small data-sa-n="description">${(d.description || '').length}/30</small><input data-sa-f="description" maxlength="60" value="${esc(d.description)}"></label>
                    ${pics.length > 1 ? `<div class="sa-lab">תמונה מהאתר</div><div class="sa-pics">${pics.map(u => `<button type="button" data-sa-pic="${esc(u)}" class="${u === d.image ? 'on' : ''}"><img src="${esc(img(u))}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
                </div>
            </div>
            <h3 class="sa-h">6. מעתיקים למנהל המודעות</h3>
            <div class="sa-copy">
                ${copyRow('הטקסט הראשי', 'text')}${copyRow('כותרת', 'headline')}${copyRow('תיאור', 'description')}
                <div class="sa-crow"><span>קישור</span><code>${esc(linkOf(d))}</code><button type="button" class="btn small" data-sa-cp="link">העתקה</button></div>
                <div class="sa-crow"><span>כפתור</span><code>לקנייה (Shop now)</code></div>
                ${d.image ? `<div class="sa-crow"><span>תמונה</span><code>מהאתר</code><a class="btn small" href="${esc(fullImg(d.image))}" target="_blank" rel="noopener" download>הורדה</a></div>` : ''}
            </div>
            ${d.id ? '' : '<p class="muted small">הקישור מקבל את הסימון הסופי שלו כשהמודעה נשמרת. כדאי לשמור לפני שמעתיקים אותו.</p>'}
            <div class="sa-actions">
                <button type="button" class="btn primary" data-sa-save>${d.id ? 'שמירת השינויים' : 'שמירה כתבנית'}</button>
                <button type="button" class="btn" data-sa-cp="all">📋 העתקת הכול</button>
                <a class="btn" href="${esc(linkOf(d))}" target="_blank" rel="noopener">🔗 לבדוק את הקישור</a>
                <a class="btn" href="https://adsmanager.facebook.com/" target="_blank" rel="noopener">📣 מנהל המודעות של Meta ↗</a>
                ${d.id ? '<button type="button" class="btn ghost danger" data-sa-del>מחיקת התבנית</button>' : ''}
            </div>
            <p class="muted small">שום דבר לא מתפרסם מכאן. במנהל המודעות בוחרים יעד "תנועה" או "מכירות", מדביקים את הטקסטים ואת הקישור, ומעלים את התמונה.</p>` : ''}`;
    }
    const copyRow = (label, f) => `<div class="sa-crow"><span>${label}</span><code>${esc(S.draft[f] || '')}</code><button type="button" class="btn small" data-sa-cp="${f}">העתקה</button></div>`;

    function preview(d, pics) {
        const pic = d.image || pics[0] || '';
        return `<div class="sa-prev">
            <div class="sa-ptop"><span class="sa-logo"><img src="/images/logo.jpg" alt=""></span><span><b>Elyashop</b><small>ממומן · 🌐</small></span><span class="sa-dots">···</span></div>
            <p class="sa-ptext">${esc(d.text).replace(/\n/g, '<br>')}</p>
            <div class="sa-pimg">${pic ? `<img src="${esc(img(pic))}" alt="">` : '<span class="sa-noimg">📷</span>'}</div>
            <div class="sa-pbar"><span><small>ELYASHOP.NET</small><b>${esc(d.headline)}</b>${d.description ? `<small class="sa-pdesc">${esc(d.description)}</small>` : ''}</span><span class="sa-cta">לקנייה</span></div>
        </div>`;
    }

    async function write(btn) {
        const d = S.draft;
        keepNotes();
        S.busy = true; btn.disabled = true; btn.textContent = 'כותב… (בערך 10–30 שניות)';
        try {
            const r = await invoke({ action: 'ad_draft', kind: 'site', productIds: d.productIds, goal: d.goal, notes: d.notes, landing: d.landing });
            S.versions = r.items || [];
            if (S.versions[0]) useVersion(0);
        } catch (e) { toast(e.message || 'משהו השתבש', true); }
        S.busy = false;
        if (S.view === 'edit') renderEdit();
    }
    function useVersion(i) {
        const v = S.versions[i], d = S.draft;
        if (!v) return;
        d.headline = v.headline; d.text = v.text; d.description = v.description || '';
        S.imageIdea = v.image || '';
        if (!d.id || !d.name) d.name = v.name || v.headline;
    }

    async function save(btn) {
        const d = S.draft;
        if (!hasCopy(d)) { toast('חסרים כותרת או טקסט', true); return; }
        btn.disabled = true;
        const now = new Date().toISOString();
        const t = { id: d.id || newId(), name: d.name || d.headline, productIds: d.productIds, goal: d.goal, notes: d.notes, landing: d.landing,
            headline: d.headline, text: d.text, description: d.description, image: d.image, created_at: d.created_at || now, updated_at: now };
        try {
            await saveList(list => d.id ? list.map(x => x.id === d.id ? t : x) : [t, ...list].slice(0, 60));
            S.draft = { ...d, ...t };
            toast(d.id ? 'נשמר' : 'התבנית נשמרה. עכשיו אפשר להעתיק את הקישור');
            renderEdit();
        } catch { toast('השמירה נכשלה', true); btn.disabled = false; }
    }
    async function del() {
        const d = S.draft;
        if (!d.id || !confirm('למחוק את התבנית? הזמנות שכבר הגיעו ממנה יישארו מסומנות.')) return;
        try { await saveList(list => list.filter(x => x.id !== d.id)); toast('נמחקה'); openList(); }
        catch { toast('המחיקה נכשלה', true); }
    }
    async function copy(what) {
        const d = S.draft;
        const t = what === 'link' ? linkOf(d)
            : what === 'all' ? `טקסט ראשי:\n${d.text}\n\nכותרת:\n${d.headline}\n\nתיאור:\n${d.description || ''}\n\nקישור:\n${linkOf(d)}\n\nכפתור: לקנייה (Shop now)`
            : (d[what] || '');
        try { await navigator.clipboard.writeText(t); toast('הועתק'); }
        catch { toast('ההעתקה לא הצליחה בדפדפן הזה', true); }
    }

    // ---------- אירועים ----------
    function bind() {
        const root = document.getElementById('sa-card');
        if (!root || root.dataset.bound) return;
        root.dataset.bound = '1';
        root.addEventListener('click', e => {
            const b = e.target.closest('button'); if (!b || !root.contains(b)) return;
            const ds = b.dataset;
            if (ds.saNew !== undefined) newDraft();
            else if (ds.saBack !== undefined) openList();
            else if (ds.saEdit) editDraft(ds.saEdit);
            else if (ds.saProd) {
                const d = S.draft, id = String(ds.saProd), i = d.productIds.indexOf(id);
                if (i >= 0) d.productIds.splice(i, 1);
                else if (d.productIds.length >= MAX_PRODUCTS) { toast(`עד ${MAX_PRODUCTS} מוצרים במודעה`, true); return; }
                else d.productIds.push(id);
                if (d.image && !d.productIds.map(byId).filter(Boolean).flatMap(picsOf).includes(d.image)) d.image = '';
                keepNotes(); renderEdit();
            }
            else if (ds.saGoal) { S.draft.goal = ds.saGoal; keepNotes(); renderEdit(); }
            else if (ds.saLand) { S.draft.landing = ds.saLand; keepNotes(); renderEdit(); }
            else if (ds.saWrite !== undefined) write(b);
            else if (ds.saVer) { useVersion(Number(ds.saVer)); keepNotes(); renderEdit(); }
            else if (ds.saPic) { S.draft.image = ds.saPic; keepNotes(); renderEdit(); }
            else if (ds.saSave !== undefined) { keepNotes(); save(b); }
            else if (ds.saCp) copy(ds.saCp);
            else if (ds.saDel !== undefined) del();
        });
        root.addEventListener('input', e => {
            const f = e.target.dataset && e.target.dataset.saF;
            if (!f || !S.draft) return;
            S.draft[f] = e.target.value;
            const n = root.querySelector(`[data-sa-n="${f}"]`); if (n) n.textContent = `${e.target.value.length}/${f === 'description' ? 30 : 40}`;
            const prev = root.querySelector('.sa-prev');
            if (prev) {
                const pics = [...new Set(S.draft.productIds.map(byId).filter(Boolean).flatMap(picsOf))];
                const tmp = document.createElement('div'); tmp.innerHTML = preview(S.draft, pics);
                prev.replaceWith(tmp.firstElementChild);
            }
            const code = root.querySelector(`[data-sa-cp="${f}"]`)?.previousElementSibling; if (code) code.textContent = e.target.value;
        });
    }

    document.addEventListener('elya:tab', e => {
        if (e.detail !== 'marketing') return;
        bind();
        if (!S.loaded) { S.loaded = true; openList(); }
    });
    window.ElyaSiteAds = { open() { bind(); openList(); } };
})();
