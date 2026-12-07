/* Elyashop — צ'אט באתר: אותו עוזר AI כמו בוואטסאפ, בחלונית קטנה בפינת המסך */
(function () {
    'use strict';
    const E = window.E;
    if (!E || window.__elyaChat) return;
    window.__elyaChat = true;
    if ((E.site_chat || {}).enabled === false) return;

    const cfg = window.ELYA_CONFIG || {};
    const KEY = 'elya-chat-v1';
    const TTL = 24 * 3600e3;
    const SUGGEST = ['איזה מתג מתאים לי?', 'צריך קו אפס?', 'כמה עולה משלוח?', 'יש מתג לדוד?'];
    const esc = E.esc;

    function load() {
        try {
            const s = JSON.parse(localStorage.getItem(KEY));
            if (s && Date.now() - s.at < TTL) return s;
        } catch { /* ignore */ }
        const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
        return { id, at: Date.now(), msgs: [], open: false };
    }
    const S = load();
    const save = () => { S.at = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* ignore */ } };
    let busy = false;

    const root = document.createElement('div');
    root.className = 'ec';
    root.innerHTML = `
        <button class="ec-fab" type="button" aria-label="צ'אט עם העוזר של Elyashop" aria-expanded="false">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/></svg>
            <span class="ec-fab-label">שאלה? כתבו לנו</span>
        </button>
        <section class="ec-panel" role="dialog" aria-label="צ'אט עם Elyashop" hidden>
            <header class="ec-head">
                <span class="ec-ava" aria-hidden="true">E</span>
                <div><b>העוזר של Elyashop</b><small>עונה מיד · מבוסס AI</small></div>
                <button class="ec-x" type="button" aria-label="סגירה">✕</button>
            </header>
            <div class="ec-msgs" aria-live="polite"></div>
            <div class="ec-sugg"></div>
            <form class="ec-form">
                <textarea rows="1" maxlength="800" placeholder="כתבו שאלה…" aria-label="הודעה"></textarea>
                <button class="ec-send" aria-label="שליחה"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.6 3.4 3.2 10.9a1 1 0 0 0 0 1.8l17.4 7.5a1 1 0 0 0 1.4-1.2L19.5 12 22 4.6a1 1 0 0 0-1.4-1.2z"/></svg></button>
            </form>
            <p class="ec-foot">מעדיפים וואטסאפ? <a href="${esc(E.waLink('היי, יש לי שאלה'))}" target="_blank" rel="noopener">${esc(E.settings.whatsappDisplay || 'כתבו לנו')}</a> · אל תשתפו כאן פרטי אשראי</p>
        </section>`;
    document.body.appendChild(root);

    const $ = s => root.querySelector(s);
    const panel = $('.ec-panel'), fab = $('.ec-fab'), box = $('.ec-msgs'), ta = $('textarea');

    // קישורים: עמודי האתר נפתחים באותו חלון, וואטסאפ וקישורים חיצוניים בחלון חדש
    function linkify(t) {
        return esc(t).replace(/https?:\/\/[^\s<]+[^\s<.,!?)]/g, u => {
            const own = /^https?:\/\/(www\.)?elyashop\.net/i.test(u);
            const label = own ? '🔗 ' + (u.includes('/products/') ? 'לעמוד המוצר' : u.includes('/track') ? 'מעקב הזמנה' : 'לאתר') : u.includes('wa.me') ? '💬 לוואטסאפ' : u;
            return `<a href="${u}"${own ? '' : ' target="_blank" rel="noopener"'}>${label}</a>`;
        }).replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
    }
    function render(typing) {
        const hello = `<div class="ec-m bot"><div>היי! 👋 אני העוזר של Elyashop. אפשר לשאול אותי על מוצרים, התאמה לבית, מחירים ומשלוחים.</div></div>`;
        box.innerHTML = hello + S.msgs.map(m => `<div class="ec-m ${m.from}"><div>${m.from === 'bot' ? linkify(m.text) : esc(m.text)}</div></div>`).join('')
            + (typing ? '<div class="ec-m bot"><div class="ec-dots"><i></i><i></i><i></i></div></div>' : '');
        box.scrollTop = box.scrollHeight;
        $('.ec-sugg').innerHTML = S.msgs.length ? '' : SUGGEST.map(s => `<button type="button">${esc(s)}</button>`).join('');
    }
    function setOpen(open) {
        S.open = open; save();
        panel.hidden = !open;
        root.classList.toggle('open', open);
        fab.setAttribute('aria-expanded', String(open));
        if (open) { render(); setTimeout(() => ta.focus({ preventScroll: true }), 50); E.track && E.track('chat_open', {}); }
    }
    fab.addEventListener('click', () => setOpen(!S.open));
    $('.ec-x').addEventListener('click', () => setOpen(false));
    $('.ec-sugg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) send(b.textContent); });
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 110) + 'px'; });
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('.ec-form').requestSubmit(); } });
    $('.ec-form').addEventListener('submit', e => { e.preventDefault(); send(ta.value); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.open) setOpen(false); });

    async function send(text) {
        text = String(text || '').trim();
        if (!text || busy) return;
        busy = true; $('.ec-send').disabled = true;
        S.msgs.push({ from: 'me', text }); save();
        ta.value = ''; ta.style.height = 'auto';
        render(true);
        let reply;
        try {
            const res = await fetch(cfg.SUPABASE_URL + '/functions/v1/site-chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_KEY },
                body: JSON.stringify({ session: S.id, text, page: location.pathname })
            });
            const j = await res.json();
            reply = j.reply;
        } catch { /* ignore */ }
        if (!reply) reply = `סליחה, משהו השתבש 🙏 אפשר לכתוב לנו בוואטסאפ: ${E.waLink('היי, יש לי שאלה')}`;
        S.msgs.push({ from: 'bot', text: reply });
        S.msgs = S.msgs.slice(-40); save();
        busy = false; $('.ec-send').disabled = false;
        render(false);
        if (S.open) ta.focus({ preventScroll: true });
    }

    if (S.open && S.msgs.length) setOpen(true); else render();
})();
