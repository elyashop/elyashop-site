/* Elyashop צ'אטים — אפליקציית הוואטסאפ של החנות (שיחות, תשובות, הבוט והתראות) */
(function () {
    'use strict';
    const cfg = window.ELYA_CONFIG || {};
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const VAPID_PUBLIC = 'BGDrclNBxqhxkeJMMCO5kFMe1NB0X2_gKNHnciKCn7qVflDz4rSUzqyjSrOICIbyo4xmwIMYoSjNCYQLMynNF8M';
    const KINDS = [['handoff', '🙋 הבוט מעביר אליך שיחה'], ['wa_msg', '💬 כל הודעה חדשה מלקוח'], ['cart', '🛒 לקוח מהאתר הוסיף לסל ולא הזמין'], ['order', '📦 הזמנה חדשה באתר'], ['paid', '💳 התקבל תשלום']];
    const ua = navigator.userAgent;
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/.test(ua);
    const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

    const S = { convs: [], last: {}, filter: '', q: '', open: null, msgs: [], bot: {}, reg: null, sub: null, row: null, installEvt: null, timer: null, sending: false };

    // ---------- כללי ----------
    function toast(msg, isErr) {
        const t = $('#toast');
        t.textContent = msg;
        t.className = 'toast show' + (isErr ? ' err' : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { t.className = 'toast'; }, isErr ? 4000 : 2000);
    }
    const store = {
        get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
        set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }
    };
    const prettyPhone = p => /^972\d{8,9}$/.test(p) ? '0' + p.slice(3).replace(/(\d{2})(\d{3})(\d+)/, '$1-$2-$3') : p;
    const nameOf = c => String(c.phone).startsWith('web:') ? (c.name && c.name !== 'מבקר באתר' ? c.name + ' · אתר' : 'מבקר באתר') : (c.name || prettyPhone(c.phone));
    const isWeb = c => String(c.phone).startsWith('web:');
    const initials = c => {
        if (isWeb(c)) return '🌐';
        const n = (c.name || '').trim();
        if (!n) return '👤';
        const parts = n.split(/\s+/);
        return esc((parts[0][0] || '') + (parts[1]?.[0] || ''));
    };
    const sameDay = (a, b) => a.toDateString() === b.toDateString();
    const hhmm = d => d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
    function shortTime(iso) {
        if (!iso) return '';
        const d = new Date(iso), now = new Date();
        if (sameDay(d, now)) return hhmm(d);
        const y = new Date(now); y.setDate(now.getDate() - 1);
        if (sameDay(d, y)) return 'אתמול';
        if (now - d < 6 * 864e5) return d.toLocaleDateString('he-IL', { weekday: 'long' });
        return d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
    }
    function dayLabel(d) {
        const now = new Date();
        if (sameDay(d, now)) return 'היום';
        const y = new Date(now); y.setDate(now.getDate() - 1);
        if (sameDay(d, y)) return 'אתמול';
        return d.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' });
    }
    function untilText(iso) {
        const d = new Date(iso), now = new Date();
        if (sameDay(d, now)) return hhmm(d);
        const t = new Date(now); t.setDate(now.getDate() + 1);
        if (sameDay(d, t)) return 'מחר ' + hhmm(d);
        return d.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'numeric' }) + ' ' + hhmm(d);
    }
    const paused = c => c.mode === 'human' && c.human_until && new Date(c.human_until) > new Date();
    const seen = () => store.get('elya-seen', {});
    const isUnread = c => {
        const l = S.last[c.phone];
        return l && l.direction === 'in' && (!seen()[c.phone] || new Date(l.created_at) > new Date(seen()[c.phone]));
    };
    const fnError = async (error, data) => error ? ((await error.context?.json?.().catch(() => null))?.error || error.message) : data?.error;

    window.ElyaDB = db;
    window.ElyaToast = (m, e) => toast(m, e);
    window.ElyaHasChat = p => S.convs.some(c => c.phone === p);

    // ---------- התחברות ----------
    async function boot() {
        const { data: { session } } = await db.auth.getSession();
        if (!session) return showLogin();
        if (await ElyaMFA.needed(db)) {
            if (!(await ElyaMFA.ask(db))) return showLogin();
        }
        const { data: isAdmin } = await db.rpc('is_admin');
        if (isAdmin !== true) { await db.auth.signOut(); return showLogin('המשתמש הזה אינו מנהל בחנות.'); }
        $('#me').textContent = session.user.email;
        $('#login').hidden = true;
        await Promise.all([loadAll(), loadBot(), loadSiteChat(), setupPush()]);
        route();
        clearInterval(S.timer);
        S.timer = setInterval(() => { if (!document.hidden) refresh(); }, 8000);
    }
    function showLogin(msg) {
        $$('.view').forEach(v => { v.hidden = true; });
        $('#login').hidden = false;
        $('#login-error').textContent = msg || '';
    }
    $('#login-form').addEventListener('submit', async e => {
        e.preventDefault();
        const b = e.submitter; b.disabled = true;
        const { error } = await db.auth.signInWithPassword({ email: $('#login-email').value.trim(), password: $('#login-password').value });
        b.disabled = false;
        if (error) { $('#login-error').textContent = 'אימייל או סיסמה שגויים'; return; }
        $('#login-password').value = '';
        boot();
    });
    $('#logout').addEventListener('click', async () => { await db.auth.signOut(); closeSheet(); showLogin(); });

    // ---------- נתונים ----------
    async function loadAll() {
        const [{ data: convs, error }, { data: recent }] = await Promise.all([
            db.from('wa_conversations').select('*').order('updated_at', { ascending: false }).limit(300),
            db.from('wa_messages').select('phone,direction,body,created_at,meta').order('id', { ascending: false }).limit(600)
        ]);
        if (error) { toast('טעינת השיחות נכשלה', true); return; }
        const last = {};
        for (const m of recent || []) if (!last[m.phone]) last[m.phone] = m;
        S.last = last;
        S.convs = (convs || []).sort((a, b) => new Date(last[b.phone]?.created_at || b.updated_at) - new Date(last[a.phone]?.created_at || a.updated_at));
        renderList();
        updateBadge();
    }
    async function loadBot() {
        const { data } = await db.from('site_config').select('value').eq('key', 'whatsapp_bot').maybeSingle();
        S.bot = data?.value || {};
        const on = S.bot.enabled !== false;
        $('#bot-enabled').checked = on;
        $('#bot-pill').textContent = on ? '🤖 הבוט פעיל' : '⏸️ הבוט כבוי';
        $('#bot-pill').className = 'bot-pill' + (on ? '' : ' off');
    }
    async function refresh() {
        await loadAll();
        if (S.open) await loadChat(S.open, true);
    }

    function updateBadge() {
        const n = S.convs.filter(isUnread).length;
        try { if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } catch { /* ignore */ }
        document.title = n ? `(${n}) Elyashop צ'אטים` : "Elyashop צ'אטים";
    }

    // ---------- רשימה ----------
    function renderList() {
        const q = S.q.trim().toLowerCase();
        const rows = S.convs.filter(c => {
            if (S.filter === 'wait' && !(paused(c) || (isWeb(c) && c.handoff_reason))) return false;
            if (S.filter === 'bot' && paused(c)) return false;
            if (q && !(`${c.name || ''} ${c.phone} ${prettyPhone(c.phone)}`.toLowerCase().includes(q))) return false;
            return true;
        });
        const ul = $('#convs');
        if (!rows.length) {
            ul.innerHTML = `<li class="empty">${S.convs.length ? 'אין שיחות שמתאימות' : 'עוד אין שיחות. כשלקוח יכתוב לוואטסאפ של החנות, השיחה תופיע כאן.'}</li>`;
            return;
        }
        ul.innerHTML = rows.map(c => {
            const l = S.last[c.phone];
            const who = !l ? '' : l.direction === 'out_bot' ? '🤖 ' : l.direction === 'out_owner' ? 'אתה: ' : '';
            const failed = l && l.meta && (l.meta.send_error || l.meta.status === 'failed');
            const unread = isUnread(c);
            const tag = isWeb(c) ? (c.handoff_reason ? '<span class="tag wait">ממתין לך</span>' : '<span class="tag web">אתר</span>') : paused(c) ? (c.handoff_reason ? '<span class="tag wait">ממתין לך</span>' : '<span class="tag you">אתה עונה</span>') : '';
            return `<li><button data-phone="${esc(c.phone)}" class="${unread ? 'unread' : ''}">
                <span class="avatar">${initials(c)}</span>
                <span class="mid"><span class="line1"><b>${esc(nameOf(c))}</b><time>${esc(shortTime(l?.created_at || c.updated_at))}</time></span>
                <span class="line2"><span class="prev">${failed ? '⚠️ ' : ''}${esc(who)}${esc(l?.body || '')}</span>${tag}${unread ? '<i class="dot"></i>' : ''}</span></span>
            </button></li>`;
        }).join('');
    }
    $('#convs').addEventListener('click', e => {
        const b = e.target.closest('[data-phone]');
        if (b) location.hash = encodeURIComponent(b.dataset.phone);
    });
    $('#search').addEventListener('input', e => { S.q = e.target.value; renderList(); });
    $('#filters').addEventListener('click', e => {
        const b = e.target.closest('[data-f]'); if (!b) return;
        S.filter = b.dataset.f;
        $$('#filters button').forEach(x => x.classList.toggle('on', x === b));
        renderList();
    });

    // ---------- ניווט ----------
    function route() {
        const h = decodeURIComponent(location.hash.slice(1));
        if (h.startsWith('crm')) {
            S.open = null;
            $('#chat-view').hidden = true; $('#list-view').hidden = true;
            window.ElyaCRM && window.ElyaCRM.show(h);
            return;
        }
        window.ElyaCRM && window.ElyaCRM.hide();
        const phone = h;
        if (phone && /^[\w.:+-]+$/.test(phone)) openChat(phone);
        else {
            S.open = null;
            $('#chat-view').hidden = true;
            $('#list-view').hidden = false;
            renderList();
        }
    }
    window.addEventListener('hashchange', route);
    $('#back').addEventListener('click', () => {
        if (history.length > 1 && S.cameFromList) history.back();
        else location.hash = '';
    });

    // ---------- שיחה ----------
    async function openChat(phone) {
        S.cameFromList = !$('#list-view').hidden;
        S.open = phone;
        $('#list-view').hidden = true;
        $('#chat-view').hidden = false;
        $('#msgs').innerHTML = '';
        $('#reply').value = store.get('elya-draft', {})[phone] || '';
        autoGrow();
        await loadChat(phone);
    }
    async function loadChat(phone, quiet) {
        let c = S.convs.find(x => x.phone === phone);
        if (!c) {
            const { data } = await db.from('wa_conversations').select('*').eq('phone', phone).maybeSingle();
            if (!data) { if (!quiet) toast('השיחה לא נמצאה', true); location.hash = ''; return; }
            c = data;
        }
        const { data: msgs, error } = await db.from('wa_messages').select('*').eq('phone', phone).order('id', { ascending: true }).limit(400);
        if (error) { if (!quiet) toast('טעינת השיחה נכשלה', true); return; }
        if (S.open !== phone) return;
        const changed = !quiet || (msgs || []).length !== S.msgs.length || JSON.stringify(c) !== JSON.stringify(S.conv);
        S.msgs = msgs || []; S.conv = c;
        const s = seen(); s[phone] = new Date().toISOString(); store.set('elya-seen', s);
        updateBadge();
        if (changed) renderChat();
    }
    function renderChat() {
        const c = S.conv, msgs = S.msgs;
        $('#chat-avatar').innerHTML = initials(c);
        $('#chat-name').textContent = nameOf(c);
        $('#chat-sub').textContent = c.name ? prettyPhone(c.phone) : '';
        const wa = $('#chat-wa');
        wa.hidden = !/^\d+$/.test(c.phone);
        wa.href = `https://wa.me/${c.phone}`;

        const p = paused(c);
        $('#chat-mode').className = 'mode' + (p ? ' you' : '');
        $('#chat-mode').innerHTML = p
            ? `<span>✋ <b>אתה עונה</b>${c.handoff_reason ? ` · ${esc(c.handoff_reason)}` : ''}<br><small>הבוט שותק עד ${esc(untilText(c.human_until))}</small></span><button data-mode="bot">החזר לבוט</button>`
            : `<span>🤖 <b>הבוט עונה בשיחה הזו</b></span><button data-mode="human">אני אענה</button>`;
        if (isWeb(c)) {
            const cp = c.contact_phone ? String(c.contact_phone).replace(/^972/, '0') : '';
            const intl = c.contact_phone ? String(c.contact_phone).replace(/^0/, '972') : '';
            $('#chat-sub').textContent = cp ? `🌐 צ'אט באתר · ${cp}` : '🌐 צ\'אט באתר';
            $('#chat-mode').insertAdjacentHTML('afterbegin', `<div class="web-info">${c.handoff_reason ? `<span>🙋 ${esc(c.handoff_reason)}</span>` : ''}
                ${c.cart_at ? `<span class="cart-flag">🛒 הבוט הוסיף לסל${c.cart_reminded_at ? ' · לא הוזמן' : ''}</span>` : ''}
                ${cp ? `<a href="tel:${esc(cp)}">📞 התקשר</a><a href="https://wa.me/${esc(intl)}${c.cart_at ? '?text=' + encodeURIComponent(`היי ${c.name && c.name !== 'מבקר באתר' ? c.name : ''}, כאן Elyashop 🙂 ראיתי שהתעניינת במוצרים באתר. אפשר לעזור להשלים את ההזמנה? https://www.elyashop.net/checkout`) : ''}" target="_blank" rel="noopener">💬 ${c.cart_at ? 'תזכורת בוואטסאפ' : 'וואטסאפ'}</a>` : ''}
                ${c.handoff_reason ? '<button data-mode="done">טופל</button>' : ''}</div>`);
            $('#chat-mode').classList.add('has-web');
        }

        if (window.ElyaWaRich && !window.ElyaWaRich.ready() && !renderChat._rich) {
            renderChat._rich = true;
            window.ElyaWaRich.load(db).then(ok => { if (ok) renderChat(); });
        }
        const box = $('#msgs');
        const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
        let prevDay = null, html = '';
        for (const m of msgs) {
            const d = new Date(m.created_at);
            if (!prevDay || !sameDay(prevDay, d)) { html += `<div class="day"><span>${esc(dayLabel(d))}</span></div>`; prevDay = d; }
            const failed = m.meta && (m.meta.send_error || m.meta.status === 'failed');
            const out = m.direction !== 'in';
            html += `<div class="msg ${out ? 'out' : 'in'} ${m.direction}">
                ${m.direction === 'out_bot' ? '<span class="by">🤖 הבוט</span>' : ''}
                <div class="text">${(window.ElyaWaRich && window.ElyaWaRich.body(m, linkify)) || linkify(esc(m.body))}</div>
                <span class="meta">${failed ? '<b class="fail">⚠️ לא נשלח</b> ' : ''}${esc(hhmm(d))}${out && !failed ? ' ✓' : ''}</span>
            </div>`;
        }
        box.innerHTML = html || '<p class="empty">אין הודעות</p>';
        if (atBottom || !renderChat._opened || renderChat._opened !== c.phone) { box.scrollTop = box.scrollHeight; renderChat._opened = c.phone; }

        const lastIn = c.last_customer_at ? Date.now() - new Date(c.last_customer_at) : Infinity;
        const can = isWeb(c) || lastIn < 24 * 3600e3;
        $('#reply').disabled = !can;
        $('#reply').placeholder = isWeb(c) ? 'התשובה תופיע ללקוח בצ\'אט באתר' : can ? (p ? 'הודעה' : 'הודעה (הבוט ישתוק בשיחה הזו)') : 'עברו 24 שעות מההודעה האחרונה של הלקוח. אפשר לכתוב לו רק מוואטסאפ.';
        $('#composer .send').disabled = !can;
    }
    const linkify = s => s.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');

    $('#chat-mode').addEventListener('click', async e => {
        const b = e.target.closest('[data-mode]'); if (!b) return;
        b.disabled = true;
        if (b.dataset.mode === 'done') {
            await db.from('wa_conversations').update({ handoff_reason: null, updated_at: new Date().toISOString() }).eq('phone', S.open);
            await loadAll(); await loadChat(S.open); return;
        }
        const toBot = b.dataset.mode === 'bot';
        const patch = toBot
            ? { mode: 'bot', human_until: null, handoff_reason: null }
            : { mode: 'human', human_until: new Date(Date.now() + 7 * 864e5).toISOString(), handoff_reason: null };
        const { error } = await db.from('wa_conversations').update({ ...patch, updated_at: new Date().toISOString() }).eq('phone', S.open);
        b.disabled = false;
        if (error) { toast('העדכון נכשל', true); return; }
        toast(toBot ? 'הבוט חזר לענות' : 'הבוט לא יענה בשיחה הזו שבוע');
        await loadAll(); await loadChat(S.open);
    });

    function autoGrow() { const t = $('#reply'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; }
    $('#reply').addEventListener('input', () => {
        autoGrow();
        const d = store.get('elya-draft', {}); d[S.open] = $('#reply').value; store.set('elya-draft', d);
    });
    $('#reply').addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !isIOS && !isAndroid) { e.preventDefault(); $('#composer').requestSubmit(); }
    });
    $('#composer').addEventListener('submit', async e => {
        e.preventDefault();
        const text = $('#reply').value.trim();
        if (!text || S.sending) return;
        S.sending = true; $('#composer .send').disabled = true;
        let msg;
        if (S.open.startsWith('web:')) {
            const { error } = await db.rpc('admin_web_reply', { p_phone: S.open, p_text: text });
            msg = error && 'השליחה נכשלה';
        } else {
            const { data, error } = await db.functions.invoke('wa-admin', { body: { action: 'send', phone: S.open, text } });
            msg = await fnError(error, data);
        }
        S.sending = false; $('#composer .send').disabled = false;
        if (msg) { toast(msg, true); return; }
        $('#reply').value = ''; autoGrow();
        const d = store.get('elya-draft', {}); delete d[S.open]; store.set('elya-draft', d);
        await loadAll(); await loadChat(S.open);
        $('#msgs').scrollTop = $('#msgs').scrollHeight;
    });

    // ---------- הגדרות ----------
    $('#open-settings').addEventListener('click', openSheet);
    function openSheet() { renderNotif(); renderInstall(); $('#settings').hidden = false; }
    function closeSheet() { $('#settings').hidden = true; }
    $('#settings').addEventListener('click', e => { if (e.target.id === 'settings' || e.target.closest('[data-close]')) closeSheet(); });
    async function loadSiteChat() {
        const { data } = await db.from('site_config').select('value').eq('key', 'site_chat').maybeSingle();
        $('#site-chat-enabled').checked = data?.value?.enabled !== false;
    }
    $('#site-chat-enabled').addEventListener('change', async e => {
        const enabled = e.target.checked;
        const { error } = await db.from('site_config').upsert({ key: 'site_chat', value: { enabled }, updated_at: new Date().toISOString() });
        if (error) { toast('השמירה נכשלה', true); e.target.checked = !enabled; return; }
        toast(enabled ? "הצ'אט מופיע באתר" : "הצ'אט הוסתר מהאתר");
    });
    $('#send-report').addEventListener('click', async e => {
        const b = e.currentTarget; b.disabled = true; b.textContent = 'שולח…';
        const { data, error } = await db.functions.invoke('weekly-report', { body: {} });
        const msg = await fnError(error, data);
        b.disabled = false; b.textContent = '📊 שלח לי את הסיכום השבועי עכשיו';
        toast(msg || 'הסיכום נשלח למייל', !!msg);
    });
    $('#bot-enabled').addEventListener('change', async e => {
        const enabled = e.target.checked;
        const value = { ...S.bot, enabled };
        const { error } = await db.from('site_config').upsert({ key: 'whatsapp_bot', value, updated_at: new Date().toISOString() });
        if (error) { toast('השמירה נכשלה', true); e.target.checked = !enabled; return; }
        toast(enabled ? 'הבוט עונה ללקוחות' : 'הבוט כבוי. אתה עונה לכולם');
        loadBot();
    });

    // ---------- התראות ----------
    const b64ToBytes = s => {
        const raw = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
        return Uint8Array.from(raw, ch => ch.charCodeAt(0));
    };
    async function setupPush() {
        if (!('serviceWorker' in navigator)) { renderHint(); return; }
        try { S.reg = await navigator.serviceWorker.register('/inbox-sw.js', { scope: '/inbox' }); } catch (err) { console.warn(err); }
        if (S.reg && pushSupported) {
            S.sub = await S.reg.pushManager.getSubscription().catch(() => null);
            // ההתראות אושרו בעבר אבל הרישום נפל (עדכון דפדפן, ניקוי וכו'): להירשם מחדש בשקט
            if (!S.sub && Notification.permission === 'granted' && !store.get('elya-push-off', false)) {
                S.sub = await S.reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC) }).catch(() => null);
            }
            if (S.sub) {
                const { data } = await db.from('push_subscriptions').select('*').eq('endpoint', S.sub.endpoint).maybeSingle();
                S.row = data;
                if (!S.row && Notification.permission === 'granted') await saveSub(S.sub).catch(() => {});
            }
        }
        renderHint();
    }
    async function saveSub(sub) {
        const j = sub.toJSON();
        const { data: u } = await db.auth.getUser();
        const { data, error } = await db.from('push_subscriptions')
            .upsert({ user_id: u.user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, device: isIOS ? 'iPhone' : isAndroid ? 'Android' : 'מחשב' }, { onConflict: 'endpoint' })
            .select('*').single();
        if (error) throw error;
        S.row = data;
    }
    const notifOn = () => !!(S.sub && S.row);
    function renderHint() {
        const h = $('#notif-hint');
        const hide = store.get('elya-hint-off', false);
        if (notifOn() || hide || (!pushSupported && !isIOS)) { h.innerHTML = ''; return; }
        h.innerHTML = `<div class="hint"><span>🔔 קבל התראה כשלקוח כותב</span><button data-hint="go">הפעלה</button><button class="x" data-hint="x" aria-label="הסתר">✕</button></div>`;
    }
    $('#notif-hint').addEventListener('click', e => {
        const b = e.target.closest('[data-hint]'); if (!b) return;
        if (b.dataset.hint === 'x') { store.set('elya-hint-off', true); renderHint(); } else openSheet();
    });
    function renderNotif() {
        const box = $('#notif-box');
        const perm = window.Notification ? Notification.permission : 'default';
        if (isIOS && !installed() && !notifOn()) {
            box.innerHTML = `<p class="muted small">באייפון צריך קודם להוסיף את האפליקציה למסך הבית (בהמשך הדף), ולפתוח אותה משם.</p>`;
        } else if (!pushSupported) {
            box.innerHTML = `<p class="muted small">הדפדפן הזה לא תומך בהתראות.</p>`;
        } else if (notifOn()) {
            box.innerHTML = KINDS.map(([k, l]) => `<div class="row"><span>${l}</span><label class="switch"><input type="checkbox" data-pref="${k}" ${S.row.prefs?.[k] !== false ? 'checked' : ''}><i></i></label></div>`).join('')
                + `<div class="btns"><button data-n="test">שלח התראת בדיקה</button><button data-n="off" class="plain">כבה במכשיר הזה</button></div>`;
        } else if (perm === 'denied') {
            box.innerHTML = `<p class="small">ההתראות חסומות. בהגדרות הטלפון: אפליקציות ← Elyashop (או Chrome) ← התראות ← לאשר. אחר כך לפתוח שוב.</p>`;
        } else {
            box.innerHTML = `<p class="muted small">התראה כשלקוח כותב, כשהבוט מעביר אליך שיחה, ועל הזמנות ותשלומים מהאתר.</p><div class="btns"><button data-n="on" class="primary">🔔 הפעל התראות</button></div>`;
        }
    }
    $('#notif-box').addEventListener('click', async e => {
        const b = e.target.closest('[data-n]'); if (!b) return;
        b.disabled = true;
        try {
            if (b.dataset.n === 'on') {
                if (!S.reg) throw new Error('הדפדפן לא תומך בהתראות');
                const perm = await Notification.requestPermission();
                if (perm !== 'granted') { toast('ההתראות לא אושרו', true); renderNotif(); return; }
                S.sub = await S.reg.pushManager.getSubscription() || await S.reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC) });
                await saveSub(S.sub);
                store.set('elya-push-off', false);
                toast('ההתראות הופעלו');
                await sendTest(true);
            } else if (b.dataset.n === 'off') {
                if (S.sub) { await db.from('push_subscriptions').delete().eq('endpoint', S.sub.endpoint); await S.sub.unsubscribe().catch(() => {}); }
                S.sub = null; S.row = null;
                store.set('elya-push-off', true);
                toast('ההתראות כובו במכשיר הזה');
            } else if (b.dataset.n === 'test') await sendTest(false);
        } catch (err) { toast(String(err?.message || err), true); }
        finally { b.disabled = false; renderNotif(); renderHint(); }
    });
    $('#notif-box').addEventListener('change', async e => {
        const c = e.target.closest('[data-pref]'); if (!c || !S.row) return;
        const prefs = { ...(S.row.prefs || {}), [c.dataset.pref]: c.checked };
        const { error } = await db.from('push_subscriptions').update({ prefs }).eq('id', S.row.id);
        if (error) { toast('השמירה נכשלה', true); c.checked = !c.checked; return; }
        S.row.prefs = prefs;
    });
    async function sendTest(quiet) {
        const { data, error } = await db.functions.invoke('push-send', { body: { action: 'test' } });
        const msg = await fnError(error, data);
        if (msg) { toast(msg, true); return; }
        if (!quiet) toast(data.sent ? 'נשלחה התראת בדיקה' : 'ההתראה לא נשלחה. נסה לכבות ולהפעיל מחדש.', !data.sent);
    }

    // ---------- התקנה ----------
    window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; renderInstall(); });
    window.addEventListener('appinstalled', () => { S.installEvt = null; renderInstall(); toast('האפליקציה הותקנה'); });
    function renderInstall() {
        const r = $('#install-row');
        if (installed()) { r.innerHTML = ''; return; }
        if (S.installEvt) r.innerHTML = `<button class="link-row" id="do-install">📲 התקן את האפליקציה במסך הבית</button>`;
        else if (isIOS) r.innerHTML = `<p class="small">📲 <b>התקנה באייפון:</b> ב-Safari לוחצים על כפתור השיתוף ⬆️, בוחרים "הוסף למסך הבית", ופותחים מהאייקון.</p>`;
        else if (isAndroid) r.innerHTML = `<p class="small">📲 <b>התקנה:</b> בתפריט של Chrome (⋮) בוחרים "התקנת אפליקציה".</p>`;
        else r.innerHTML = '';
    }
    document.addEventListener('click', e => {
        if (e.target.closest('#do-install') && S.installEvt) {
            S.installEvt.prompt();
            S.installEvt.userChoice.finally(() => { S.installEvt = null; renderInstall(); });
        }
    });

    // הודעות מה-Service Worker: התראה הגיעה / נלחצה
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', e => {
            if (e.data?.resubscribe) setupPush();
            else if (e.data?.open) location.hash = e.data.open;
            else if (e.data?.refresh) refresh();
        });
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#login').hidden && S.timer) refresh(); });

    boot();
})();
