/* Elyashop — הסוכן החכם באתר: עונה, ממליץ על מוצרים, מוסיף לסל, ונציג מהצוות יכול לענות כאן */
(function () {
    'use strict';
    const E = window.E;
    if (!E || window.__elyaChat) return;
    window.__elyaChat = true;
    if ((E.site_chat || {}).enabled === false) return;

    const cfg = window.ELYA_CONFIG || {};
    const API = cfg.SUPABASE_URL + '/functions/v1/site-chat';
    const KEY = 'elya-chat-v3';
    const TTL = 3 * 864e5;
    const SUGGEST = ['איזה מתג מתאים לי?', 'צריך קו אפס?', 'מה יש לדוד?', 'כמה עולה משלוח?'];
    const esc = E.esc;
    const BOT_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="4"/><path d="M12 8V4M9 14h.01M15 14h.01M2 13v3M22 13v3"/><circle cx="12" cy="3.5" r="1"/></svg>';

    function load() {
        try {
            const s = JSON.parse(localStorage.getItem(KEY));
            if (s && Date.now() - s.at < TTL) return s;
        } catch { /* ignore */ }
        const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
        let name = '';
        try { name = (JSON.parse(localStorage.getItem(KEY)) || {}).name || ''; } catch { /* ignore */ }
        return { id, name, at: Date.now(), msgs: [], open: false, lastId: 0, unread: 0, owner: false, tab: 'chat' };
    }
    const S = load();
    const save = () => { S.at = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* ignore */ } };
    let busy = false, timer = null, teaserTimer = null;

    const root = document.createElement('div');
    root.className = 'ec';
    root.innerHTML = `
        <div class="ec-teaser" hidden><button class="ec-teaser-x" type="button" aria-label="סגירה">✕</button><div class="ec-teaser-body"></div></div>
        <button class="ec-fab" type="button" aria-label="הסוכן החכם של Elyashop" aria-expanded="false">
            <span class="ec-fab-ico">${BOT_ICON}</span>
            <span class="ec-fab-label"><b>נסו את הסוכן החכם שלנו</b><small>עונה מיד · ממליץ · מוסיף לסל</small></span>
            <b class="ec-badge" hidden></b>
        </button>
        <section class="ec-panel" role="dialog" aria-label="הסוכן החכם של Elyashop" hidden>
            <header class="ec-head">
                <span class="ec-ava">${BOT_ICON}</span>
                <div><b>הסוכן החכם של Elyashop</b><small class="ec-sub">מחובר · עונה מיד</small></div>
                <button class="ec-x" type="button" aria-label="סגירה">✕</button>
            </header>
            <nav class="ec-tabs" role="tablist">
                <button type="button" data-tab="chat" role="tab">💬 צ'אט</button>
                <button type="button" data-tab="shop" role="tab">🛍️ מוצרים</button>
            </nav>
            <div class="ec-gate" hidden>
                <div class="ec-gate-ico">${BOT_ICON}</div>
                <h3>היי! 👋 נעים להכיר</h3>
                <p>אני הסוכן החכם של Elyashop. איך קוראים לך?</p>
                <form class="ec-gate-form">
                    <input type="text" maxlength="40" placeholder="השם שלך" autocomplete="given-name" aria-label="השם שלך" required>
                    <button class="ec-btn">בואו נתחיל ←</button>
                </form>
            </div>
            <div class="ec-chat">
                <div class="ec-msgs" aria-live="polite"></div>
                <div class="ec-save" hidden></div>
                <div class="ec-sugg"></div>
                <form class="ec-form">
                    <textarea rows="1" maxlength="800" placeholder="כתבו כאן…" aria-label="הודעה"></textarea>
                    <button class="ec-send" aria-label="שליחה"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.6 3.4 3.2 10.9a1 1 0 0 0 0 1.8l17.4 7.5a1 1 0 0 0 1.4-1.2L19.5 12 22 4.6a1 1 0 0 0-1.4-1.2z"/></svg></button>
                </form>
            </div>
            <div class="ec-shop" hidden></div>
            <p class="ec-foot">מעדיפים לדבר עם אדם? <a href="${esc(E.waLink('היי, יש לי שאלה'))}" target="_blank" rel="noopener">כתבו לנו בוואטסאפ</a> · אל תשתפו כאן פרטי אשראי</p>
        </section>`;
    document.body.appendChild(root);

    const $ = s => root.querySelector(s);
    const panel = $('.ec-panel'), fab = $('.ec-fab'), box = $('.ec-msgs'), ta = $('.ec-form textarea');

    // ---------- כרטיסי מוצר ----------
    const productById = id => (E.products || []).find(p => p.id === id);
    const imgOf = p => p.image_url || p.variants[0]?.image_url || (Array.isArray(p.images) && p.images[0]) || E.NO_IMG;
    function card(p) {
        const prices = p.variants.map(v => v.price);
        const min = Math.min(...prices), range = min !== Math.max(...prices);
        const opts = p.variants.length > 1
            ? `<div class="ec-opts" hidden>${p.variants.map(v => `<button type="button" data-add="${esc(v.id)}">${esc(v.option)} · ${E.money(v.price)}</button>`).join('')}</div>` : '';
        return `<div class="ec-card">
            <a href="${E.productUrl(p.id)}" class="ec-card-img"><img src="${esc(imgOf(p))}" alt="" loading="lazy" ${E.IMG_ERR}></a>
            <div class="ec-card-body">
                <a href="${E.productUrl(p.id)}" class="ec-card-name">${esc(p.name)}</a>
                <span class="ec-card-price">${range ? '<small>החל מ-</small>' : ''}${E.money(min)}</span>
                <div class="ec-card-btns">
                    ${p.variants.length > 1 ? '<button type="button" class="ec-btn sm" data-pick>הוספה לסל</button>' : `<button type="button" class="ec-btn sm" data-add="${esc(p.variants[0].id)}">הוספה לסל</button>`}
                    <a class="ec-btn sm ghost" href="${E.productUrl(p.id)}">לדף המוצר</a>
                </div>
                ${opts}
            </div>
        </div>`;
    }
    const cards = ids => {
        const list = (ids || []).map(productById).filter(Boolean);
        return list.length ? `<div class="ec-cards">${list.map(card).join('')}</div>` : '';
    };
    root.addEventListener('click', e => {
        const pick = e.target.closest('[data-pick]');
        if (pick) { const o = pick.closest('.ec-card').querySelector('.ec-opts'); if (o) o.hidden = !o.hidden; return; }
        const add = e.target.closest('[data-add]');
        if (add) {
            const f = E.findVariant(add.dataset.add);
            if (!f) return;
            E.addToCart(f.p, f.v, 1);
            add.textContent = '✓ נוסף';
            add.classList.add('done');
            E.track && E.track('chat_card_add', {});
        }
    });

    function renderShop() {
        const groups = (E.CATEGORIES || []).map(c => ({ c, items: (E.products || []).filter(p => p.category === c.id) })).filter(g => g.items.length);
        const other = (E.products || []).filter(p => !(E.CATEGORIES || []).some(c => c.id === p.category));
        $('.ec-shop').innerHTML = groups.map(g => `<h4>${esc(g.c.name)}</h4><div class="ec-cards grid">${g.items.map(card).join('')}</div>`).join('')
            + (other.length ? `<h4>עוד</h4><div class="ec-cards grid">${other.map(card).join('')}</div>` : '')
            + `<p class="ec-shop-help">לא בטוחים מה מתאים? <button type="button" class="ec-linkbtn" data-tab="chat">שאלו את הסוכן</button></p>`;
    }

    // ---------- השארת מספר: שמירת הסל, בדיקת התאמה ----------
    const OFFERS = {
        save: { t: '📱 לשמור לך את הסל?', s: 'השאירו מספר, ואם משהו ייתקע בהזמנה נחזור אליכם.', b: 'שמור לי את הסל' },
        fit: { t: '🔎 בדיקת התאמה חינם', s: 'השאירו מספר, ונציג יבדוק שהמוצר מתאים לבית שלכם לפני שמזמינים.', b: 'בדקו לי התאמה', note: 'מה יש לכם היום בקיר? (לא חובה)' },
    };
    const CONSENT = 'נשתמש במספר רק כדי לחזור אליכם בנושא הזה. בלי פרסומות.';
    const offerForm = (kind, where) => {
        const o = OFFERS[kind];
        return `<form class="ec-offer" data-offer="${kind}" data-where="${where}">
            <b>${o.t}</b><span>${o.s}</span>
            ${o.note ? `<input type="text" name="note" maxlength="200" placeholder="${esc(o.note)}">` : ''}
            <div class="ec-offer-row"><input type="tel" name="phone" inputmode="tel" autocomplete="tel" placeholder="מספר טלפון" aria-label="מספר טלפון" required><button class="ec-btn sm">${o.b}</button></div>
            <small>${CONSENT}</small><em class="ec-offer-err" hidden>המספר לא נראה תקין. נסו שוב.</em>
        </form>`;
    };
    // כפתור קטן בצד, מעל תיבת הכתיבה: "נשמור לך את הסל?". לחיצה פותחת שדה למספר.
    let saveOpen = false;
    function renderSave() {
        const el = $('.ec-save');
        const show = !S.contact && E.cartCount && E.cartCount() > 0;
        el.hidden = !show;
        if (!show) { el.innerHTML = ''; saveOpen = false; return; }
        if (saveOpen && el.querySelector('form')) return; // לא לאפס מספר שבאמצע הקלדה
        el.innerHTML = saveOpen
            ? offerForm('save', 'pill').replace(/<b>.*?<\/b><span>.*?<\/span>/s, '<button type="button" class="ec-save-x" aria-label="סגירה">✕</button><b>📱 נשמור לך את הסל</b><span>אם משהו ייתקע בהזמנה נחזור אליכם.</span>')
            : '<button type="button" class="ec-pill" data-save-open>📱 נשמור לך את הסל?</button>';
    }
    root.addEventListener('click', e => {
        if (e.target.closest('[data-save-open]')) {
            saveOpen = true; renderSave();
            const i = $('.ec-save input[name=phone]'); if (i) i.focus({ preventScroll: true });
            E.track && E.track('chat_save_open', {});
        } else if (e.target.closest('.ec-save-x')) { saveOpen = false; renderSave(); }
    });
    document.addEventListener('cart:change', () => renderSave());

    async function submitOffer(form) {
        const raw = form.phone.value.replace(/\D/g, '');
        const ph = raw.startsWith('972') ? '0' + raw.slice(3) : raw;
        const err = form.querySelector('.ec-offer-err');
        if (!/^0\d{8,9}$/.test(ph)) { err.hidden = false; form.phone.focus(); return; }
        err.hidden = true;
        const btn = form.querySelector('button');
        btn.disabled = true; btn.textContent = 'שולח…';
        try {
            if (E.loadCart) E.loadCart();
            const cart = (E.cart || []).slice(0, 30).map(i => ({ variant_id: i.variant_id, qty: i.qty }));
            const j = await api({ action: 'contact', kind: form.dataset.offer, phone: ph, note: form.note ? form.note.value : '', name: S.name, page: location.pathname, cart });
            if (!j.messages) throw new Error();
            S.contact = form.dataset.offer;
            addMsgs(j.messages);
            save();
            E.track && E.track('chat_phone_left', { kind: form.dataset.offer, where: form.dataset.where });
            if (form.dataset.where === 'exit') {
                $('.ec-teaser-body').innerHTML = '<b>✓ תודה! הסל שמור</b><span>אם משהו ייתקע בהזמנה נחזור אליכם.</span>';
                clearTimeout(teaserTimer); teaserTimer = setTimeout(hideTeaser, 5000);
            }
            render(false);
        } catch {
            btn.disabled = false; btn.textContent = OFFERS[form.dataset.offer].b;
            err.textContent = 'משהו השתבש. נסו שוב בעוד רגע.'; err.hidden = false;
        }
    }
    root.addEventListener('submit', e => {
        const f = e.target.closest('.ec-offer');
        if (f) { e.preventDefault(); submitOffer(f); }
    });

    // ---------- צ'אט ----------
    function linkify(t) {
        return esc(t).replace(/https?:\/\/[^\s<]+[^\s<.,!?)]/g, u => {
            const own = /^https?:\/\/(www\.)?elyashop\.net/i.test(u);
            const label = own
                ? (u.includes('/checkout') ? '🛒 לסל ולתשלום' : u.includes('/products/') ? '🔗 לעמוד המוצר' : u.includes('/track') ? '📦 מעקב הזמנה' : '🔗 לאתר')
                : u.includes('wa.me') ? '💬 לוואטסאפ' : u;
            return `<a href="${u}"${own ? ' class="ec-link"' : ' target="_blank" rel="noopener"'}>${label}</a>`;
        }).replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
    }
    function render(typing) {
        const hello = `היי${S.name ? ' ' + S.name : ''}! 👋 אני הסוכן החכם של Elyashop. אפשר לשאול אותי על מוצרים, התאמה לבית, מחירים ומשלוחים — ואני גם יכול להוסיף לסל בשבילך.`;
        box.innerHTML = `<div class="ec-m bot"><div>${esc(hello)}</div></div>`
            + S.msgs.map(m => `<div class="ec-m ${m.from}">${m.from === 'owner' ? '<span class="ec-by">נציג Elyashop</span>' : ''}<div>${m.from === 'me' ? esc(m.text) : linkify(m.text)}</div>${cards(m.show)}${m.note ? `<small class="ec-note">${esc(m.note)}</small>` : ''}${m.offer === 'fit' && !S.contact ? offerForm('fit', 'chat') : ''}</div>`).join('')
            + (typing ? '<div class="ec-m bot"><div class="ec-dots"><i></i><i></i><i></i></div></div>' : '');
        box.scrollTop = box.scrollHeight;
        renderSave();
        $('.ec-sugg').innerHTML = S.msgs.length ? '' : SUGGEST.map(s => `<button type="button">${esc(s)}</button>`).join('');
        $('.ec-sub').textContent = S.owner ? 'נציג מהצוות בשיחה' : 'מחובר · עונה מיד';
        const badge = $('.ec-badge');
        badge.hidden = !S.unread || S.open;
        badge.textContent = S.unread;
    }
    function view() {
        const gated = !S.name && !S.anon;
        $('.ec-gate').hidden = !gated;
        $('.ec-tabs').hidden = gated;
        $('.ec-chat').hidden = gated || S.tab !== 'chat';
        $('.ec-shop').hidden = gated || S.tab !== 'shop';
        root.querySelectorAll('.ec-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
        if (!gated && S.tab === 'shop') renderShop();
        if (!gated && S.tab === 'chat') render();
    }
    function setOpen(open) {
        S.open = open;
        if (open) { S.unread = 0; hideTeaser(); }
        save();
        panel.hidden = !open;
        root.classList.toggle('open', open);
        document.body.classList.toggle('ec-open', open);
        fab.setAttribute('aria-expanded', String(open));
        view(); render();
        if (open) {
            setTimeout(() => (S.name || S.anon ? (S.tab === 'chat' && ta) : $('.ec-gate input')).focus?.({ preventScroll: true }), 60);
            E.track && E.track('chat_open', {});
        }
        document.title = document.title.replace(/^\(\d+\) /, '');
        schedule();
    }
    fab.addEventListener('click', () => setOpen(!S.open));
    $('.ec-x').addEventListener('click', () => setOpen(false));
    root.addEventListener('click', e => {
        const t = e.target.closest('[data-tab]');
        if (t && root.contains(t)) { S.tab = t.dataset.tab; save(); view(); }
    });
    $('.ec-gate-form').addEventListener('submit', e => {
        e.preventDefault();
        const v = $('.ec-gate input').value.replace(/[<>]/g, '').trim().slice(0, 40);
        if (v.length < 2) { $('.ec-gate input').focus(); return; }
        S.name = v; save(); view();
        setTimeout(() => ta.focus({ preventScroll: true }), 50);
    });
    $('.ec-sugg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) send(b.textContent); });
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 110) + 'px'; });
    // Enter = שורה חדשה. שולחים רק בכפתור השליחה.
    $('.ec-form').addEventListener('submit', e => { e.preventDefault(); send(ta.value); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.open) setOpen(false); });

    // קישור ישיר לסוכן (למשל מה-QR בכרטיס שבחבילה): ?chat=1 או #chat
    try {
        const u = new URL(location.href);
        if (u.searchParams.has('chat') || u.hash === '#chat') {
            S.tab = 'chat';
            setTimeout(() => setOpen(true), 400);
            E.track && E.track('chat_deeplink', { src: u.searchParams.get('src') || '' });
        }
    } catch (e) { /* בלי פתיחה אוטומטית */ }

    // כל כפתור באתר עם data-open-chat פותח את הסוכן (למשל הכפתור בכותרת)
    document.addEventListener('click', e => {
        const b = e.target.closest('[data-open-chat]');
        if (!b || root.contains(b)) return;
        e.preventDefault();
        S.tab = 'chat';
        setOpen(true);
        const pre = b.dataset.chatText;
        if (pre && ta && !ta.value.trim()) { ta.value = pre; ta.dispatchEvent(new Event('input')); }
    });

    function addMsgs(list) {
        let fresh = 0, ownerText = '';
        for (const m of list || []) {
            if (m.id && S.msgs.some(x => x.id === m.id)) continue;
            if (m.from === 'owner') { S.owner = true; ownerText = m.text; }
            S.msgs.push({ id: m.id || 0, from: m.from, text: m.text, show: m.show && m.show.length ? m.show : undefined, offer: m.offer || undefined });
            if (m.id) S.lastId = Math.max(S.lastId, m.id);
            if (m.from !== 'me') fresh++;
        }
        S.msgs = S.msgs.slice(-60);
        return { fresh, ownerText };
    }
    function applyCart(items) {
        const added = [];
        for (const it of items || []) {
            const f = E.findVariant && E.findVariant(it.variant_id);
            if (!f) continue;
            E.addToCart(f.p, f.v, it.qty || 1);
            added.push(`${f.p.name} (${f.v.option})${it.qty > 1 ? ' ×' + it.qty : ''}`);
        }
        return added;
    }
    async function api(body, ms) {
        // ms: give up on the request after this long (a visitor won't wait much more than half a minute).
        const ctl = ms && window.AbortController ? new AbortController() : null;
        const kill = ctl ? setTimeout(() => ctl.abort(), ms) : 0;
        try {
            const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_KEY }, body: JSON.stringify({ session: S.id, ...body }), ...(ctl ? { signal: ctl.signal } : {}) });
            return await res.json();
        } finally { clearTimeout(kill); }
    }
    async function send(text) {
        text = String(text || '').trim();
        if (!text || busy || !(S.name || S.anon)) return;
        busy = true; $('.ec-send').disabled = true;
        const temp = { id: 0, from: 'me', text };
        S.msgs.push(temp); save();
        ta.value = ''; ta.style.height = 'auto';
        render(!S.owner);
        // The answer is taking a while: say so, and keep the typing dots going.
        const hold = { id: 0, from: 'bot', text: 'רגע, אני בודק לך 🙂' };
        const holdTimer = setTimeout(() => { if (busy && !S.owner) { S.msgs.push(hold); render(true); } }, 8000);
        const dropHold = () => { clearTimeout(holdTimer); const i = S.msgs.indexOf(hold); if (i >= 0) S.msgs.splice(i, 1); };
        try {
            if (E.loadCart) E.loadCart();
            const cart = (E.cart || []).slice(0, 30).map(i => ({ variant_id: i.variant_id, qty: i.qty }));
            let j;
            try {
                j = await api({ action: 'send', text, name: S.name, page: location.pathname, cart, canRetry: true }, 26000);
            } catch (err) {
                // No answer within 26 seconds: the message may already be saved, so ask the server to answer it once more.
                j = { messages: [], retry: true };
            }
            S.msgs.splice(S.msgs.indexOf(temp), 1);
            addMsgs(j.messages);
            if (!j.messages?.length) S.msgs.push(temp);
            if (j.retry) {
                if (!S.msgs.includes(hold)) { clearTimeout(holdTimer); S.msgs.push(hold); }
                render(true);
                let r = null;
                try { r = await api({ action: 'retry', cart }, 26000); } catch { /* handled below */ }
                dropHold();
                if (r && r.messages && r.messages.length) { addMsgs(r.messages); j.cart = r.cart; }
                else S.msgs.push({ id: 0, from: 'bot', text: `סליחה על העיכוב 🙏 התשובה תופיע כאן בצ'אט בעוד רגע. אפשר גם לכתוב לנו בוואטסאפ: ${E.waLink('היי, יש לי שאלה')}` });
            }
            dropHold();
            const added = applyCart(j.cart);
            if (added.length) {
                const last = S.msgs[S.msgs.length - 1];
                if (last) last.note = '✓ נוסף לסל: ' + added.join(', ');
                E.track && E.track('chat_add_to_cart', { items: added.length });
            }
        } catch {
            dropHold();
            S.msgs.push({ id: 0, from: 'bot', text: `סליחה, משהו השתבש 🙏 אפשר לכתוב לנו בוואטסאפ: ${E.waLink('היי, יש לי שאלה')}` });
        }
        save();
        busy = false; $('.ec-send').disabled = false;
        render(false);
        if (S.open) ta.focus({ preventScroll: true });
        schedule();
    }

    // ---------- התראה כשנציג עונה ----------
    function chime() {
        try {
            const a = new (window.AudioContext || window.webkitAudioContext)();
            [880, 1175].forEach((f, i) => {
                const o = a.createOscillator(), g = a.createGain();
                o.frequency.value = f; o.connect(g); g.connect(a.destination);
                const t = a.currentTime + i * 0.16;
                g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.15, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
                o.start(t); o.stop(t + 0.32);
            });
        } catch { /* ignore */ }
    }
    function showTeaser(html, sticky) {
        const t = $('.ec-teaser');
        $('.ec-teaser-body').innerHTML = html;
        t.hidden = false;
        requestAnimationFrame(() => t.classList.add('show'));
        clearTimeout(teaserTimer);
        if (!sticky) teaserTimer = setTimeout(hideTeaser, 9000);
    }
    function hideTeaser() { const t = $('.ec-teaser'); t.classList.remove('show'); t.hidden = true; }
    $('.ec-teaser-body').addEventListener('click', e => { if (!e.target.closest('a, form')) setOpen(true); });
    $('.ec-teaser-x').addEventListener('click', () => { hideTeaser(); try { sessionStorage.setItem('ec-teased', '1'); } catch { /* ignore */ } });

    async function poll() {
        if (busy || document.hidden) return schedule();
        try {
            const j = await api({ action: 'poll', after: S.lastId });
            const { fresh, ownerText } = addMsgs(j.messages);
            if (fresh) {
                if (!S.open) {
                    S.unread += fresh;
                    if (ownerText) showTeaser(`<b>💬 נציג Elyashop כתב לך:</b><span>${esc(ownerText.slice(0, 110))}${ownerText.length > 110 ? '…' : ''}</span>`, true);
                    if (!/^\(\d+\) /.test(document.title)) document.title = `(${S.unread}) ` + document.title;
                }
                if (ownerText) chime();
                save(); render(false);
            }
        } catch { /* ignore */ }
        schedule();
    }
    function schedule() {
        clearTimeout(timer);
        if (!S.msgs.length) return;
        const quiet = Date.now() - S.at > 6 * 3600e3;
        if (quiet && !S.open) return;
        timer = setTimeout(poll, S.open ? 4000 : 15000);
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden && S.msgs.length) poll(); });

    // תזכורת למבקר שחזר לאתר ויש לו מוצרים בסל (פעם אחת בביקור)
    document.addEventListener('cart:change', () => { try { localStorage.setItem('ec-cart-at', String(Date.now())); } catch { /* ignore */ } });
    let cartTeased = false;
    try {
        const at = Number(localStorage.getItem('ec-cart-at')) || 0;
        const n = E.cartCount ? E.cartCount() : 0;
        if (n > 0 && at && Date.now() - at > 20 * 60e3 && sessionStorage.getItem('ec-cart-teased') !== '1') {
            cartTeased = true;
            sessionStorage.setItem('ec-cart-teased', '1');
            setTimeout(() => {
                if (S.open) return;
                showTeaser(`<b>🛒 ${S.name ? esc(S.name) + ', ' : ''}${n === 1 ? 'נשאר לך מוצר בסל' : `נשארו לך ${n} מוצרים בסל`}</b><span>הסל שמור. <a href="checkout" class="ec-teaser-cta">להשלמת ההזמנה ←</a></span><span class="ec-teaser-q">שאלה לפני שמזמינים? לחצו כאן לסוכן</span>`, true);
                E.track && E.track('cart_reminder_shown', { items: n });
            }, 2500);
        }
    } catch { /* ignore */ }

    // הוסיפו לסל ולא התקדמו בערך דקה: שאלות מוכנות שפותחות שיחה עם הסוכן, בלי לבקש פרטים. פעם אחת בביקור, ולא יחד עם ההצעה שלפני היציאה
    (function cartNudge() {
        const WAIT = 60e3, KEY = 'ec-cart-nudged';
        let t = null;
        const plan = ms => { clearTimeout(t); t = setTimeout(tick, ms); };
        const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
        // שאלות לפי המוצר האחרון שנכנס לסל
        function questions() {
            const last = (E.cart || [])[E.cart.length - 1];
            const p = ((last && E.findVariant(last.variant_id)) || {}).p;
            const n = p ? p.name : 'המוצר';
            const isSwitch = p && /מתג/.test(p.name) && p.category !== 'shabbat';
            return { p, asks: [
                isSwitch ? ['🏠 זה יתאים לקיר שלי?', `איך אני יודע ש${n} יתאים לקיר שלי?`] : ['🏠 זה יתאים לבית שלי?', `איך אני יודע ש${n} יתאים לבית שלי?`],
                isSwitch ? ['🔧 איך מתקינים?', `איך מתקינים ${n}?`] : ['📱 איך זה עובד?', `איך עובד ${n}?`]
            ] };
        }
        $('.ec-teaser').addEventListener('click', e => {
            const b = e.target.closest('[data-ask]');
            if (!b) return;
            e.stopPropagation();
            if (!S.name) S.anon = true; // נכנסים ישר לשיחה, בלי לעצור על השם
            S.tab = 'chat'; setOpen(true);
            E.track && E.track('cart_nudge_ask', {});
            if (b.dataset.ask) send(b.dataset.ask);
        }, true);
        function tick() {
            try {
                if (S.msgs.length || sessionStorage.getItem(KEY) || !(E.cartCount && E.cartCount() > 0)) return;
                const at = Number(localStorage.getItem('ec-cart-at')) || 0, age = Date.now() - at;
                if (!at || age > 20 * 60e3) return; // סל ישן: לזה יש תזכורת נפרדת
                if (age < WAIT) return plan(WAIT - age);
                if (S.open || document.hidden || typing() || !$('.ec-teaser').hidden) return plan(15e3);
                sessionStorage.setItem(KEY, '1');
                localStorage.setItem('ec-exit-at', String(Date.now()));
            } catch { return; }
const { p, asks } = questions();
            showTeaser(`<b>${S.name ? esc(S.name) + ', מה' : 'מה'} תרצו לדעת לפני שמזמינים?</b><span>${p ? `בחרתם ${esc(p.name)}. ` : ''}לחצו על שאלה, והסוכן עונה מיד:</span><div class="ec-asks">${asks.map(([l, q]) => `<button type="button" data-ask="${esc(q)}">${l}</button>`).join('')}<button type="button" data-ask="">שאלה אחרת</button></div>`, true);
            E.track && E.track('cart_nudge_shown', { items: E.cartCount() });
        }
        document.addEventListener('cart:change', () => plan(WAIT));
        plan(1000);
    })();

    // רגע לפני שיוצאים: מבקר עם מוצרים בסל שעוד לא השאיר מספר (פעם אחת בשלושה ימים, לא בעמוד התשלום)
    (function exitIntent() {
        const EXIT_KEY = 'ec-exit-at';
        const allowed = () => {
            if (S.contact || S.open || /checkout|thank/.test(location.pathname)) return false;
            if (!(E.cartCount && E.cartCount() > 0)) return false;
            try { return Date.now() - (Number(localStorage.getItem(EXIT_KEY)) || 0) > 3 * 864e5; } catch { return false; }
        };
        const since = Date.now();
        let done = false;
        const fire = () => {
            if (done || Date.now() - since < 12000 || !allowed()) return;
            done = true;
            try { localStorage.setItem(EXIT_KEY, String(Date.now())); } catch { /* ignore */ }
            showTeaser(`<b>🛒 רגע לפני שהולכים</b><span>${S.name ? esc(S.name) + ', ' : ''}לשמור לך את הסל? אם משהו ייתקע בהזמנה נחזור אליכם.</span>${offerForm('save', 'exit').replace(/<b>.*?<\/b><span>.*?<\/span>/s, '')}`, true);
            E.track && E.track('exit_offer_shown', { items: E.cartCount() });
        };
        // מחשב: העכבר יוצא מלמעלה (לכיוון הטאבים או הכתובת)
        document.addEventListener('mouseout', e => { if (!e.relatedTarget && e.clientY <= 0) fire(); });
        // טלפון: גלילה מהירה חזרה למעלה אחרי שגללו למטה
        let lastY = window.scrollY, lastT = Date.now(), maxY = 0;
        window.addEventListener('scroll', () => {
            const y = window.scrollY, t = Date.now();
            maxY = Math.max(maxY, y);
            if (matchMedia('(pointer: coarse)').matches && maxY > 600 && y < 200 && (lastY - y) / Math.max(1, t - lastT) > 2.5) fire();
            lastY = y; lastT = t;
        }, { passive: true });
    })();

    // הצעה עדינה לנסות את הסוכן (פעם אחת בביקור)
    let teased = cartTeased;
    try { teased = teased || sessionStorage.getItem('ec-teased') === '1'; } catch { /* ignore */ }
    if (!teased && !S.msgs.length && !S.open) {
        setTimeout(() => {
            if (S.open) return;
            showTeaser(`<b>🤖 יש לך שאלה על מתגים חכמים?</b><span>הסוכן החכם שלנו יעזור לבחור את המוצר המתאים ולהוסיף לסל.</span>`);
            try { sessionStorage.setItem('ec-teased', '1'); } catch { /* ignore */ }
        }, 6000);
    }

    view(); render();
    if (S.open) setOpen(true);
    else if (S.msgs.length) poll();
})();
