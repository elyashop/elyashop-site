/* Elyashop ניהול — מודעות לאתר (פייסבוק ואינסטגרם): בוחרים מוצרים ולאן הלחיצה מובילה, ה-AI כותב 3 גרסאות,
   רואים איך המודעה תיראה בפיד, ושומרים כתבנית. לכל תבנית יש קישור משלה, כך שבהזמנות רואים מאיזו מודעה הגיע הלקוח
   וכמה הזמנות וכסף הביאה כל מודעה. אפשר להכין מהמוצר פלייר או סרטון, להוסיף מבצע עם קוד הנחה,
   וליצור את המודעה במטא בלחיצה. היא נוצרת מושהית, ומתחילה לרוץ רק כשמפעילים אותה בלשונית "המודעות שלך במטא". */
(function () {
    'use strict';
    const SITE = 'https://www.elyashop.net';
    const KEY = 'site_ad_templates';
    const MAX_PRODUCTS = 3;
    const GOALS = [['launch', '✨ הכרת מוצר'], ['sale', '🏷️ מבצע'], ['trust', '🛠️ התקנה קלה'], ['shabbat', '🕯️ שבת']];
    const LANDINGS = [['product', 'לדף המוצר'], ['cart', 'לתשלום, עם המוצרים בסל'], ['home', 'לדף הבית']];
    const FORMATS = [['photo', '📷 תמונה מהאתר'], ['flyer', '🖼️ פלייר'], ['video', '🎬 סרטון קצר'], ['own', '📤 קובץ שלי']];
    const DISCOUNTS = [0, 10, 15, 20];
    const S = { list: [], products: null, stats: {}, view: 'list', draft: null, versions: [], busy: false, loaded: false,
        media: null, making: false, targets: null, publishing: false, settings: null };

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
            .select('id,name,image_url,images,features,sort_order,product_variants(id,option,price,image_url,active,sort_order)')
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
        const { data, error } = await A().db.from('orders').select('source,total,status').like('source', 'meta.%').limit(3000);
        if (error) throw error;
        // מודעה שנוצרה במטא מהניהול: ההזמנות מסומנות במספר המודעה במטא, ונספרות לתבנית שלה
        const byMeta = {};
        for (const t of S.list) if (t.metaAdId) byMeta[t.metaAdId] = t.id;
        const st = {};
        for (const o of data || []) {
            if (o.status === 'cancelled') continue;
            const raw = String(o.source).slice(5), id = byMeta[raw] || raw;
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
    const isVid = d => d.format === 'video' || (d.format === 'own' && String(S.media ? S.media.type : d.mediaType || '').startsWith('video'));
    const clearMedia = () => { if (S.draft.format !== 'own') S.media = null; };   // קובץ שהועלה לא תלוי במוצר או בקוד

    // ---------- רשימה ----------
    async function openList() {
        S.view = 'list';
        box().innerHTML = '<p class="muted">טוען…</p>';
        try { await Promise.all([loadList(), loadProducts()]); await loadStats().catch(() => {}); }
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
                    <span class="sa-mid"><b>${esc(t.name || t.headline)}</b><small>${t.metaAdId ? '✓ נוצרה במטא · ' : ''}${esc(t.headline || '')}</small></span>
                    <span class="sa-stat"><b>${st.orders}</b><small>הזמנות${st.orders ? ' · ' + money(st.revenue) : ''}</small></span></button>`;
            }).join('')}</div>` : '<p class="muted small">עוד אין תבניות. מתחילים ב"מודעה חדשה לאתר".</p>'}`;
    }

    // ---------- עריכה ----------
    function newDraft() {
        S.draft = { id: '', name: '', productIds: [], goal: 'launch', notes: '', landing: 'product', headline: '', text: '', description: '', image: '',
            format: 'flyer', discount: 0, code: '', adsetId: '' };
        S.versions = []; S.media = null; S.view = 'edit'; renderEdit();
    }
    function editDraft(id) {
        const t = S.list.find(x => String(x.id) === String(id));
        if (!t) return;
        S.draft = { goal: 'launch', notes: '', landing: 'product', description: '', format: 'photo', discount: 0, code: '', adsetId: '', ...JSON.parse(JSON.stringify(t)) };
        S.versions = []; S.media = t.mediaUrl ? { url: t.mediaUrl, type: t.mediaType || 'image/jpeg', saved: true } : null; S.view = 'edit'; renderEdit();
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
            <h3 class="sa-h">איזו מודעה?</h3>
            <div class="chips">${FORMATS.map(([k, l]) => `<button type="button" data-sa-fmt="${k}" class="${d.format === k ? 'on' : ''}">${l}</button>`).join('')}</div>
            <h3 class="sa-h">מבצע? <small>קוד ההנחה נוצר לבד בקופונים, ומופיע על המודעה ובטקסט</small></h3>
            <div class="chips">${DISCOUNTS.map(v => `<button type="button" data-sa-disc="${v}" class="${Number(d.discount || 0) === v ? 'on' : ''}">${v ? v + '% הנחה' : 'בלי הנחה'}</button>`).join('')}</div>
            ${d.discount ? `<label class="sa-lab">קוד ההנחה <small>אותיות באנגלית ומספרים, בתוקף 30 יום מיצירת המודעה במטא</small><input data-sa-code maxlength="20" value="${esc(d.code)}" ${d.couponMade ? 'disabled' : ''} style="text-transform:uppercase;direction:ltr"></label>` : ''}
            <textarea id="sa-notes" rows="2" maxlength="400" placeholder="משהו שחשוב לך שיופיע? (לא חובה) למשל: מבצע 10% עם הקוד WINTER10">${esc(d.notes)}</textarea>
            <button type="button" class="btn primary" data-sa-write ${picked.length ? '' : 'disabled'}>${S.busy ? 'כותב…' : hasCopy(d) ? '✨ כתוב לי גרסאות חדשות' : '✨ כתוב לי 3 גרסאות'}</button>
            ${S.versions.length ? `<div class="chips sa-vers">${S.versions.map((v, i) => `<button type="button" data-sa-ver="${i}" class="${v.headline === d.headline && v.text === d.text ? 'on' : ''}">גרסה ${i + 1}</button>`).join('')}</div>` : ''}
            ${hasCopy(d) ? `
            <div class="sa-grid">
                <div><h3 class="sa-h">4. איך זה ייראה בפיד</h3>${preview(d, pics)}
                    ${d.format === 'own' ? `<label class="btn small sa-file">${S.making ? 'מכין…' : S.media ? '🔄 להחליף קובץ' : '📤 לבחור תמונה או סרטון'}<input type="file" accept="${window.ElyaAdFile.accept}" data-sa-file ${S.making ? 'disabled' : ''}></label>
                    <p class="muted small">סרטון עד 50 מגה. הכי טוב ריבוע או לאורך.</p>` : d.format !== 'photo' ? `<button type="button" class="btn small" data-sa-make ${S.making ? 'disabled' : ''}>${S.making ? (d.format === 'video' ? 'מכין סרטון… (כ-10 שניות)' : 'מכין…') : S.media && !S.media.saved ? '🔄 להכין מחדש' : d.format === 'video' ? '🎬 להכין את הסרטון' : '🖼️ להכין את הפלייר'}</button>` : ''}
                    ${S.imageIdea ? `<p class="muted small">💡 רעיון לתמונה: ${esc(S.imageIdea)}</p>` : ''}</div>
                <div><h3 class="sa-h">5. אפשר לשנות</h3>
                    <label class="sa-lab">שם התבנית (רק בשבילך)<input data-sa-f="name" maxlength="40" value="${esc(d.name)}"></label>
                    ${isStore(d) && ['flyer', 'video'].includes(d.format) ? `<label class="sa-lab">כותרת על ה${d.format === 'video' ? 'סרטון' : 'פלייר'}, שורה 1<input data-sa-f="line1" maxlength="40" value="${esc(d.line1 || storeLines(d)[0])}"></label>
                    <label class="sa-lab">שורה 2<input data-sa-f="line2" maxlength="40" value="${esc(d.line2 || storeLines(d)[1])}"></label>` : ''}
                    <label class="sa-lab">הטקסט הראשי<textarea data-sa-f="text" rows="4" maxlength="500">${esc(d.text)}</textarea></label>
                    <label class="sa-lab">כותרת <small data-sa-n="headline">${d.headline.length}/40</small><input data-sa-f="headline" maxlength="60" value="${esc(d.headline)}"></label>
                    <label class="sa-lab">תיאור קצר מתחת לכותרת <small data-sa-n="description">${(d.description || '').length}/30</small><input data-sa-f="description" maxlength="60" value="${esc(d.description)}"></label>
                    ${pics.length > 1 && d.format !== 'own' ? `<div class="sa-lab">תמונה מהאתר</div><div class="sa-pics">${pics.map(u => `<button type="button" data-sa-pic="${esc(u)}" class="${u === d.image ? 'on' : ''}"><img src="${esc(img(u))}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
                </div>
            </div>
            <h3 class="sa-h">6. יוצרים את המודעה במטא</h3>
            ${publishBox(d)}
            <details class="sa-manual"><summary>או להעתיק ידנית למנהל המודעות</summary>
            <div class="sa-copy">
                ${copyRow('הטקסט הראשי', 'text')}${copyRow('כותרת', 'headline')}${copyRow('תיאור', 'description')}
                <div class="sa-crow"><span>קישור</span><code>${esc(linkOf(d))}</code><button type="button" class="btn small" data-sa-cp="link">העתקה</button></div>
                <div class="sa-crow"><span>כפתור</span><code>לקנייה (Shop now)</code></div>
                ${d.image ? `<div class="sa-crow"><span>תמונה</span><code>מהאתר</code><a class="btn small" href="${esc(fullImg(d.image))}" target="_blank" rel="noopener" download>הורדה</a></div>` : ''}
            </div>
            ${d.id ? '' : '<p class="muted small">הקישור מקבל את הסימון הסופי שלו כשהמודעה נשמרת. כדאי לשמור לפני שמעתיקים אותו.</p>'}
            </details>
            <div class="sa-actions">
                <button type="button" class="btn primary" data-sa-save>${d.id ? 'שמירת השינויים' : 'שמירה כתבנית'}</button>
                <button type="button" class="btn" data-sa-cp="all">📋 העתקת הכול</button>
                <a class="btn" href="${esc(linkOf(d))}" target="_blank" rel="noopener">🔗 לבדוק את הקישור</a>
                <a class="btn" href="https://adsmanager.facebook.com/" target="_blank" rel="noopener">📣 מנהל המודעות של Meta ↗</a>
                ${d.id ? '<button type="button" class="btn ghost danger" data-sa-del>מחיקת התבנית</button>' : ''}
            </div>
            ` : ''}`;
        if (hasCopy(d) && S.targets === null) loadTargets();
    }

    // ---------- יצירה במטא ----------
    async function loadTargets() {
        S.targets = 'loading';
        try {
            const { data, error } = await A().db.functions.invoke('meta-ads', { body: { action: 'targets' } });
            const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : data?.error;
            if (msg) throw new Error(msg);
            S.targets = (data.adsets || []).filter(x => !x.whatsapp);
        } catch (e) { S.targets = { error: e.message || 'לא הצלחתי לטעון את הקמפיינים ממטא' }; }
        if (S.view === 'edit') renderEdit();
    }
    function newCampBox(d) {
        const n = d.newCamp || (d.newCamp = { name: d.name || d.headline || '', goal: 'sales', budget: 20, ageMin: 25, ageMax: 65 });
        return `<div class="sa-newcamp">
            <label class="sa-lab">שם הקמפיין<input data-sa-nc="name" value="${esc(n.name)}" maxlength="100"></label>
            <label class="sa-lab">מה המטרה?<select data-sa-nc="goal"><option value="sales" ${n.goal === 'sales' ? 'selected' : ''}>מכירות באתר (מטא מחפשת מי שיקנה)</option><option value="traffic" ${n.goal === 'traffic' ? 'selected' : ''}>כניסות לאתר</option></select></label>
            <div class="sa-nc-row">
                <label class="sa-lab">תקציב ליום ₪<input data-sa-nc="budget" type="number" min="5" max="5000" step="1" value="${esc(n.budget)}" inputmode="numeric"></label>
                <label class="sa-lab">מגיל<input data-sa-nc="ageMin" type="number" min="18" max="65" value="${esc(n.ageMin)}" inputmode="numeric"></label>
                <label class="sa-lab">עד גיל<input data-sa-nc="ageMax" type="number" min="18" max="65" value="${esc(n.ageMax)}" inputmode="numeric"></label>
            </div>
            ${window.ElyaAudience.html(n)}
            <p class="muted small">הקמפיין נוצר מושהה, וגם אחרי שמפעילים אותו הוא לא יוציא יותר מ-₪${esc(n.budget)} ביום.</p>
        </div>`;
    }
    function publishBox(d) {
        if (d.metaAdId) {
            const fresh = d.format === 'photo' || !!(S.media && !S.media.saved);
            const can = d.format === 'photo' ? !!d.image : !!(S.media && (S.media.blob || S.media.saved));
            return `<div class="sa-done"><b>✓ המודעה נוצרה במטא.</b>
            <span class="small">מפעילים ומשהים אותה בלשונית "המודעות שלך במטא" למעלה. מספר המודעה: ${esc(d.metaAdId)}</span></div>
            <button type="button" class="btn primary" data-sa-replace ${S.publishing || !can ? 'disabled' : ''}>${S.publishing ? esc(S.publishing) : fresh ? '🔄 להחליף את התמונה והטקסט במודעה הקיימת' : '🔄 להחליף את הטקסט במודעה הקיימת'}</button>
            <p class="muted small">${fresh
                ? 'מה שכאן נכנס לאותה מודעה במטא, עם אותו מספר ואותן תוצאות. היא נשארת פועלת או מושהית כמו שהיא ובאותו תקציב, ומטא בודקת אותה שוב לפני שהשינוי מופיע.'
                : d.format === 'own' ? 'התמונה או הסרטון הנוכחיים נשארים. כדי להחליף גם אותם, בוחרים קובץ חדש למעלה, ליד התצוגה.'
                : 'התמונה הנוכחית נשארת. שינית את הכותרות על ה' + (d.format === 'video' ? 'סרטון' : 'פלייר') + '? קודם מכינים אותו מחדש (למעלה, ליד התצוגה), ואז גם התמונה מתחלפת.'}</p>`;
        }
        const T = S.targets;
        if (T === null || T === 'loading') return '<p class="muted small">טוען את הקמפיינים ממטא…</p>';
        if (T.error) return `<p class="muted small">${esc(T.error)}</p><button type="button" class="btn small" data-sa-targets>לנסות שוב</button>`;
        if (!S.publishing && (!d.adsetId || (d.adsetId !== 'new' && !T.some(x => x.id === d.adsetId)))) d.adsetId = T.length ? T[0].id : 'new';
        const ready = d.format === 'photo' ? !!d.image : !!(S.media && S.media.blob || S.media && S.media.saved);
        return `<label class="sa-lab">לאיזה קמפיין להכניס?<select data-sa-adset>${T.map(x => `<option value="${esc(x.id)}" ${x.id === d.adsetId ? 'selected' : ''}>${esc(x.campaign)} · ${esc(x.name)}${x.on ? '' : ' (מושהה)'}</option>`).join('')}<option value="new" ${d.adsetId === 'new' ? 'selected' : ''}>➕ קמפיין חדש</option></select></label>
            ${d.adsetId === 'new' ? newCampBox(d) : ''}
            <button type="button" class="btn primary" data-sa-publish ${S.publishing || !ready ? 'disabled' : ''}>${S.publishing ? esc(S.publishing) : '📣 ליצור את המודעה במטא'}</button>
            <p class="muted small">${ready ? 'המודעה נוצרת מושהית ולא עולה כסף עד שמפעילים אותה. התמונה או הסרטון, הקישור לאתר והסימון שמראה בהזמנות מאיזו מודעה הלקוח הגיע, נכנסים לבד.' : d.format === 'own' ? 'קודם בוחרים תמונה או סרטון (למעלה, ליד התצוגה).' : d.format === 'video' ? 'קודם מכינים את הסרטון (למעלה, ליד התצוגה).' : 'קודם מכינים את הפלייר (למעלה, ליד התצוגה).'}</p>`;
    }
    const newCode = pct => 'ELYA' + pct + Array.from(crypto.getRandomValues(new Uint8Array(3)), b => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 31]).join('');
    function studioOpts(d) {
        const p = byId(d.productIds[0]);
        if (!p) return null;
        const S2 = S.settings || {};
        const shipLine = `משלוח חינם מ-₪${S2.freeShippingFrom ?? 250} · אחריות ${S2.warranty || 'שנה'}`;
        const discount = d.discount ? { percent: Number(d.discount), code: d.code } : null;
        // מודעה לכל האתר: מובילה לדף הבית ויש בה יותר ממוצר אחד
        if (isStore(d)) {
            const ps = d.productIds.map(byId).filter(Boolean).slice(0, 3);
            const def = storeLines(d);
            return { products: ps.map(x => ({ name: x.name, pic: picsOf(x).find(u => !/-(hero|features)[-\w]*\.(jpe?g|png|webp)$/i.test(u)) || x.image_url })),
                product: { name: p.name, price: 0, pics: [] },
                line1: d.line1 || def[0], line2: d.line2 || def[1], tags: [], discount, shipLine };
        }
        const feats = (Array.isArray(p.features) ? p.features : []).map(f => String(f).split(/[,(]/)[0].trim()).filter(f => f && f.length <= 24);
        return {
            product: { name: p.name, price: fromPrice(p), from: p.vs.length > 1, pics: [...new Set([d.image, p.image_url, ...picsOf(p)].filter(u => u && !/-(hero|features)[-\w]*\.(jpe?g|png|webp)$/i.test(u)))] },
            line1: p.name, line2: d.discount ? `מבצע ${d.discount}% הנחה` : (d.headline && d.headline !== p.name ? d.headline : ''),
            tags: feats.slice(0, 3),
            discount: d.discount ? { percent: Number(d.discount), code: d.code } : null,
            shipLine: `משלוח חינם מ-₪${S2.freeShippingFrom ?? 250} · אחריות ${S2.warranty || 'שנה'}`,
        };
    }
    const isStore = d => d.landing === 'home' && (d.productIds || []).length > 1;
    const storeLines = d => [d.headline || 'הבית החכם שלך', d.discount ? `${d.discount}% הנחה על כל האתר` : 'בית חכם בקלות'];
    async function loadSettings() {
        if (S.settings) return;
        try { const { data } = await A().db.from('site_config').select('value').eq('key', 'settings').maybeSingle(); S.settings = data?.value || {}; }
        catch { S.settings = {}; }
    }
    async function make() {
        const d = S.draft;
        if (!window.ElyaAdStudio) { toast('הסטודיו לא נטען. רענן את הדף', true); return; }
        await loadSettings();
        const o = studioOpts(d);
        if (!o) { toast('בוחרים קודם מוצר', true); return; }
        S.making = true; renderEdit();
        try {
            S.media = d.format === 'video' ? await window.ElyaAdStudio.video(o) : await window.ElyaAdStudio.flyer(o);
        } catch (e) { toast(e.message || 'ההכנה נכשלה', true); }
        S.making = false;
        if (S.view === 'edit') renderEdit();
    }
    const upload = (...a) => window.ElyaAdFile.upload(...a);
    async function publish() {
        const d = S.draft;
        if (d.newCamp && d.adsetId === 'new' && d.newCamp.end && d.newCamp.end < window.ElyaAudience.today()) { toast('תאריך הסיום כבר עבר', true); return; }
        const T = Array.isArray(S.targets) ? S.targets : [];
        const fresh = d.adsetId === 'new', nc = d.newCamp || {};
        const set = fresh ? { campaign: nc.name } : T.find(x => x.id === d.adsetId);
        if (!set) { toast('בוחרים קמפיין', true); return; }
        if (fresh) {
            nc.name = String(nc.name || '').trim();
            if (!nc.name) { toast('נותנים שם לקמפיין', true); return; }
            if (!(Number(nc.budget) >= 5 && Number(nc.budget) <= 5000)) { toast('התקציב היומי צריך להיות בין 5 ל-5,000', true); return; }
            if (!(Number(nc.ageMin) >= 18 && Number(nc.ageMax) <= 65 && Number(nc.ageMin) <= Number(nc.ageMax))) { toast('הגילים צריכים להיות בין 18 ל-65', true); return; }
        }
        if (d.discount && !/^[A-Z0-9]{4,20}$/.test(d.code || '')) { toast('קוד ההנחה צריך 4 עד 20 אותיות באנגלית או מספרים', true); return; }
        if (!confirm(fresh
            ? `ליצור קמפיין חדש "${nc.name}" (${nc.goal === 'traffic' ? 'כניסות לאתר' : 'מכירות באתר'}, ₪${nc.budget} ליום, גילאי ${nc.ageMin}-${nc.ageMax}) ואת המודעה בתוכו?\n${window.ElyaAudience.summary(nc)}\n\nהכול ייווצר מושהה ולא יעלה כסף עד שתפעיל.${d.discount && !d.couponMade ? `\nקוד ההנחה ${d.code} (${d.discount}%) ייווצר בקופונים.` : ''}`
            : `ליצור את המודעה במטא, בקמפיין "${set.campaign}"?\n\nהיא תיווצר מושהית ולא תעלה כסף עד שתפעיל אותה.${d.discount && !d.couponMade ? `\nקוד ההנחה ${d.code} (${d.discount}%) ייווצר בקופונים.` : ''}`)) return;
        const step = t => { S.publishing = t; renderEdit(); };
        try {
            step('שומר…');
            if (!d.id) await save(null, true);
            if (d.discount && !d.couponMade) {
                step('יוצר קוד הנחה…');
                const end = new Date(); end.setDate(end.getDate() + 30); end.setHours(23, 59, 0, 0);
                let { error } = await A().db.from('coupons').insert({ code: d.code, kind: 'percent', amount: Number(d.discount), min_order: 0, max_uses: null, expires_at: end.toISOString(), active: true });
                if (error && error.code === '23505') { d.code = newCode(d.discount); throw new Error('הקוד כבר קיים. הכנתי קוד חדש, צריך להכין את המודעה מחדש.'); }
                if (error) throw new Error('יצירת קוד ההנחה נכשלה');
                d.couponMade = true;
                await save(null, true);
            }
            if (fresh) {
                step('יוצר קמפיין חדש…');
                const r = await A().db.functions.invoke('meta-ads', { body: { action: 'campaign', name: nc.name, goal: nc.goal, budget: Number(nc.budget), ageMin: Number(nc.ageMin), ageMax: Number(nc.ageMax), ...window.ElyaAudience.fields(nc) } });
                const m = r.error ? (await r.error.context?.json?.().catch(() => null))?.error || r.error.message : r.data?.error;
                if (m) throw new Error(m);
                if (r.data.endSaved === false) toast('הקמפיין נוצר, אבל תאריך הסיום לא נשמר. אפשר לקבוע אותו ברשימה למעלה', true);
                d.adsetId = r.data.adsetId; delete d.newCamp;
                await save(null, true);
                S.targets = null;
            }
            step('מעלה את המודעה…');
            let media = 'image', url, thumb = '';
            if (d.format === 'photo') {
                const r = await fetch(img(d.image)); if (!r.ok) throw new Error('לא הצלחתי לקרוא את התמונה');
                const b = await r.blob(); url = await upload(b, 'jpg', b.type || 'image/jpeg');
            } else if (S.media && S.media.saved) { url = d.mediaUrl; thumb = d.thumbUrl || ''; media = isVid(d) ? 'video' : 'image'; }
            else {
                url = await upload(S.media.blob, S.media.ext, S.media.type);
                if (isVid(d)) { media = 'video'; thumb = await upload(S.media.thumb, 'jpg', 'image/jpeg'); }
            }
            step(media === 'video' ? 'מטא מעבדת את הסרטון… (עד דקה וחצי)' : 'יוצר במטא…');
            const link = new URL(linkOf(d)); ['utm_source', 'utm_medium'].forEach(k => link.searchParams.delete(k));
            const { data, error } = await A().db.functions.invoke('meta-ads', { body: { action: 'create', adsetId: d.adsetId, name: d.name || d.headline, media, url, thumb,
                message: d.text, headline: d.headline, description: d.description || '', link: link.toString().replace(/%3A/g, ':').replace(/%2C/g, ',') } });
            const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : (data?.error ? data.error + (data.detail ? ` (מטא: ${data.detail})` : '') : '');
            if (msg) throw new Error(msg);
            d.metaAdId = data.adId; d.mediaUrl = url; d.thumbUrl = thumb; d.mediaType = media === 'video' ? 'video/mp4' : 'image/jpeg';
            await save(null, true);
            if (S.media) S.media = { url, type: d.mediaType, saved: true };
            toast('המודעה נוצרה במטא, מושהית. מפעילים אותה בלשונית למעלה');
            if (window.ElyaMetaAds) window.ElyaMetaAds.reload();
        } catch (e) { toast(e.message || 'היצירה נכשלה', true); }
        S.publishing = false;
        if (S.view === 'edit') renderEdit();
    }
    // תמונה וטקסט חדשים לתוך מודעה שכבר קיימת במטא. לא מפעיל ולא משהה אותה, ולא נוגע בתקציב.
    async function replaceAd() {
        const d = S.draft;
        if (!d.metaAdId) return;
        if (!hasCopy(d)) { toast('חסרים כותרת או טקסט', true); return; }
        const fresh = d.format === 'photo' || !!(S.media && !S.media.saved);
        if (!confirm(`להחליף ${fresh ? 'את התמונה והטקסט' : 'את הטקסט'} במודעה הקיימת במטא?\n\nזו אותה מודעה (${d.metaAdId}). היא נשארת פועלת או מושהית כמו שהיא עכשיו ובאותו תקציב. מטא תבדוק אותה שוב לפני שהשינוי יופיע.`)) return;
        const step = t => { S.publishing = t; renderEdit(); };
        try {
            step('שומר…');
            await save(null, true);
            step('מעלה את המודעה…');
            let media = isVid(d) ? 'video' : 'image', url, thumb = '';
            if (d.format === 'photo') {
                const r = await fetch(img(d.image)); if (!r.ok) throw new Error('לא הצלחתי לקרוא את התמונה');
                const b = await r.blob(); url = await upload(b, 'jpg', b.type || 'image/jpeg');
            } else if (S.media && S.media.saved) { url = d.mediaUrl; thumb = d.thumbUrl || ''; }
            else {
                url = await upload(S.media.blob, S.media.ext, S.media.type);
                if (media === 'video') thumb = await upload(S.media.thumb, 'jpg', 'image/jpeg');
            }
            if (!url) throw new Error('אין תמונה למודעה. מכינים את הפלייר קודם');
            step(media === 'video' ? 'מטא מעבדת את הסרטון… (עד דקה וחצי)' : 'מחליף במטא…');
            const link = new URL(linkOf(d)); ['utm_source', 'utm_medium'].forEach(k => link.searchParams.delete(k));
            const { data, error } = await A().db.functions.invoke('meta-ads', { body: { action: 'replace', adId: d.metaAdId, name: d.name || d.headline, media, url, thumb,
                message: d.text, headline: d.headline, description: d.description || '', link: link.toString().replace(/%3A/g, ':').replace(/%2C/g, ',') } });
            const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : (data?.error ? data.error + (data.detail ? ` (מטא: ${data.detail})` : '') : '');
            if (msg) throw new Error(msg);
            d.mediaUrl = url; d.thumbUrl = thumb; d.mediaType = media === 'video' ? 'video/mp4' : 'image/jpeg';
            await save(null, true);
            if (S.media) S.media = { url, type: d.mediaType, saved: true };
            toast('המודעה במטא עודכנה. מטא בודקת אותה שוב לפני שהשינוי מופיע');
            if (window.ElyaMetaAds) window.ElyaMetaAds.reload();
        } catch (e) { toast(e.message || 'ההחלפה נכשלה', true); }
        S.publishing = false;
        if (S.view === 'edit') renderEdit();
    }
    const copyRow = (label, f) => `<div class="sa-crow"><span>${label}</span><code>${esc(S.draft[f] || '')}</code><button type="button" class="btn small" data-sa-cp="${f}">העתקה</button></div>`;

    function preview(d, pics) {
        const pic = d.image || pics[0] || '';
        const m = d.format !== 'photo' && S.media;
        const visual = m ? (String(m.type).startsWith('video') ? `<video src="${esc(m.url)}" controls playsinline muted loop autoplay></video>` : `<img src="${esc(m.url)}" alt="">`) : null;
        return `<div class="sa-prev">
            <div class="sa-ptop"><span class="sa-logo"><img src="/images/logo.jpg" alt=""></span><span><b>Elyashop</b><small>ממומן · 🌐</small></span><span class="sa-dots">···</span></div>
            <p class="sa-ptext">${esc(d.text).replace(/\n/g, '<br>')}</p>
            <div class="sa-pimg${d.format === 'own' ? ' own' : ''}">${visual || (d.format !== 'photo' ? `<span class="sa-noimg sa-wait">${d.format === 'own' ? '📤 הקובץ שלך יופיע כאן' : d.format === 'video' ? '🎬 הסרטון יופיע כאן' : '🖼️ הפלייר יופיע כאן'}</span>` : pic ? `<img src="${esc(img(pic))}" alt="">` : '<span class="sa-noimg">📷</span>')}</div>
            <div class="sa-pbar"><span><small>ELYASHOP.NET</small><b>${esc(d.headline)}</b>${d.description ? `<small class="sa-pdesc">${esc(d.description)}</small>` : ''}</span><span class="sa-cta">לקנייה</span></div>
        </div>`;
    }

    async function write(btn) {
        const d = S.draft;
        keepNotes();
        S.busy = true; btn.disabled = true; btn.textContent = 'כותב… (בערך 10–30 שניות)';
        try {
            const notes = d.discount ? `מבצע: ${d.discount}% הנחה עם הקוד ${d.code}. ${d.notes || ''}`.trim() : d.notes;
            const r = await invoke({ action: 'ad_draft', kind: 'site', productIds: d.productIds, goal: d.discount ? 'sale' : d.goal, notes, landing: d.landing });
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

    async function save(btn, quiet) {
        const d = S.draft;
        if (!hasCopy(d)) { if (quiet) throw new Error('חסרים כותרת או טקסט'); toast('חסרים כותרת או טקסט', true); return; }
        if (btn) btn.disabled = true;
        const now = new Date().toISOString();
        const t = { id: d.id || newId(), name: d.name || d.headline, productIds: d.productIds, goal: d.goal, notes: d.notes, landing: d.landing,
            headline: d.headline, text: d.text, description: d.description, image: d.image, format: d.format, line1: d.line1 || '', line2: d.line2 || '', discount: d.discount || 0, code: d.code || '',
            couponMade: !!d.couponMade, adsetId: d.adsetId || '', metaAdId: d.metaAdId || '', mediaUrl: d.mediaUrl || '', thumbUrl: d.thumbUrl || '', mediaType: d.mediaType || '',
            created_at: d.created_at || now, updated_at: now };
        try {
            await saveList(list => d.id ? list.map(x => x.id === d.id ? t : x) : [t, ...list].slice(0, 60));
            S.draft = Object.assign(d, t);
            if (quiet) return;
            toast(d.id ? 'נשמר' : 'התבנית נשמרה');
            renderEdit();
        } catch (e) { if (quiet) throw new Error('השמירה נכשלה'); toast('השמירה נכשלה', true); if (btn) btn.disabled = false; }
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
                if (!d.metaAdId) clearMedia();
                keepNotes(); renderEdit();
            }
            else if (ds.saGoal) { S.draft.goal = ds.saGoal; keepNotes(); renderEdit(); }
            else if (ds.saLand) { S.draft.landing = ds.saLand; keepNotes(); renderEdit(); }
            else if (ds.saFmt) { if (S.draft.metaAdId) { toast('המודעה כבר נוצרה במטא. למודעה אחרת פותחים מודעה חדשה', true); return; } S.draft.format = ds.saFmt; S.media = null; keepNotes(); renderEdit(); }
            else if (ds.saDisc !== undefined) {
                const d = S.draft;
                if (d.metaAdId) { toast('המודעה כבר נוצרה במטא. למבצע אחר פותחים מודעה חדשה', true); return; }
                d.discount = Number(ds.saDisc); d.code = d.discount ? newCode(d.discount) : ''; d.couponMade = false; clearMedia(); keepNotes(); renderEdit();
            }
            else if (ds.saMake !== undefined) { keepNotes(); make(); }
            else if (ds.saTargets !== undefined) { S.targets = null; renderEdit(); }
            else if (ds.saPublish !== undefined) { keepNotes(); publish(); }
            else if (ds.saReplace !== undefined) { keepNotes(); replaceAd(); }
            else if (ds.saWrite !== undefined) write(b);
            else if (ds.saVer) { useVersion(Number(ds.saVer)); keepNotes(); renderEdit(); }
            else if (ds.saPic) { S.draft.image = ds.saPic; keepNotes(); renderEdit(); }
            else if (ds.saSave !== undefined) { keepNotes(); save(b); }
            else if (ds.saCp) copy(ds.saCp);
            else if (ds.saDel !== undefined) del();
        });
        root.addEventListener('change', async e => {
            if (e.target.matches('[data-sa-file]') && S.draft) {
                const file = e.target.files[0], d = S.draft; if (!file) return;
                keepNotes(); S.making = true; renderEdit();
                try { const m = await window.ElyaAdFile.prepare(file); if (S.draft === d) S.media = m; }
                catch (err) { toast(err.message || 'לא הצלחתי לפתוח את הקובץ', true); }
                S.making = false; if (S.view === 'edit' && S.draft === d) renderEdit();
                return;
            }
            if (e.target.matches('[data-sa-adset]') && S.draft) { S.draft.adsetId = e.target.value; renderEdit(); } if (e.target.matches('[data-sa-nc]') && S.draft) { const n = S.draft.newCamp || (S.draft.newCamp = {}); n[e.target.dataset.saNc] = e.target.type === 'number' ? Number(e.target.value) : e.target.value; if (e.target.dataset.saNc !== 'name') renderEdit(); } if (e.target.matches('[data-sa-code]') && S.draft) { keepNotes(); renderEdit(); } });
        root.addEventListener('input', e => {
            if (e.target.matches('[data-sa-code]') && S.draft && !S.draft.couponMade) {
                const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
                if (v !== e.target.value) e.target.value = v;
                S.draft.code = v; clearMedia();
                return;
            }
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
