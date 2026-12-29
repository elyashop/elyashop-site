/* Elyashop צ'אטים — מודעות שמובילות לווטסאפ: בוחרים מוצר, ה-AI כותב, רואים איך זה ייראה,
   ושומרים כתבנית. הבוט מזהה לקוח שהגיע מהמודעה (לפי ההודעה המוכנה) ועונה לפי מה שהיא הציעה.
   ומכאן גם יוצרים אותה במטא (מושהית). מפעילים אותה בניהול, תחת שיווק. */
(function () {
    'use strict';
    const I = () => window.ElyaInbox;
    const $ = (s, r = document) => r.querySelector(s);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = v => '₪' + (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL');
    const img = p => !p ? '' : /^https?:\/\//.test(p) ? p : '/' + String(p).replace(/^\//, '');
    const KEY = 'wa_ad_templates';
    const GOALS = [['launch', '✨ הכרת מוצר'], ['sale', '🏷️ מבצע'], ['trust', '🛠️ התקנה קלה'], ['shabbat', '🕯️ שבת']];
    const MAX_PRODUCTS = 3;

    const A = { list: [], products: null, view: 'list', draft: null, versions: [], busy: false, targets: null, publishing: false, media: null };

    const sheet = () => $('#ads-sheet');
    const card = () => $('#ads-sheet .sheet-card');
    function show(html, cls) { card().className = 'sheet-card ads ' + (cls || ''); card().innerHTML = html; sheet().hidden = false; }
    function close() { sheet().hidden = true; }
    const head = (t, back) => `<div class="sheet-head">${back ? `<button class="icon" data-ads-go="${back}" aria-label="חזרה">→</button>` : ''}<h2>${t}</h2><button class="icon" data-ads-close aria-label="סגירה">✕</button></div>`;

    async function invoke(body) {
        const { data, error } = await I().db.functions.invoke('wa-admin', { body });
        const msg = await I().fnError(error, data);
        if (msg) throw new Error(msg);
        return data;
    }

    // ---------- נתונים ----------
    async function loadProducts() {
        if (A.products) return A.products;
        const { data, error } = await I().db.from('products')
            .select('id,name,category,image_url,images,sort_order,product_variants(id,option,price,image_url,active,sort_order)')
            .eq('active', true).order('sort_order');
        if (error) throw error;
        A.products = (data || []).map(p => ({ ...p, vs: (p.product_variants || []).filter(v => v.active !== false) })).filter(p => p.vs.length);
        return A.products;
    }
    const byId = id => (A.products || []).find(p => String(p.id) === String(id));
    const picsOf = p => {
        const all = [p.image_url, ...(Array.isArray(p.images) ? p.images : []), ...p.vs.map(v => v.image_url)].filter(Boolean).map(img);
        return [...new Set(all)].slice(0, 8);
    };
    const fromPrice = p => Math.min(...p.vs.map(v => Number(v.price) || 0));

    async function loadList() {
        const { data, error } = await I().db.from('site_config').select('key,value').in('key', [KEY, 'settings']);
        if (error) throw error;
        const m = Object.fromEntries((data || []).map(r => [r.key, r.value]));
        A.wa = String((m.settings && m.settings.whatsapp) || '972796948073').replace(/\D/g, '');
        A.list = Array.isArray(m[KEY]?.list) ? m[KEY].list : [];
        return A.list;
    }
    // קורא את הרשימה העדכנית, משנה ושומר (כדי לא לדרוס שינוי ממכשיר אחר)
    async function saveList(fn) {
        const db = I().db;
        const { data, error } = await db.from('site_config').select('value').eq('key', KEY).maybeSingle();
        if (error) throw error;
        const list = fn(Array.isArray(data?.value?.list) ? data.value.list : []);
        const { error: e2 } = await db.from('site_config').upsert({ key: KEY, value: { list }, updated_at: new Date().toISOString() });
        if (e2) throw e2;
        A.list = list;
    }

    const waNumber = () => A.wa || '972796948073';
    const testLink = t => `https://wa.me/${waNumber()}?text=${encodeURIComponent(t.greeting || '')}`;

    // ---------- רשימת התבניות ----------
    async function openList() {
        A.view = 'list';
        show(`${head('מודעות לווטסאפ')}<p class="empty">טוען…</p>`);
        try { await Promise.all([loadList(), loadProducts()]); } catch (e) { show(`${head('מודעות לווטסאפ')}<p class="empty">הטעינה נכשלה</p>`); return; }
        if (A.view !== 'list') return;
        show(`${head('מודעות לווטסאפ')}
            <p class="muted small">מודעה בפייסבוק או באינסטגרם, שלחיצה עליה פותחת צ'אט איתכם בווטסאפ עם הודעה מוכנה. הבוט מזהה מאיזו מודעה הלקוח הגיע ועונה בהתאם.</p>
            <button class="primary wide" data-ads-new>+ מודעה חדשה</button>
            ${A.list.length ? `<h3 class="ads-h">התבניות שלי</h3><div class="ads-list">${A.list.map(t => {
                const p = byId((t.productIds || [])[0]);
                const pic = t.image || (p && picsOf(p)[0]) || '';
                return `<button class="ads-row" data-ads-edit="${esc(t.id)}">
                    ${pic ? `<img src="${esc(pic)}" alt="" loading="lazy">` : '<span class="noimg">📣</span>'}
                    <span class="ads-mid"><b>${esc(t.name || t.headline)}</b><small>${esc(t.headline || '')}</small></span><span class="chev">‹</span></button>`;
            }).join('')}</div>` : '<p class="empty small">עוד אין תבניות. מתחילים ב"מודעה חדשה".</p>'}
            <p class="muted small ads-meta">כמה שיחות והזמנות הביאה כל מודעה מופיע בכלים, ב"מאיזו מודעה הגיעו".</p>`);
    }

    // ---------- עריכה ----------
    function newDraft() {
        A.draft = { id: '', name: '', productIds: [], goal: 'launch', notes: '', headline: '', text: '', greeting: '', hint: '', image: '' };
        A.versions = []; A.media = null;
        A.view = 'edit';
        renderEdit();
    }
    function editDraft(id) {
        const t = A.list.find(x => String(x.id) === String(id));
        if (!t) return;
        A.draft = { goal: 'launch', notes: '', ...JSON.parse(JSON.stringify(t)) };
        A.versions = []; A.media = null;
        A.view = 'edit';
        renderEdit();
    }
    const hasCopy = d => d.headline && d.text && d.greeting;

    // ---------- יצירה במטא ----------
    async function meta(body) {
        const { data, error } = await I().db.functions.invoke('meta-ads', { body });
        const msg = await I().fnError(error, data);
        if (msg) throw new Error(msg + (data?.detail ? ` (מטא: ${data.detail})` : ''));
        return data;
    }
    async function loadTargets() {
        A.targets = 'loading';
        try { A.targets = ((await meta({ action: 'targets' })).adsets || []).filter(x => x.whatsapp); }
        catch (e) { A.targets = { error: e.message || 'לא הצלחתי לטעון את הקמפיינים ממטא' }; }
        if (A.view === 'edit') renderEdit();
    }
    function publishBox(d) {
        if (d.metaAdId) return `<p class="ads-done"><b>✓ המודעה נוצרה במטא.</b> מפעילים ועוצרים אותה <a href="admin#marketing" target="_blank" rel="noopener">בניהול, תחת שיווק ↗</a></p>`;
        const T = A.targets;
        if (T === null || T === 'loading') return '<p class="muted small">טוען את הקמפיינים ממטא…</p>';
        if (T.error) return `<p class="muted small">${esc(T.error)}</p><button class="ghost" data-ads-targets>לנסות שוב</button>`;
        if (!A.publishing && (!d.adsetId || (d.adsetId !== 'new' && !T.some(x => x.id === d.adsetId)))) d.adsetId = T.length ? T[0].id : 'new';
        const n = d.newCamp || (d.newCamp = { name: d.name || d.headline || '', budget: 10, ageMin: 25, ageMax: 65 });
        return `<label class="ads-lab">לאיזה קמפיין להכניס?<select class="shop-field" data-ads-adset>${T.map(x => `<option value="${esc(x.id)}" ${x.id === d.adsetId ? 'selected' : ''}>${esc(x.campaign)}${x.on ? '' : ' (מושהה)'}</option>`).join('')}<option value="new" ${d.adsetId === 'new' ? 'selected' : ''}>➕ קמפיין חדש לווטסאפ</option></select></label>
            ${d.adsetId === 'new' ? `<div class="ads-newcamp">
                <label class="ads-lab">שם הקמפיין<input class="shop-field" data-ads-nc="name" maxlength="100" value="${esc(n.name)}"></label>
                <div class="ads-nc-row"><label class="ads-lab">₪ ליום<input class="shop-field" type="number" min="5" max="5000" inputmode="numeric" data-ads-nc="budget" value="${esc(n.budget)}"></label>
                <label class="ads-lab">מגיל<input class="shop-field" type="number" min="18" max="65" inputmode="numeric" data-ads-nc="ageMin" value="${esc(n.ageMin)}"></label>
                <label class="ads-lab">עד גיל<input class="shop-field" type="number" min="18" max="65" inputmode="numeric" data-ads-nc="ageMax" value="${esc(n.ageMax)}"></label></div>
                ${window.ElyaAudience.html(n)}</div>` : ''}
            <button class="primary wide" data-ads-publish ${A.publishing || !(A.media || d.image) ? 'disabled' : ''}>${A.publishing ? esc(A.publishing) : '🚀 ליצור את המודעה במטא'}</button>
            <p class="muted small">המודעה נוצרת מושהית ולא עולה כסף עד שמפעילים אותה בניהול, תחת שיווק.</p>`;
    }
    async function publish() {
        const d = A.draft, fresh = d.adsetId === 'new', n = d.newCamp || {};
        if (fresh) {
            n.name = String(n.name || '').trim();
            if (!n.name) return I().toast('נותנים שם לקמפיין', true);
            if (!(Number(n.budget) >= 5 && Number(n.budget) <= 5000)) return I().toast('התקציב היומי צריך להיות בין 5 ל-5,000', true);
            if (!(Number(n.ageMin) >= 18 && Number(n.ageMax) <= 65 && Number(n.ageMin) <= Number(n.ageMax))) return I().toast('הגילים צריכים להיות בין 18 ל-65', true);
            if (n.end && n.end < window.ElyaAudience.today()) return I().toast('תאריך הסיום כבר עבר', true);
        }
        if (!confirm(fresh ? `ליצור קמפיין ווטסאפ חדש "${n.name}" (₪${n.budget} ליום, גילאי ${n.ageMin}-${n.ageMax}) ואת המודעה בתוכו?\n${window.ElyaAudience.summary(n)}\n\nהכול נוצר מושהה ולא עולה כסף עד שתפעיל.` : 'ליצור את המודעה במטא?\n\nהיא נוצרת מושהית ולא עולה כסף עד שתפעיל.')) return;
        const step = t => { A.publishing = t; if (A.view === 'edit') renderEdit(); };
        try {
            step('שומר…');
            if (!await save(null, true)) { A.publishing = false; renderEdit(); return; }
            step('מעלה את הקובץ…');
            const up = window.ElyaAdFile.upload;
            let m = A.media;
            if (!m) { const r = await fetch(d.image); if (!r.ok) throw new Error('לא הצלחתי לקרוא את התמונה'); const b = await r.blob(); m = { blob: b, ext: 'jpg', type: b.type || 'image/jpeg' }; }
            const isVideo = String(m.type).startsWith('video');
            const url = await up(m.blob, m.ext, m.type), thumb = isVideo ? await up(m.thumb, 'jpg', 'image/jpeg') : '';
            if (fresh) {
                step('יוצר קמפיין חדש…');
                const r = await meta({ action: 'campaign', goal: 'whatsapp', name: n.name, budget: Number(n.budget), ageMin: Number(n.ageMin), ageMax: Number(n.ageMax), ...window.ElyaAudience.fields(n) });
                if (r.endSaved === false) I().toast('הקמפיין נוצר, אבל תאריך הסיום לא נשמר. אפשר לקבוע אותו בניהול', true);
                d.adsetId = r.adsetId; delete d.newCamp; A.targets = null;
                await save(null, true);
            }
            step(isVideo ? 'מטא מעבדת את הסרטון… (עד דקה וחצי)' : 'יוצר במטא…');
            const r = await meta({ action: 'create', dest: 'whatsapp', adsetId: d.adsetId, name: d.name || d.headline, media: isVideo ? 'video' : 'image', url, thumb, message: d.text, headline: d.headline, greeting: d.greeting });
            d.metaAdId = r.adId;
            await save(null, true);
            I().toast('המודעה נוצרה במטא, מושהית');
        } catch (e) { I().toast(e.message || 'היצירה נכשלה', true); }
        A.publishing = false;
        if (A.view === 'edit') renderEdit();
    }

    function renderEdit() {
        const d = A.draft;
        const picked = d.productIds.map(byId).filter(Boolean);
        const pics = [...new Set(picked.flatMap(picsOf))];
        if (!d.image && pics.length) d.image = pics[0];
        show(`${head(d.id ? 'עריכת מודעה' : 'מודעה חדשה', 'list')}
            <h3 class="ads-h">1. על מה המודעה? <small>עד ${MAX_PRODUCTS} מוצרים</small></h3>
            <div class="ads-pick">${(A.products || []).map(p => {
                const on = d.productIds.includes(String(p.id)), pic = picsOf(p)[0];
                return `<button class="ads-prod ${on ? 'on' : ''}" data-ads-prod="${esc(p.id)}" aria-pressed="${on}">
                    ${pic ? `<img src="${esc(pic)}" alt="" loading="lazy">` : '<span class="noimg">🛍️</span>'}<i>${on ? '✓' : ''}</i>
                    <span>${esc(p.name)}</span><small>${p.vs.length > 1 ? 'מ-' : ''}${money(fromPrice(p))}</small></button>`;
            }).join('')}</div>
            <h3 class="ads-h">2. מה המטרה?</h3>
            <div class="chips ads-goals">${GOALS.map(([k, l]) => `<button data-ads-goal="${k}" class="${d.goal === k ? 'on' : ''}">${l}</button>`).join('')}</div>
            <textarea class="shop-field" id="ads-notes" rows="2" maxlength="400" placeholder="משהו שחשוב לך שיופיע? (לא חובה) למשל: מתאים לבית בלי קו אפס">${esc(d.notes)}</textarea>
            <button class="primary wide" data-ads-write ${picked.length ? '' : 'disabled'}>${A.busy ? 'כותב…' : hasCopy(d) ? '✨ כתוב לי גרסאות חדשות' : '✨ כתוב לי 3 גרסאות'}</button>
            ${A.versions.length ? `<div class="chips ads-vers">${A.versions.map((v, i) => `<button data-ads-ver="${i}" class="${v.headline === d.headline && v.text === d.text ? 'on' : ''}">גרסה ${i + 1}</button>`).join('')}</div>` : ''}
            ${hasCopy(d) ? `
            <h3 class="ads-h">3. איך זה ייראה</h3>
            ${preview(d, pics)}
            <h3 class="ads-h">4. אפשר לשנות</h3>
            <label class="ads-lab">שם התבנית (רק בשבילך)<input class="shop-field" data-ads-f="name" maxlength="40" value="${esc(d.name)}"></label>
            <label class="ads-lab">כותרת <small data-ads-n="headline">${d.headline.length}/40</small><input class="shop-field" data-ads-f="headline" maxlength="60" value="${esc(d.headline)}"></label>
            <label class="ads-lab">הטקסט של המודעה<textarea class="shop-field" data-ads-f="text" rows="3" maxlength="500">${esc(d.text)}</textarea></label>
            <label class="ads-lab">ההודעה המוכנה של הלקוח <small>ככה הבוט מזהה מאיזו מודעה הוא הגיע</small><input class="shop-field" data-ads-f="greeting" maxlength="120" value="${esc(d.greeting)}"></label>
            <label class="ads-lab">מה הבוט יגיד קודם<textarea class="shop-field" data-ads-f="hint" rows="2" maxlength="300">${esc(d.hint)}</textarea></label>
            ${pics.length > 1 ? `<div class="ads-lab">תמונה מהאתר</div><div class="ads-pics">${pics.map(u => `<button data-ads-pic="${esc(u)}" class="${u === d.image ? 'on' : ''}"><img src="${esc(u)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
            <label class="ghost ads-file">${A.media ? '🔄 להחליף קובץ' : '📤 תמונה או סרטון מהטלפון'}<input type="file" accept="${window.ElyaAdFile.accept}" data-ads-file></label>
            ${A.media ? '<button class="plain" data-ads-nofile>לחזור לתמונה מהאתר</button>' : ''}
            <h3 class="ads-h">5. יוצרים את המודעה במטא</h3>
            ${publishBox(d)}
            <div class="ads-actions">
                <button class="primary" data-ads-save>${d.id ? 'שמירת השינויים' : 'שמירה כתבנית'}</button>
                <button class="ghost" data-ads-copy>📋 העתקת הטקסטים</button>
                <a class="ghost btnlink" href="${esc(testLink(d))}" target="_blank" rel="noopener">🔗 לנסות את ההודעה בווטסאפ</a>
                <a class="ghost btnlink" href="https://adsmanager.facebook.com/" target="_blank" rel="noopener">📣 מנהל המודעות של Meta ↗</a>
                ${d.id ? '<button class="plain danger" data-ads-del>מחיקת התבנית</button>' : ''}
            </div>
            ` : ''}`, 'edit');
        if (hasCopy(d) && A.targets === null) loadTargets();
    }

    function preview(d, pics) {
        const pic = d.image || pics[0] || '';
        const lines = esc(d.text).replace(/\n/g, '<br>');
        return `<div class="ad-prev">
            <div class="ad-top"><span class="ad-logo"><img src="/images/logo.jpg" alt=""></span><span><b>Elyashop</b><small>ממומן · 🌐</small></span><span class="ad-dots">···</span></div>
            <p class="ad-text">${lines}</p>
            <div class="ad-img${A.media ? ' own' : ''}">${A.media ? (String(A.media.type).startsWith('video') ? `<video src="${esc(A.media.url)}" controls playsinline muted></video>` : `<img src="${esc(A.media.url)}" alt="">`) : pic ? `<img src="${esc(pic)}" alt="">` : '<span class="noimg">📷</span>'}</div>
            <div class="ad-bar"><span><small>WHATSAPP</small><b>${esc(d.headline)}</b></span><span class="ad-cta"><svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2z"/></svg>שליחת הודעה</span></div>
        </div>
        <div class="ad-chat">
            <small class="muted">כשלוחצים, נפתח ווטסאפ וזה מחכה בתיבת הכתיבה:</small>
            <div class="ad-bubble">${esc(d.greeting)}</div>
            ${d.hint ? `<small class="muted">והבוט יענה בכיוון של: ${esc(d.hint)}</small>` : ''}
        </div>`;
    }

    async function write(btn) {
        const d = A.draft;
        d.notes = ($('#ads-notes') || {}).value || '';
        A.busy = true; btn.disabled = true; btn.textContent = 'כותב…';
        try {
            const r = await invoke({ action: 'ad_draft', productIds: d.productIds, goal: d.goal, notes: d.notes });
            A.versions = r.items || [];
            if (A.versions[0]) useVersion(0);
        } catch (e) { I().toast(e.message || 'משהו השתבש', true); }
        A.busy = false;
        if (A.view === 'edit') renderEdit();
    }
    function useVersion(i) {
        const v = A.versions[i], d = A.draft;
        if (!v) return;
        d.headline = v.headline; d.text = v.text; d.greeting = v.greeting; d.hint = v.hint || '';
        if (!d.id || !d.name) d.name = v.name || v.headline;
    }

    async function save(btn, quiet) {
        const d = A.draft;
        if (!hasCopy(d)) { I().toast('חסרים כותרת, טקסט או הודעה מוכנה', true); return; }
        const g = d.greeting.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
        const clash = A.list.find(t => t.id !== d.id && String(t.greeting || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase() === g);
        if (clash) { I().toast(`להודעה המוכנה יש כבר תבנית: "${clash.name || clash.headline}". שנה אותה קצת כדי שהבוט ידע להבדיל`, true); return; }
        if (btn) btn.disabled = true;
        const now = new Date().toISOString();
        const t = { id: d.id || 'ad' + Date.now().toString(36), name: d.name || d.headline, productIds: d.productIds, goal: d.goal, notes: d.notes,
            headline: d.headline, text: d.text, greeting: d.greeting, hint: d.hint, image: d.image, adsetId: d.adsetId === 'new' ? '' : d.adsetId || '', metaAdId: d.metaAdId || '', created_at: d.created_at || now, updated_at: now };
        try {
            await saveList(list => d.id ? list.map(x => x.id === d.id ? t : x) : [t, ...list].slice(0, 40));
            if (quiet) { Object.assign(d, t, { adsetId: d.adsetId }); return true; }
            I().toast(d.id ? 'נשמר' : 'התבנית נשמרה. הבוט יזהה לקוחות שמגיעים ממנה');
            openList();
        } catch { I().toast('השמירה נכשלה', true); if (btn) btn.disabled = false; }
    }
    async function del() {
        const d = A.draft;
        if (!d.id || !confirm('למחוק את התבנית? הבוט כבר לא יזהה לקוחות שמגיעים ממנה.')) return;
        try { await saveList(list => list.filter(x => x.id !== d.id)); I().toast('נמחקה'); openList(); }
        catch { I().toast('המחיקה נכשלה', true); }
    }
    async function copyTexts() {
        const d = A.draft;
        const t = `כותרת:\n${d.headline}\n\nטקסט ראשי:\n${d.text}\n\nהודעה מוכנה בווטסאפ:\n${d.greeting}`;
        try { await navigator.clipboard.writeText(t); I().toast('הועתק. מדביקים במנהל המודעות'); }
        catch { I().toast('ההעתקה לא הצליחה בדפדפן הזה', true); }
    }

    // ---------- אירועים ----------
    function bind() {
        const sh = sheet();
        if (!sh || sh.dataset.bound) return;
        sh.dataset.bound = '1';
        sh.addEventListener('click', e => {
            const t = e.target;
            if (t === sh || t.closest('[data-ads-close]')) return close();
            const b = t.closest('button,a'); if (!b) return;
            const ds = b.dataset;
            if (ds.adsGo === 'list') openList();
            else if (ds.adsNew !== undefined) newDraft();
            else if (ds.adsEdit) editDraft(ds.adsEdit);
            else if (ds.adsProd) {
                const d = A.draft, id = String(ds.adsProd), i = d.productIds.indexOf(id);
                if (i >= 0) d.productIds.splice(i, 1);
                else if (d.productIds.length >= MAX_PRODUCTS) { I().toast(`עד ${MAX_PRODUCTS} מוצרים במודעה`, true); return; }
                else d.productIds.push(id);
                if (d.image && !d.productIds.map(byId).filter(Boolean).flatMap(picsOf).includes(d.image)) d.image = '';
                d.notes = ($('#ads-notes') || {}).value ?? d.notes;
                renderEdit();
            }
            else if (ds.adsGoal) { A.draft.goal = ds.adsGoal; A.draft.notes = ($('#ads-notes') || {}).value ?? A.draft.notes; renderEdit(); }
            else if (ds.adsWrite !== undefined) write(b);
            else if (ds.adsVer) { useVersion(Number(ds.adsVer)); renderEdit(); }
            else if (ds.adsPic) { A.draft.image = ds.adsPic; renderEdit(); }
            else if (ds.adsTargets !== undefined) { A.targets = null; renderEdit(); }
            else if (ds.adsPublish !== undefined) publish();
            else if (ds.adsNofile !== undefined) { A.media = null; renderEdit(); }
            else if (ds.adsSave !== undefined) save(b);
            else if (ds.adsCopy !== undefined) copyTexts();
            else if (ds.adsDel !== undefined) del();
        });
        sh.addEventListener('change', async e => {
            const d = A.draft; if (!d) return;
            if (e.target.matches('[data-ads-adset]')) { d.adsetId = e.target.value; renderEdit(); }
            else if (e.target.matches('[data-ads-file]') && e.target.files[0]) {
                try { const m = await window.ElyaAdFile.prepare(e.target.files[0]); if (A.draft === d) { A.media = m; renderEdit(); } }
                catch (err) { I().toast(err.message || 'לא הצלחתי לפתוח את הקובץ', true); }
            }
        });
        sh.addEventListener('input', e => {
            const nc = e.target.dataset && e.target.dataset.adsNc;
            if (nc && A.draft) { (A.draft.newCamp || (A.draft.newCamp = {}))[nc] = e.target.type === 'number' ? Number(e.target.value) : e.target.value; return; }
            const f = e.target.dataset && e.target.dataset.adsF;
            if (f && A.draft) {
                A.draft[f] = e.target.value;
                const n = $(`[data-ads-n="${f}"]`); if (n) n.textContent = `${e.target.value.length}/40`;
                const prev = $('.ad-prev'), chat = $('.ad-chat');
                if (prev && chat) {
                    const pics = [...new Set(A.draft.productIds.map(byId).filter(Boolean).flatMap(picsOf))];
                    const tmp = document.createElement('div'); tmp.innerHTML = preview(A.draft, pics);
                    prev.replaceWith(tmp.children[0]); chat.replaceWith(tmp.children[0]);
                }
                const link = $('.ads-actions a[href^="https://wa.me/"]'); if (link) link.href = testLink(A.draft);
            } else if (e.target.id === 'ads-notes' && A.draft) A.draft.notes = e.target.value;
        });
    }

    window.ElyaAds = { open() { bind(); openList(); } };
})();
