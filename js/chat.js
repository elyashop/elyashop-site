/* Elyashop — צ'אט באתר: העוזר של החנות (AI), שיכול גם להוסיף לסל, ונציג מהצוות יכול לענות כאן */
(function () {
    'use strict';
    const E = window.E;
    if (!E || window.__elyaChat) return;
    window.__elyaChat = true;
    if ((E.site_chat || {}).enabled === false) return;

    const cfg = window.ELYA_CONFIG || {};
    const API = cfg.SUPABASE_URL + '/functions/v1/site-chat';
    const KEY = 'elya-chat-v2';
    const TTL = 3 * 864e5;
    const SUGGEST = ['איזה מתג מתאים לי?', 'צריך קו אפס?', 'כמה עולה משלוח?'];
    const HELLO = 'היי! 👋 אני העוזר של Elyashop. איך קוראים לך?';
    const esc = E.esc;

    function load() {
        try {
            const s = JSON.parse(localStorage.getItem(KEY));
            if (s && Date.now() - s.at < TTL) return s;
        } catch { /* ignore */ }
        const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
        return { id, at: Date.now(), msgs: [], open: false, lastId: 0, unread: 0, owner: false };
    }
    const S = load();
    const save = () => { S.at = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* ignore */ } };
    let busy = false, timer = null;

    const root = document.createElement('div');
    root.className = 'ec';
    root.innerHTML = `
        <button class="ec-fab" type="button" aria-label="צ'אט עם Elyashop" aria-expanded="false">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/></svg>
            <span class="ec-fab-label">שאלה? כתבו לנו</span><b class="ec-badge" hidden></b>
        </button>
        <section class="ec-panel" role="dialog" aria-label="צ'אט עם Elyashop" hidden>
            <header class="ec-head">
                <span class="ec-ava" aria-hidden="true">E</span>
                <div><b>Elyashop</b><small class="ec-sub">העוזר החכם · עונה מיד</small></div>
                <button class="ec-x" type="button" aria-label="סגירה">✕</button>
            </header>
            <div class="ec-msgs" aria-live="polite"></div>
            <div class="ec-sugg"></div>
            <form class="ec-form">
                <textarea rows="1" maxlength="800" placeholder="כתבו כאן…" aria-label="הודעה"></textarea>
                <button class="ec-send" aria-label="שליחה"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.6 3.4 3.2 10.9a1 1 0 0 0 0 1.8l17.4 7.5a1 1 0 0 0 1.4-1.2L19.5 12 22 4.6a1 1 0 0 0-1.4-1.2z"/></svg></button>
            </form>
            <p class="ec-foot">מעדיפים וואטסאפ? <a href="${esc(E.waLink('היי, יש לי שאלה'))}" target="_blank" rel="noopener">${esc(E.settings.whatsappDisplay || 'כתבו לנו')}</a> · אל תשתפו כאן פרטי אשראי</p>
        </section>`;
    document.body.appendChild(root);

    const $ = s => root.querySelector(s);
    const panel = $('.ec-panel'), fab = $('.ec-fab'), box = $('.ec-msgs'), ta = $('textarea');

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
        box.innerHTML = `<div class="ec-m bot"><div>${esc(HELLO)}</div></div>`
            + S.msgs.map(m => `<div class="ec-m ${m.from}">${m.from === 'owner' ? '<span class="ec-by">נציג Elyashop</span>' : ''}<div>${m.from === 'me' ? esc(m.text) : linkify(m.text)}</div>${m.note ? `<small class="ec-note">${esc(m.note)}</small>` : ''}</div>`).join('')
            + (typing ? '<div class="ec-m bot"><div class="ec-dots"><i></i><i></i><i></i></div></div>' : '');
        box.scrollTop = box.scrollHeight;
        $('.ec-sugg').innerHTML = S.msgs.length ? '' : SUGGEST.map(s => `<button type="button">${esc(s)}</button>`).join('');
        $('.ec-sub').textContent = S.owner ? 'נציג מהצוות בשיחה' : 'העוזר החכם · עונה מיד';
        const badge = $('.ec-badge');
        badge.hidden = !S.unread || S.open;
        badge.textContent = S.unread;
    }
    function setOpen(open) {
        S.open = open;
        if (open) S.unread = 0;
        save();
        panel.hidden = !open;
        root.classList.toggle('open', open);
        fab.setAttribute('aria-expanded', String(open));
        render();
        if (open) { setTimeout(() => ta.focus({ preventScroll: true }), 50); E.track && E.track('chat_open', {}); }
        schedule();
    }
    fab.addEventListener('click', () => setOpen(!S.open));
    $('.ec-x').addEventListener('click', () => setOpen(false));
    $('.ec-sugg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) send(b.textContent); });
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 110) + 'px'; });
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('.ec-form').requestSubmit(); } });
    $('.ec-form').addEventListener('submit', e => { e.preventDefault(); send(ta.value); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.open) setOpen(false); });

    function addMsgs(list) {
        let fresh = 0;
        for (const m of list || []) {
            if (m.id && S.msgs.some(x => x.id === m.id)) continue;
            if (m.from === 'owner') S.owner = true;
            S.msgs.push({ id: m.id || 0, from: m.from, text: m.text });
            if (m.id) S.lastId = Math.max(S.lastId, m.id);
            if (m.from !== 'me') fresh++;
        }
        S.msgs = S.msgs.slice(-60);
        return fresh;
    }

    // הבוט הוסיף מוצרים לסל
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

    async function api(body) {
        const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_KEY }, body: JSON.stringify({ session: S.id, ...body }) });
        return res.json();
    }

    async function send(text) {
        text = String(text || '').trim();
        if (!text || busy) return;
        busy = true; $('.ec-send').disabled = true;
        const temp = { id: 0, from: 'me', text };
        S.msgs.push(temp); save();
        ta.value = ''; ta.style.height = 'auto';
        render(!S.owner);
        try {
            const j = await api({ action: 'send', text, page: location.pathname });
            S.msgs.splice(S.msgs.indexOf(temp), 1);
            addMsgs(j.messages);
            if (!j.messages?.length) S.msgs.push(temp);
            const added = applyCart(j.cart);
            if (added.length) {
                const last = S.msgs[S.msgs.length - 1];
                if (last) last.note = '✓ נוסף לסל: ' + added.join(', ');
                E.track && E.track('chat_add_to_cart', { items: added.length });
            }
        } catch {
            S.msgs.push({ id: 0, from: 'bot', text: `סליחה, משהו השתבש 🙏 אפשר לכתוב לנו בוואטסאפ: ${E.waLink('היי, יש לי שאלה')}` });
        }
        save();
        busy = false; $('.ec-send').disabled = false;
        render(false);
        if (S.open) ta.focus({ preventScroll: true });
        schedule();
    }

    // תשובות של נציג מהצוות מגיעות בבדיקה תקופתית
    async function poll() {
        if (busy || document.hidden) return schedule();
        try {
            const j = await api({ action: 'poll', after: S.lastId });
            const fresh = addMsgs(j.messages);
            if (fresh) {
                if (!S.open) S.unread += fresh;
                save(); render(false);
            }
        } catch { /* ignore */ }
        schedule();
    }
    function schedule() {
        clearTimeout(timer);
        if (!S.msgs.length) return;                    // אין שיחה: אין מה לבדוק
        const quiet = Date.now() - S.at > 2 * 3600e3;    // שיחה ישנה: לא לבדוק
        if (quiet && !S.open) return;
        timer = setTimeout(poll, S.open ? 4000 : 20000);
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

    render();
    if (S.open && S.msgs.length) setOpen(true);
    else if (S.msgs.length) poll();
})();
