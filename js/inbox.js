/* Elyashop צ'אטים — אפליקציית הוואטסאפ של החנות (שיחות, תשובות, הבוט והתראות) */
(function () {
    'use strict';
    const cfg = window.ELYA_CONFIG || {};
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const VAPID_PUBLIC = 'BGDrclNBxqhxkeJMMCO5kFMe1NB0X2_gKNHnciKCn7qVflDz4rSUzqyjSrOICIbyo4xmwIMYoSjNCYQLMynNF8M';
    const KINDS = [['handoff', '🙋 הבוט מעביר אליך שיחה'], ['wa_msg', '💬 כל הודעה חדשה מלקוח'], ['cart', '🛒 לקוח מהאתר הוסיף לסל ולא הזמין'], ['order', '📦 הזמנה חדשה באתר'], ['paid', '💳 התקבל תשלום'], ['parcel', '🚚 עדכון על משלוחים'], ['stock', '⚠️ הוזמן מוצר שחסר במלאי']];
    const ua = navigator.userAgent;
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/.test(ua);
    const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

    const S = { convs: [], last: {}, counts: {}, labels: [], arch: false, filter: '', q: '', open: null, msgs: [], bot: {}, reg: null, sub: null, row: null, installEvt: null, timer: null, sending: false };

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
    const marked = () => store.get('elya-unread', {});
    const isUnread = c => !!(S.counts[c.phone] || marked()[c.phone]);
    const labelsOf = c => (c.labels || []).map(id => S.labels.find(l => l.id === id)).filter(Boolean);
    const lblHtml = l => `<span class="lbl" style="--c:${esc(l.color)}">${esc(l.name)}</span>`;
    const PALETTE = ['#53BDEB', '#7F66FF', '#FA6533', '#8696A0', '#027EB5', '#25D366', '#F15C6D', '#FFBC38', '#A5B337', '#DE5C89', '#00A884', '#C79ECC'];
    function setMarked(phone, on) { const m = marked(); if (on) m[phone] = true; else delete m[phone]; store.set('elya-unread', m); }
    function markSeen(phone) { const s = seen(); s[phone] = new Date().toISOString(); store.set('elya-seen', s); setMarked(phone, false); S.counts[phone] = 0; }
    const fnError = async (error, data) => error ? ((await error.context?.json?.().catch(() => null))?.error || error.message) : data?.error;

    window.ElyaDB = db;
    window.ElyaToast = (m, e) => toast(m, e);
    window.ElyaHasChat = p => S.convs.some(c => c.phone === p);
    // לקובץ inbox-shop.js (קטלוג, סל, התייעצות, שבת)
    window.ElyaInbox = {
        db, toast, fnError: (e, d) => fnError(e, d), state: S,
        reload: async () => { await loadAll(); if (S.open) await loadChat(S.open, true); },
        rerender: () => { if (!$('#list-view').hidden) renderList(); }
    };
    const shop = window.ElyaShop || null;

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
        await Promise.all([loadLabels(), loadAll(), loadBot(), loadSiteChat(), setupPush()]);
        if (shop && !boot._shop) { boot._shop = true; shop.init(); }
        if (window.ElyaOrders && !boot._orders) { boot._orders = true; window.ElyaOrders.init(); }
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
        // הודעות שלא נקראו: מהלקוח, אחרי הפעם האחרונה שפתחת את השיחה ואחרי התשובה האחרונה שלך
        const last = {}, counts = {}, sn = seen(), replied = {};
        for (const m of recent || []) {
            if (!last[m.phone]) last[m.phone] = m;
            if (m.direction === 'out_owner') replied[m.phone] = true;
            if (m.direction === 'in' && !replied[m.phone] && (!sn[m.phone] || new Date(m.created_at) > new Date(sn[m.phone]))) counts[m.phone] = (counts[m.phone] || 0) + 1;
        }
        S.last = last; S.counts = counts;
        S.convs = (convs || []).sort((a, b) => new Date(last[b.phone]?.created_at || b.updated_at) - new Date(last[a.phone]?.created_at || a.updated_at));
        if (!$('#list-view').hidden) renderList();
        updateBadge();
    }
    async function loadLabels() {
        const { data } = await db.from('site_config').select('value').eq('key', 'wa_labels').maybeSingle();
        S.labels = Array.isArray(data?.value) ? data.value : [];
    }
    async function loadBot() {
        const { data } = await db.from('site_config').select('value').eq('key', 'whatsapp_bot').maybeSingle();
        S.bot = data?.value || {};
        const on = S.bot.enabled !== false;
        $('#bot-enabled').checked = on;
        $('#bot-pill').textContent = on ? '🤖 הבוט פעיל' : '⏸️ הבוט כבוי';
        $('#bot-pill').className = 'bot-pill' + (on ? '' : ' off');
        if (shop) shop.settings(S.bot);
    }
    async function refresh() {
        await loadAll();
        if (S.open) await loadChat(S.open, true);
    }

    function updateBadge() {
        const n = S.convs.filter(c => !c.archived && isUnread(c)).length;
        const tb = $('#tab-badge'); tb.hidden = !n; tb.textContent = n > 99 ? '99+' : n;
        try { if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } catch { /* ignore */ }
        document.title = n ? `(${n}) Elyashop צ'אטים` : "Elyashop צ'אטים";
    }

    // ---------- רשימה ----------
    const waiting = c => paused(c) || (isWeb(c) && c.handoff_reason);
    function renderChips() {
        const pool = S.convs.filter(c => !c.archived);
        const un = pool.filter(isUnread).length;
        const sp = shop ? shop.shabPhones() : new Set();
        const chips = [['', 'הכול'], ['unread', 'לא נקראו' + (un ? ' ' + un : '')], ['star', 'מועדפים'], ['wait', 'ממתינים לך'], ...(sp.size ? [['shab', '🕯️ כתבו בשבת ' + sp.size]] : [])]
            .map(([f, l]) => `<button data-f="${f}" class="${S.filter === f ? 'on' : ''}">${esc(l)}</button>`);
        for (const l of S.labels) chips.push(`<button data-f="L:${esc(l.id)}" class="${S.filter === 'L:' + l.id ? 'on' : ''}"><i style="background:${esc(l.color)}"></i>${esc(l.name)}</button>`);
        chips.push('<button data-f="+" class="add" aria-label="ניהול תוויות">+</button>');
        $('#filters').innerHTML = chips.join('');
    }
    function renderList() {
        $('#list-title').textContent = S.arch ? 'בארכיון' : "צ'אטים";
        $('#arch-back').hidden = !S.arch;
        $('#bot-pill').hidden = S.arch;
        $('#filters').hidden = S.arch;
        if (!S.arch) renderChips();
        const q = S.q.trim().toLowerCase();
        const rows = S.convs.filter(c => {
            if (!!c.archived !== S.arch) return false;
            if (!S.arch) {
                if (S.filter === 'unread' && !isUnread(c)) return false;
                if (S.filter === 'star' && !c.starred) return false;
                if (S.filter === 'wait' && !waiting(c)) return false;
                if (S.filter === 'shab' && !(shop && shop.shabPhones().has(c.phone))) return false;
                if (S.filter.startsWith('L:') && !(c.labels || []).includes(S.filter.slice(2))) return false;
            }
            if (q && !(`${c.name || ''} ${c.phone} ${prettyPhone(c.phone)} ${labelsOf(c).map(l => l.name).join(' ')}`.toLowerCase().includes(q))) return false;
            return true;
        });
        const ul = $('#convs');
        const archived = S.convs.filter(c => c.archived);
        const archUn = archived.filter(isUnread).length;
        const archRow = !S.arch && archived.length && !q && !S.filter
            ? `<li class="arch-row"><button data-arch="1"><span class="avatar"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/></svg></span><span class="mid"><span class="line1"><b>בארכיון</b><span class="count">${archUn || archived.length}</span></span></span></button></li>` : '';
        if (!rows.length) {
            const why = S.arch ? 'אין שיחות בארכיון' : !S.convs.length ? 'עוד אין שיחות. כשלקוח יכתוב לוואטסאפ של החנות, השיחה תופיע כאן.'
                : S.filter === 'unread' ? 'אין הודעות שלא נקראו' : S.filter === 'star' ? 'עוד אין מועדפים. לחיצה ארוכה על שיחה ← מועדפים.'
                : S.filter.startsWith('L:') ? 'אין שיחות עם התווית הזו. לחיצה ארוכה על שיחה ← תוויות.' : 'אין שיחות שמתאימות';
            ul.innerHTML = archRow + `<li class="empty">${esc(why)}</li>`;
            return;
        }
        ul.innerHTML = archRow + rows.map(c => {
            const l = S.last[c.phone];
            const out = l && l.direction !== 'in';
            const who = !l ? '' : l.direction === 'out_bot' ? '🤖 ' : '';
            const failed = l && l.meta && (l.meta.send_error || l.meta.status === 'failed');
            const unread = isUnread(c), n = S.counts[c.phone] || 0;
            const tag = isWeb(c) ? (c.handoff_reason ? '<span class="tag wait">ממתין לך</span>' : '<span class="tag web">אתר</span>') : paused(c) ? (c.handoff_reason ? '<span class="tag wait">ממתין לך</span>' : '<span class="tag you">אתה עונה</span>') : '';
            const lbls = labelsOf(c);
            return `<li><button data-phone="${esc(c.phone)}" class="${unread ? 'unread' : ''}">
                <span class="avatar">${initials(c)}</span>
                <span class="mid"><span class="line1"><b>${esc(nameOf(c))}</b><time>${esc(shortTime(l?.created_at || c.updated_at))}</time></span>
                <span class="line2"><span class="prev">${failed ? '⚠️ ' : out ? '<span class="tick">✓✓</span> ' : ''}${esc(who)}${esc(l?.body || '')}</span>${tag}${c.starred ? '<span class="star">★</span>' : ''}${unread ? `<i class="cnt${n ? '' : ' dot'}">${n ? (n > 99 ? '99+' : n) : ''}</i>` : ''}</span>
                ${lbls.length ? `<span class="lbls">${lbls.map(lblHtml).join('')}</span>` : ''}</span>
            </button></li>`;
        }).join('');
    }
    // לחיצה ארוכה (או קליק ימני) על שיחה פותחת את תפריט הפעולות
    let hold = null, heldAt = 0;
    const justHeld = () => Date.now() - heldAt < 900;
    $('#convs').addEventListener('pointerdown', e => {
        heldAt = 0;
        const b = e.target.closest('[data-phone]'); if (!b || e.button > 0) return;
        clearTimeout(hold?.t);
        hold = { x: e.clientX, y: e.clientY, t: setTimeout(() => { hold = null; heldAt = Date.now(); b.classList.add('held'); try { navigator.vibrate?.(15); } catch { /* ignore */ } openActions(b.dataset.phone); setTimeout(() => b.classList.remove('held'), 300); }, 480) };
    });
    const cancelHold = e => { if (hold && (!e || e.type !== 'pointermove' || Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10)) { clearTimeout(hold.t); hold = null; } };
    ['pointerup', 'pointercancel', 'pointermove'].forEach(t => $('#convs').addEventListener(t, cancelHold));
    $('#convs').addEventListener('scroll', () => cancelHold(), { passive: true });
    $('#convs').addEventListener('contextmenu', e => {
        const b = e.target.closest('[data-phone]'); if (!b) return;
        e.preventDefault();
        cancelHold();
        if (!justHeld()) { heldAt = Date.now(); openActions(b.dataset.phone); }
    });
    $('#convs').addEventListener('click', e => {
        if (justHeld()) { e.preventDefault(); return; }
        if (e.target.closest('[data-arch]')) { location.hash = 'archive'; return; }
        const b = e.target.closest('[data-phone]');
        if (b) location.hash = encodeURIComponent(b.dataset.phone);
    });
    $('#search').addEventListener('input', e => { S.q = e.target.value; renderList(); });
    $('#filters').addEventListener('click', e => {
        const b = e.target.closest('[data-f]'); if (!b) return;
        if (b.dataset.f === '+') { openLabelManager(); return; }
        S.filter = S.filter === b.dataset.f && b.dataset.f ? '' : b.dataset.f;
        renderList();
        if (S.filter) b.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    });
    $('#arch-back').addEventListener('click', () => { location.hash = ''; });

    // ---------- פעולות על שיחה ----------
    const convOf = phone => S.convs.find(c => c.phone === phone) || (S.conv && S.conv.phone === phone ? S.conv : null);
    let sheetAt = 0;
    function openSheetEl(id, html) { $(id + ' .sheet-card').innerHTML = html; $(id).hidden = false; sheetAt = Date.now(); }
    function closeSheetEl(id) { $(id).hidden = true; }
    // אחרי לחיצה ארוכה הטלפון שולח "קליק" כשמרימים את האצבע: לא לסגור את התפריט בגללו
    ['#act-sheet', '#profile-sheet'].forEach(id => $(id).addEventListener('click', e => { if ((e.target.id === id.slice(1) && Date.now() - sheetAt > 700) || e.target.closest('[data-close]')) closeSheetEl(id); }));
    function openActions(phone) {
        const c = convOf(phone); if (!c) return;
        const unread = isUnread(c);
        openSheetEl('#act-sheet', `<div class="act-title"><span class="avatar">${initials(c)}</span><b>${esc(nameOf(c))}</b><button class="icon" data-close aria-label="סגירה">✕</button></div>
            <button class="act" data-act="star"><span class="ai">${c.starred ? '☆' : '⭐'}</span>${c.starred ? 'הסר מהמועדפים' : 'הוסף למועדפים'}</button>
            <button class="act" data-act="labels"><span class="ai">🏷️</span>תוויות${labelsOf(c).length ? ` <span class="lbls">${labelsOf(c).map(lblHtml).join('')}</span>` : ''}</button>
            <button class="act" data-act="arch"><span class="ai">🗄️</span>${c.archived ? 'הוצא מהארכיון' : 'העבר לארכיון'}</button>
            ${S.open === phone ? '' : `<button class="act" data-act="read"><span class="ai">${unread ? '✓' : '●'}</span>${unread ? 'סמן כנקרא' : 'סמן כלא נקרא'}</button>`}`);
        $('#act-card').dataset.phone = phone;
    }
    async function patchConv(phone, patch, okMsg) {
        const c = convOf(phone);
        const before = {}; for (const k in patch) before[k] = c[k];
        Object.assign(c, patch);
        renderList(); if (S.open === phone) renderChatLabels();
        const { error } = await db.from('wa_conversations').update(patch).eq('phone', phone);
        if (error) { Object.assign(c, before); renderList(); if (S.open === phone) renderChatLabels(); toast('השמירה נכשלה', true); return false; }
        if (okMsg) toast(okMsg);
        return true;
    }
    $('#act-sheet').addEventListener('click', async e => {
        const b = e.target.closest('[data-act]'); if (!b) return;
        const phone = $('#act-card').dataset.phone, c = convOf(phone); if (!c) return;
        const act = b.dataset.act;
        if (act === 'labels') { openLabelPicker(phone); return; }
        if (act === 'manage') { openLabelManager(); return; }
        closeSheetEl('#act-sheet');
        if (act === 'star') { const st = !c.starred; await patchConv(phone, { starred: st }, st ? 'נוסף למועדפים' : 'הוסר מהמועדפים'); }
        else if (act === 'arch') {
            const toArch = !c.archived;
            if (await patchConv(phone, { archived: toArch }, toArch ? 'השיחה עברה לארכיון' : 'השיחה חזרה לצ\'אטים') && toArch && S.open === phone) location.hash = '';
        } else if (act === 'read') {
            if (isUnread(c)) markSeen(phone); else setMarked(phone, true);
            renderList(); updateBadge();
        }
    });
    function openLabelPicker(phone) {
        const c = convOf(phone);
        const on = new Set(c.labels || []);
        openSheetEl('#act-sheet', `<div class="sheet-head"><h2>תוויות</h2><button class="icon" data-close aria-label="סגירה">✕</button></div>
            <p class="muted small" style="margin:.2rem 0 .4rem">${esc(nameOf(c))}</p>
            ${S.labels.length ? S.labels.map(l => `<label class="lab-pick"><span class="sw" style="--c:${esc(l.color)}">🏷️</span><span>${esc(l.name)}</span><input type="checkbox" data-lab="${esc(l.id)}" ${on.has(l.id) ? 'checked' : ''}></label>`).join('') : '<p class="muted">עוד אין תוויות.</p>'}
            <button class="act" data-act="manage"><span class="ai">＋</span>תווית חדשה / עריכת תוויות</button>`);
        $('#act-card').dataset.phone = phone;
    }
    $('#act-sheet').addEventListener('change', async e => {
        const i = e.target.closest('[data-lab]'); if (!i) return;
        const phone = $('#act-card').dataset.phone, c = convOf(phone); if (!c) return;
        const set = new Set(c.labels || []);
        i.checked ? set.add(i.dataset.lab) : set.delete(i.dataset.lab);
        if (!(await patchConv(phone, { labels: [...set] }))) i.checked = !i.checked;
    });

    // ---------- ניהול תוויות ----------
    let draftLabels = [];
    function openLabelManager() {
        draftLabels = S.labels.map(l => ({ ...l }));
        renderLabelManager();
        $('#act-sheet').hidden = false; sheetAt = Date.now();
    }
    function renderLabelManager(pickFor) {
        $('#act-card').innerHTML = `<div class="sheet-head"><h2>ניהול תוויות</h2><button class="icon" data-close aria-label="סגירה">✕</button></div>
            <p class="muted small" style="margin:.2rem 0 .3rem">התוויות עוזרות לסדר לקוחות: לקוח חדש, הזמין, לחזור אליו. לחיצה על העיגול מחליפה צבע.</p>
            <div id="lab-list">${draftLabels.map((l, i) => `<div class="lab-edit"><button class="sw" type="button" data-color="${i}" style="--c:${esc(l.color)}" aria-label="צבע"></button><input type="text" data-name="${i}" value="${esc(l.name)}" maxlength="24" placeholder="שם התווית"><button class="icon" type="button" data-del="${i}" aria-label="מחיקה">🗑️</button></div>
                ${pickFor === i ? `<div class="palette">${PALETTE.map(c => `<button type="button" data-pick="${c}" style="--c:${c}" class="${c === l.color ? 'on' : ''}" aria-label="${c}"></button>`).join('')}</div>` : ''}`).join('')}</div>
            <button class="act" type="button" data-lab-add><span class="ai">＋</span>תווית חדשה</button>
            <div class="btns"><button class="primary" type="button" data-lab-save>שמירה</button><button class="plain" type="button" data-close>ביטול</button></div>`;
        $('#act-card').dataset.pick = pickFor ?? '';
    }
    $('#act-sheet').addEventListener('input', e => { const i = e.target.closest('[data-name]'); if (i) draftLabels[+i.dataset.name].name = i.value; });
    $('#act-sheet').addEventListener('click', async e => {
        const t = e.target;
        if (t.closest('[data-color]')) { const i = +t.closest('[data-color]').dataset.color; renderLabelManager(String(i) === $('#act-card').dataset.pick ? undefined : i); return; }
        if (t.closest('[data-pick]')) { draftLabels[+$('#act-card').dataset.pick].color = t.closest('[data-pick]').dataset.pick; renderLabelManager(); return; }
        if (t.closest('[data-del]')) {
            const i = +t.closest('[data-del]').dataset.del, l = draftLabels[i];
            const used = S.convs.filter(c => (c.labels || []).includes(l.id)).length;
            if (used && !confirm(`התווית "${l.name}" מסומנת על ${used} שיחות. למחוק אותה?`)) return;
            draftLabels.splice(i, 1); renderLabelManager(); return;
        }
        if (t.closest('[data-lab-add]')) {
            draftLabels.push({ id: 'l' + Date.now().toString(36), name: '', color: PALETTE[draftLabels.length % PALETTE.length] });
            renderLabelManager();
            const ins = $$('#lab-list [data-name]'); ins[ins.length - 1]?.focus();
            return;
        }
        if (t.closest('[data-lab-save]')) {
            const clean = draftLabels.map(l => ({ id: l.id, name: l.name.trim().slice(0, 24), color: l.color })).filter(l => l.name);
            t.disabled = true;
            const { error } = await db.from('site_config').upsert({ key: 'wa_labels', value: clean, updated_at: new Date().toISOString() });
            t.disabled = false;
            if (error) { toast('השמירה נכשלה', true); return; }
            S.labels = clean;
            if (S.filter.startsWith('L:') && !clean.some(l => 'L:' + l.id === S.filter)) S.filter = '';
            closeSheetEl('#act-sheet'); toast('התוויות נשמרו');
            renderList(); if (S.open) renderChatLabels(); if (!$('#tools-view').hidden) renderTools();
        }
    });

    // ---------- ניווט ----------
    function setTab(tab) {
        document.body.classList.toggle('tabs', !!tab);
        $('#tabbar').hidden = !tab;
        $$('#tabbar a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
    }
    function route() {
        const h = decodeURIComponent(location.hash.slice(1));
        $$('.sheet').forEach(x => { if (x.id !== 'settings' && x.id !== 'contact-sheet') x.hidden = true; });
        $('#tools-view').hidden = true;
        window.ElyaOrders && window.ElyaOrders.hide();
        if (h.startsWith('crm')) {
            S.open = null;
            $('#chat-view').hidden = true; $('#list-view').hidden = true;
            setTab('crm');
            window.ElyaCRM && window.ElyaCRM.show(h);
            return;
        }
        window.ElyaCRM && window.ElyaCRM.hide();
        if (h === 'orders') {
            S.open = null;
            $('#chat-view').hidden = true; $('#list-view').hidden = true;
            setTab('orders');
            window.ElyaOrders && window.ElyaOrders.show();
            return;
        }
        if (h === 'wait') { S.filter = 'wait'; history.replaceState(null, '', location.pathname); }
        if (h === 'tools') {
            S.open = null;
            $('#chat-view').hidden = true; $('#list-view').hidden = true;
            $('#tools-view').hidden = false;
            setTab('tools');
            renderTools();
            return;
        }
        const phone = h;
        if (phone && phone !== 'archive' && phone !== 'wait' && /^[\w.:+-]+$/.test(phone)) { setTab(null); openChat(phone); }
        else {
            S.open = null;
            S.arch = phone === 'archive';
            $('#chat-view').hidden = true;
            $('#list-view').hidden = false;
            setTab(S.arch ? null : 'chats');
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
        markSeen(phone);
        updateBadge();
        if (changed) renderChat();
    }
    function renderChat() {
        const c = S.conv, msgs = S.msgs;
        $('#chat-avatar').innerHTML = initials(c);
        $('#chat-name').textContent = nameOf(c);
        $('#chat-sub').textContent = c.name ? prettyPhone(c.phone) : '';
        renderChatLabels();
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
        // WhatsApp lets us write only within 24 hours of the customer's last message: warn when little time is left.
        const left = 24 * 3600e3 - lastIn;
        const soon = !isWeb(c) && can && left < 4 * 3600e3 ? `⏳ נשארו ${Math.floor(left / 3600e3)}:${String(Math.floor(left % 3600e3 / 60e3)).padStart(2, '0')} שעות לענות לו. ` : '';
        $('#reply').placeholder = isWeb(c) ? 'התשובה תופיע ללקוח בצ\'אט באתר' : can ? soon + (p ? 'הודעה' : 'הודעה (הבוט ישתוק בשיחה הזו)') : 'עברו 24 שעות מההודעה האחרונה של הלקוח. אפשר לכתוב לו רק מוואטסאפ.';
        $('#composer .send').disabled = !can;
        if (shop) shop.chat();
        if (window.ElyaOrders) window.ElyaOrders.chat();
    }
    function renderChatLabels() {
        const c = S.conv; if (!c) return;
        const l = labelsOf(c);
        $('#chat-labels').innerHTML = (c.starred ? '<span class="lbl" style="--c:#FFBC38">★ מועדף</span>' : '') + l.map(lblHtml).join('');
    }
    $('#chat-menu').addEventListener('click', () => { if (S.open) openActions(S.open); });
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

    // ---------- כלים ----------
    const VERTICALS = [['RETAIL', 'קמעונאות וחנויות'], ['APPAREL', 'ביגוד'], ['PROF_SERVICES', 'שירותים מקצועיים'], ['ENTERTAIN', 'בידור'], ['EDU', 'חינוך'], ['EVENT_PLAN', 'אירועים'], ['FINANCE', 'פיננסים'], ['GROCERY', 'מזון ומכולת'], ['HEALTH', 'בריאות'], ['HOTEL', 'אירוח'], ['AUTO', 'רכב'], ['BEAUTY', 'יופי וטיפוח'], ['RESTAURANT', 'מסעדות'], ['TRAVEL', 'תיירות'], ['NONPROFIT', 'ללא מטרות רווח'], ['OTHER', 'אחר']];
    const tool = (href, icon, title, sub, attrs = '') => `<${href ? `a href="${href}"` : 'button type="button"'} class="tool" ${attrs}><span class="ti2">${icon}</span><span class="tt"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span><span class="chev">‹</span></${href ? 'a' : 'button'}>`;
    async function renderTools() {
        const box = $('#tools-body');
        const r = store.get('elya-range', { k: '7d' });
        box.innerHTML = `<div class="stock-slot" hidden></div><h2>ביצועים <small id="range-label"></small></h2>
            <div class="chips range-chips" id="range-chips">${RANGES.map(([k, l]) => `<button type="button" data-range="${k}" class="${r.k === k ? 'on' : ''}">${l}</button>`).join('')}</div>
            <div class="range-custom" id="range-custom" ${r.k === 'custom' ? '' : 'hidden'}><label>מ-<input type="date" id="range-from" value="${esc(r.from || '')}"></label><label>עד<input type="date" id="range-to" value="${esc(r.to || '')}"></label></div>
            <div class="stats" id="stats">${['שיחות חדשות', 'הודעות מלקוחות', 'תשובות של הבוט', 'סלים שנבנו', 'הזמנות מווטסאפ', 'הכנסות מווטסאפ'].map(t => `<div class="stat"><b>…</b><span>${t}</span></div>`).join('')}</div>
            <div id="shop-slot"></div>
            <h2>העסק</h2>
            <div class="tool-list">
                ${tool('', '🏪', 'פרופיל העסק', 'תמונה, תיאור, כתובת, אתר. מתעדכן בווטסאפ', 'data-tool="profile"')}
                ${tool('', '🏷️', 'תוויות', S.labels.length ? S.labels.map(l => esc(l.name)).join(' · ') : 'לסדר לקוחות לפי שלב', 'data-tool="labels"')}
                ${tool('', '🤖', 'הבוט', 'מכסה חודשית, הודעות קבועות, מה הבוט יודע, ולנסות אותו', 'data-tool="bot"')}
                ${tool('', '⚙️', 'הגדרות והתראות', 'להפעיל או לכבות את הבוט, שבת, התראות בטלפון', 'data-tool="settings"')}
            </div>
            <h2>צמיחה</h2>
            <div class="tool-list">
                ${tool('', '📣', 'מודעות לווטסאפ', 'בוחרים מוצר, ה-AI כותב, רואים איך זה ייראה. הבוט מזהה מאיזו מודעה הגיעו', 'data-tool="ads"')}
                ${tool('#crm/msgs', '📨', 'רשימת תפוצה', 'הודעה לכמה לקוחות, אחד-אחד, לפי חוק הספאם')}
            </div>
            <p class="empty small" style="padding:1.2rem .5rem">הקטלוג של ווטסאפ לא זמין לחיבור הזה, אז הקטלוג כאן בנוי מהמוצרים באתר: בצ'אט, בכפתור + .</p>`;
        if (shop) shop.tools($('#shop-slot'));
        if (window.ElyaOrders) window.ElyaOrders.paintStock();
        loadStats();
    }
    // טווח התאריכים של הביצועים (לפי השעון של הטלפון)
    const RANGES = [['today', 'היום'], ['yesterday', 'אתמול'], ['7d', '7 ימים'], ['30d', '30 ימים'], ['month', 'החודש'], ['lastmonth', 'החודש שעבר'], ['custom', 'טווח…']];
    const dayStart = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
    const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
    const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dmy = d => d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
    function rangeOf(r) {
        const today = dayStart(new Date());
        switch (r.k) {
            case 'today': return [today, addDays(today, 1), 'היום'];
            case 'yesterday': { const y = addDays(today, -1); return [y, today, 'אתמול · ' + dmy(y)]; }
            case '30d': return [addDays(today, -29), addDays(today, 1), '30 ימים אחרונים'];
            case 'month': { const a = new Date(today.getFullYear(), today.getMonth(), 1); return [a, addDays(today, 1), a.toLocaleDateString('he-IL', { month: 'long' })]; }
            case 'lastmonth': { const a = new Date(today.getFullYear(), today.getMonth() - 1, 1), b = new Date(today.getFullYear(), today.getMonth(), 1); return [a, b, a.toLocaleDateString('he-IL', { month: 'long', year: 'numeric' })]; }
            case 'custom': {
                let a = r.from ? dayStart(new Date(r.from + 'T00:00')) : addDays(today, -6), b = r.to ? dayStart(new Date(r.to + 'T00:00')) : today;
                if (a > b) [a, b] = [b, a];
                return [a, addDays(b, 1), sameDay(a, b) ? dmy(a) : `${dmy(a)}–${dmy(b)}`];
            }
            default: return [addDays(today, -6), addDays(today, 1), '7 ימים אחרונים'];
        }
    }
    let statsSeq = 0;
    async function loadStats() {
        const r = store.get('elya-range', { k: '7d' });
        const [from, to, label] = rangeOf(r);
        $('#range-label').textContent = label;
        if (shop) shop.range(from, to, label);
        $$('#stats .stat b').forEach(b => { b.textContent = '…'; });
        const since = from.toISOString(), until = to.toISOString(), seq = ++statsSeq;
        const n = q => q.gte('created_at', since).lt('created_at', until);
        const [cv, mi, mb, mc, od] = await Promise.all([
            n(db.from('wa_conversations').select('phone', { count: 'exact', head: true })),
            n(db.from('wa_messages').select('id', { count: 'exact', head: true }).eq('direction', 'in')),
            n(db.from('wa_messages').select('id', { count: 'exact', head: true }).eq('direction', 'out_bot')),
            n(db.from('wa_messages').select('phone,meta').not('meta->wa_cart', 'is', null)).limit(10000),
            n(db.from('orders').select('total,status').eq('source', 'whatsapp')).limit(5000)
        ]);
        if (seq !== statsSeq || !$('#stats')) return;
        const carts = new Set((mc.data || []).filter(x => Array.isArray(x.meta?.wa_cart) && x.meta.wa_cart.length).map(x => x.phone)).size;
        const orders = (od.data || []).filter(o => o.status !== 'cancelled');
        const money = v => '₪' + Math.round(v).toLocaleString('he-IL');
        const vals = [cv.count ?? '–', mi.count ?? '–', mb.count ?? '–', mc.error ? '–' : carts, od.error ? '–' : orders.length, od.error ? '–' : money(orders.reduce((a, o) => a + Number(o.total || 0), 0))];
        $$('#stats .stat b').forEach((b, i) => { b.textContent = vals[i]; });
    }
    $('#tools-body').addEventListener('click', e => {
        const b = e.target.closest('[data-range]'); if (!b) return;
        const r = store.get('elya-range', { k: '7d' });
        if (b.dataset.range === 'custom') {
            const today = dayStart(new Date());
            r.from = r.from || ymd(addDays(today, -6)); r.to = r.to || ymd(today);
            $('#range-from').value = r.from; $('#range-to').value = r.to;
        }
        r.k = b.dataset.range; store.set('elya-range', r);
        $$('#range-chips button').forEach(x => x.classList.toggle('on', x === b));
        $('#range-custom').hidden = r.k !== 'custom';
        loadStats();
    });
    $('#tools-body').addEventListener('change', e => {
        if (e.target.id !== 'range-from' && e.target.id !== 'range-to') return;
        const r = store.get('elya-range', { k: 'custom' });
        r.k = 'custom'; r.from = $('#range-from').value; r.to = $('#range-to').value; store.set('elya-range', r);
        loadStats();
    });
    $('#tools-body').addEventListener('click', e => {
        const t = e.target.closest('[data-tool]'); if (!t) return;
        if (t.dataset.tool === 'profile') openProfile();
        else if (t.dataset.tool === 'labels') openLabelManager();
        else if (t.dataset.tool === 'settings') openSheet();
        else if (t.dataset.tool === 'bot' && window.ElyaBot) window.ElyaBot.open();
        else if (t.dataset.tool === 'ads' && window.ElyaAds) window.ElyaAds.open();
    });

    // ---------- פרופיל העסק בווטסאפ ----------
    const P = { photo: null };
    async function openProfile() {
        P.photo = null;
        openSheetEl('#profile-sheet', '<div class="sheet-head"><h2>פרופיל העסק</h2><button class="icon" data-close aria-label="סגירה">✕</button></div><p class="empty">טוען מ-WhatsApp…</p>');
        const { data, error } = await db.functions.invoke('wa-admin', { body: { action: 'profile_get' } });
        const msg = await fnError(error, data);
        if ($('#profile-sheet').hidden) return;
        if (msg) { $('#profile-card').innerHTML = `<div class="sheet-head"><h2>פרופיל העסק</h2><button class="icon" data-close aria-label="סגירה">✕</button></div><p class="empty">לא הצלחתי לקרוא את הפרופיל מ-WhatsApp.<br><small>${esc(msg)}</small></p>`; return; }
        renderProfile(data.profile || {}, data.number || {});
    }
    function renderProfile(p, n) {
        const NS = { APPROVED: 'השם אושר', PENDING_REVIEW: 'השם בבדיקה אצל Meta', DECLINED: 'השם נדחה', EXPIRED: 'פג תוקף', NONE: '' };
        const w = p.websites || [];
        const fld = (id, label, val, max, area) => `<label class="fld">${label}${area ? `<textarea id="${id}" rows="3" maxlength="${max}">${esc(val || '')}</textarea>` : `<input id="${id}" value="${esc(val || '')}" maxlength="${max}" ${id === 'pf-email' ? 'type="email" dir="ltr"' : id.startsWith('pf-web') ? 'type="url" dir="ltr" placeholder="https://"' : ''}>`}<span class="count-hint" data-for="${id}"></span></label>`;
        $('#profile-card').innerHTML = `<div class="sheet-head"><h2>פרופיל העסק</h2><button class="icon" data-close aria-label="סגירה">✕</button></div>
            <div class="pf-photo">${p.profile_picture_url ? `<img id="pf-img" src="${esc(p.profile_picture_url)}" alt="">` : '<span class="ph" id="pf-img">🏪</span>'}
                <label>החלפת תמונה<input type="file" id="pf-file" accept="image/*" hidden></label></div>
            <div class="pf-name">${esc(n.verified_name || '')}<small>${esc(n.display_phone_number || '')}${NS[n.name_status] ? ' · ' + esc(NS[n.name_status]) : ''}</small></div>
            <p class="muted small" style="text-align:center;margin:.3rem 0 0">את שם העסק משנים רק דרך Meta, כי הם בודקים אותו.</p>
            ${fld('pf-about', 'אודות (שורה קצרה)', p.about, 139)}
            ${fld('pf-desc', 'תיאור העסק', p.description, 512, true)}
            ${fld('pf-addr', 'כתובת', p.address, 256)}
            ${fld('pf-email', 'אימייל', p.email, 128)}
            ${fld('pf-web1', 'אתר', w[0], 256)}
            ${fld('pf-web2', 'אתר נוסף (לא חובה)', w[1], 256)}
            <label class="fld">קטגוריה<select id="pf-vert">${VERTICALS.map(([k, l]) => `<option value="${k}" ${p.vertical === k ? 'selected' : ''}>${l}</option>`).join('')}${p.vertical && !VERTICALS.some(v => v[0] === p.vertical) ? `<option value="" selected>${esc(p.vertical)}</option>` : ''}</select></label>
            <div class="btns"><button class="primary" type="button" id="pf-save">שמירה בווטסאפ</button><button class="plain" type="button" data-close>ביטול</button></div>`;
        $$('#profile-card [maxlength]').forEach(countHint);
    }
    function countHint(el) { const h = $(`[data-for="${el.id}"]`); if (h) h.textContent = el.value.length > el.maxLength * .8 ? `${el.value.length}/${el.maxLength}` : ''; }
    $('#profile-sheet').addEventListener('input', e => { if (e.target.maxLength > 0) countHint(e.target); });
    $('#profile-sheet').addEventListener('change', async e => {
        if (e.target.id !== 'pf-file') return;
        const f = e.target.files[0]; if (!f) return;
        try {
            P.photo = await squareJpeg(f, 640);
            const img = $('#pf-img');
            img.outerHTML = `<img id="pf-img" src="${P.photo}" alt="">`;
        } catch { toast('לא הצלחתי לקרוא את התמונה', true); }
    });
    function squareJpeg(file, size) {
        return new Promise((res, rej) => {
            const url = URL.createObjectURL(file), img = new Image();
            img.onload = () => {
                const side = Math.min(img.width, img.height), c = document.createElement('canvas');
                c.width = c.height = size;
                const g = c.getContext('2d');
                g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
                g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
                URL.revokeObjectURL(url);
                res(c.toDataURL('image/jpeg', .88));
            };
            img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); };
            img.src = url;
        });
    }
    $('#profile-sheet').addEventListener('click', async e => {
        const b = e.target.closest('#pf-save'); if (!b) return;
        const v = id => $('#' + id).value.trim();
        if (!v('pf-about')) { toast('שורת "אודות" לא יכולה להיות ריקה', true); return; }
        const webs = [v('pf-web1'), v('pf-web2')].filter(Boolean).map(u => /^https?:\/\//.test(u) ? u : 'https://' + u);
        const profile = { about: v('pf-about'), description: v('pf-desc'), address: v('pf-addr'), email: v('pf-email'), websites: webs };
        if (v('pf-vert')) profile.vertical = v('pf-vert');
        b.disabled = true; b.textContent = 'שומר…';
        const { data, error } = await db.functions.invoke('wa-admin', { body: { action: 'profile_set', profile, photo: P.photo || undefined } });
        const msg = await fnError(error, data);
        b.disabled = false; b.textContent = 'שמירה בווטסאפ';
        if (msg) { toast(msg, true); return; }
        P.photo = null;
        closeSheetEl('#profile-sheet');
        toast('הפרופיל עודכן בווטסאפ');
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
