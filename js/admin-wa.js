/* Elyashop — וואטסאפ ושיווק: שיחות הבוט, הגדרות הבוט, וסטודיו לכתיבת מודעות */
(function () {
    'use strict';
    const A = window.ELYA_ADMIN;
    if (!A) return;
    const { db, $, $$, esc, fmtDate, toast, fail, busy } = A;

    const BOT_DEFAULTS = {
        enabled: true, monthlyReplyCap: 900, humanPauseHours: 12, pauseOnShabbat: false, extraKnowledge: '',
        handoffMessage: 'אני מעביר את השיחה לצוות שלנו, נחזור אליך בהקדם 🙏', capReachedMessage: 'תודה על ההודעה! נחזור אליך בהקדם 🙏'
    };
    const CH_LABEL = { fb_ad: 'מודעה בפייסבוק/אינסטגרם', post: 'פוסט', story: 'סטורי', broadcast: 'הודעת תפוצה בוואטסאפ' };

    let wa = { convs: [], open: null, filter: '', sub: 'chats', bot: { ...BOT_DEFAULTS }, timer: null, loaded: false };

    // ---------- כללי ----------
    const timeAgo = d => {
        const m = Math.round((Date.now() - new Date(d)) / 60000);
        if (m < 1) return 'עכשיו';
        if (m < 60) return `לפני ${m} דק'`;
        if (m < 60 * 24) return `לפני ${Math.round(m / 60)} שע'`;
        return fmtDate(d);
    };
    const prettyPhone = p => /^972\d{8,9}$/.test(p) ? '0' + p.slice(3).replace(/(\d{2})(\d{3})(\d+)/, '$1-$2-$3') : p;
    const isPaused = c => c.mode === 'human' && c.human_until && new Date(c.human_until) > new Date();

    document.addEventListener('elya:ready', () => { loadBotConfig(); loadConvs(); });
    document.addEventListener('elya:tab', e => {
        clearInterval(wa.timer);
        if (e.detail === 'marketing') { renderProductChips(); return; }
        if (e.detail !== 'whatsapp') return;
        loadConvs();
        wa.timer = setInterval(() => { if (!document.hidden && wa.sub === 'chats') loadConvs(true); }, 20000);
    });

    $('#wa-seg').addEventListener('click', e => {
        const b = e.target.closest('[data-wa]'); if (!b) return;
        wa.sub = b.dataset.wa;
        $$('#wa-seg button').forEach(x => x.classList.toggle('on', x === b));
        $$('[data-wa-panel]').forEach(p => { p.hidden = p.dataset.waPanel !== wa.sub; });
        if (wa.sub === 'bot') renderBot();
    });

    // ---------- שיחות ----------
    async function loadConvs(quiet) {
        const { data, error } = await db.from('wa_conversations').select('*').order('updated_at', { ascending: false }).limit(300);
        if (error) { if (!quiet) fail(error, 'טעינת שיחות'); return; }
        const phones = data.map(c => c.phone);
        let last = new Map();
        if (phones.length) {
            const { data: msgs } = await db.from('wa_messages').select('phone,direction,body,created_at')
                .in('phone', phones).order('id', { ascending: false }).limit(1000);
            for (const m of msgs || []) if (!last.has(m.phone)) last.set(m.phone, m);
        }
        wa.convs = data.map(c => ({ ...c, last: last.get(c.phone) }));
        wa.loaded = true;
        renderConvs();
        renderKpis();
        const waiting = wa.convs.filter(isPaused).filter(c => c.handoff_reason).length;
        const badge = $('[data-badge="whatsapp"]'); if (badge) { badge.textContent = waiting; badge.hidden = !waiting; }
        if (wa.open) renderThread(wa.open, true);
    }
    async function renderKpis() {
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
        const { count } = await db.from('wa_messages').select('id', { count: 'exact', head: true })
            .eq('direction', 'out_bot').gte('created_at', monthStart.toISOString());
        const cap = Number(wa.bot.monthlyReplyCap || 900);
        const used = count || 0;
        const week = Date.now() - 7 * 864e5;
        const active = wa.convs.filter(c => c.last_customer_at && new Date(c.last_customer_at) > week).length;
        const waiting = wa.convs.filter(c => isPaused(c) && c.handoff_reason).length;
        $('#wa-kpis').innerHTML = `
            <div class="kpi"><div class="lbl">מחכות לך</div><div class="val" style="color:${waiting ? 'var(--red)' : 'inherit'}">${waiting}</div><div class="muted small">שיחות שהבוט העביר אליך</div></div>
            <div class="kpi"><div class="lbl">שיחות השבוע</div><div class="val">${active}</div><div class="muted small">לקוחות שכתבו ב-7 ימים</div></div>
            <div class="kpi"><div class="lbl">תשובות בוט החודש</div><div class="val">${used.toLocaleString('he-IL')}<span class="muted small"> / ${cap}</span></div>
                <div class="wa-meter"><i style="width:${Math.min(100, Math.round(used / Math.max(cap, 1) * 100))}%;${used >= cap * .85 ? 'background:var(--honey)' : ''}"></i></div></div>`;
        $('#wa-status').textContent = wa.bot.enabled === false ? '⏸️ הבוט כבוי' : '🟢 הבוט פעיל';
    }
    function renderConvs() {
        const q = $('#wa-search').value.trim().toLowerCase();
        const list = wa.convs.filter(c => {
            if (wa.filter === 'human' && !isPaused(c)) return false;
            if (wa.filter === 'bot' && isPaused(c)) return false;
            return !q || (c.name || '').toLowerCase().includes(q) || c.phone.includes(q.replace(/\D/g, '') || q);
        });
        $('#wa-convs').innerHTML = list.length ? list.map(c => {
            const l = c.last;
            const who = l ? (l.direction === 'in' ? '' : l.direction === 'out_bot' ? '🤖 ' : 'אתה: ') : '';
            return `<button type="button" class="wa-conv ${wa.open === c.phone ? 'on' : ''}" data-phone="${esc(c.phone)}">
                <span class="wa-avatar">${c.phone.startsWith('web:') ? '🌐' : esc((c.name || '?').trim().charAt(0) || '?')}</span>
                <span class="wa-conv-main">
                    <span class="wa-conv-top"><b>${esc(c.name || prettyPhone(c.phone))}</b><small class="muted">${l ? esc(timeAgo(l.created_at)) : ''}</small></span>
                    <span class="wa-conv-last muted">${esc(who + (l ? l.body : '')).slice(0, 80)}</span>
                    ${isPaused(c) ? `<span class="pill new" style="margin-top:.2rem">${c.handoff_reason ? 'ממתינה לך' : 'אתה בשיחה'}</span>` : ''}
                </span>
            </button>`;
        }).join('') : `<p class="muted small">${wa.loaded ? 'אין שיחות עדיין. כשלקוחות יכתבו לוואטסאפ של החנות, הן יופיעו כאן.' : 'טוען…'}</p>`;
    }
    $('#wa-search').addEventListener('input', renderConvs);
    $('#wa-refresh').addEventListener('click', e => busy(e.target, () => loadConvs()));
    $('#wa-filter').addEventListener('click', e => {
        const b = e.target.closest('[data-f]'); if (!b) return;
        wa.filter = b.dataset.f;
        $$('#wa-filter button').forEach(x => x.classList.toggle('on', x === b));
        renderConvs();
    });
    $('#wa-convs').addEventListener('click', e => {
        const b = e.target.closest('[data-phone]'); if (!b) return;
        wa.open = b.dataset.phone;
        renderConvs();
        renderThread(wa.open);
    });

    async function renderThread(phone, quiet) {
        const c = wa.convs.find(x => x.phone === phone);
        if (!c) return;
        const box = $('#wa-thread');
        const draft = $('#wa-reply', box)?.value || '';
        const [{ data: msgs, error }] = await Promise.all([
            db.from('wa_messages').select('*').eq('phone', phone).order('id', { ascending: true }).limit(300),
            window.ElyaWaRich ? window.ElyaWaRich.load(db) : null,
        ]);
        if (error) { if (!quiet) fail(error, 'טעינת השיחה'); return; }
        const paused = isPaused(c);
        const web = c.phone.startsWith('web:');
        const last24 = web || c.last_customer_at && (Date.now() - new Date(c.last_customer_at)) < 24 * 3600e3;
        box.innerHTML = `
            <div class="wa-thread-head">
                <div><b>${esc(web ? '🌐 ' + (c.name || 'מבקר באתר') : (c.name || prettyPhone(c.phone)))}</b> <span class="muted small" dir="ltr">${web ? (c.contact_phone ? esc(String(c.contact_phone).replace(/^972/, '0')) : '') : esc(prettyPhone(c.phone))}</span>
                    ${/^\d+$/.test(c.phone) ? `<a class="small" href="https://wa.me/${esc(c.phone)}" target="_blank" rel="noopener">פתיחה בוואטסאפ ↗</a>` : ''}</div>
                <button type="button" class="btn small ${paused ? 'primary' : ''}" id="wa-toggle">${paused ? '🤖 החזר לבוט' : '✋ אני לוקח את השיחה'}</button>
            </div>
            ${paused ? `<div class="wa-note">${c.handoff_reason ? `<b>הבוט העביר אליך:</b> ${esc(c.handoff_reason)}<br>` : ''}הבוט שותק בשיחה הזו עד ${esc(fmtDate(c.human_until))}.</div>` : ''}
            <div class="wa-msgs" id="wa-msgs">${(msgs || []).map(m => `
                <div class="wa-msg ${m.direction}">
                    ${m.direction === 'out_bot' ? '<small>🤖 הבוט</small>' : m.direction === 'out_owner' ? '<small>אתה</small>' : ''}
                    <div class="wa-body">${(window.ElyaWaRich && window.ElyaWaRich.body(m)) || esc(m.body)}</div>
                    <small class="muted">${esc(fmtDate(m.created_at))}${m.meta && m.meta.send_error ? ' · ⚠️ לא נשלח' : ''}</small>
                </div>`).join('')}</div>
            <form id="wa-reply-form" class="wa-reply">
                <textarea id="wa-reply" rows="2" placeholder="${web ? 'התשובה תופיע ללקוח בצ\'אט באתר' : last24 ? 'כתוב תשובה ללקוח… (הבוט ישתוק בשיחה הזו)' : 'עברו 24 שעות מההודעה האחרונה של הלקוח. WhatsApp מאפשר עכשיו רק לפתוח בוואטסאפ ולכתוב משם.'}" ${last24 ? '' : 'disabled'}>${esc(draft)}</textarea>
                <button class="btn primary" type="submit" ${last24 ? '' : 'disabled'}>שליחה</button>
            </form>`;
        const list = $('#wa-msgs', box); list.scrollTop = list.scrollHeight;
        $('#wa-toggle', box).addEventListener('click', e => busy(e.target, async () => {
            const patch = isPaused(c)
                ? { mode: 'bot', human_until: null, handoff_reason: null }
                : { mode: 'human', human_until: new Date(Date.now() + 7 * 864e5).toISOString(), handoff_reason: null };
            const { error: er } = await db.from('wa_conversations').update({ ...patch, updated_at: new Date().toISOString() }).eq('phone', phone);
            if (er) return fail(er, 'עדכון השיחה');
            toast(patch.mode === 'bot' ? 'הבוט חזר לענות בשיחה הזו' : 'הבוט לא יענה בשיחה הזו שבוע');
            await loadConvs(true);
        }));
        $('#wa-reply-form', box).addEventListener('submit', e => {
            e.preventDefault();
            const text = $('#wa-reply', box).value.trim();
            if (!text) return;
            busy(e.submitter, async () => {
                let msg;
                if (phone.startsWith('web:')) {
                    const { error: er } = await db.rpc('admin_web_reply', { p_phone: phone, p_text: text });
                    msg = er && 'השליחה נכשלה';
                } else {
                    const { data, error: er } = await db.functions.invoke('wa-admin', { body: { action: 'send', phone, text } });
                    msg = er ? (await er.context?.json?.().catch(() => null))?.error || er.message : data?.error;
                }
                if (msg) { toast(msg, true); return; }
                $('#wa-reply', box).value = '';
                toast('נשלח');
                await loadConvs(true);
            });
        });
    }

    // ---------- הגדרות הבוט ----------
    async function loadBotConfig() {
        const { data } = await db.from('site_config').select('value').eq('key', 'whatsapp_bot').maybeSingle();
        wa.bot = { ...BOT_DEFAULTS, ...(data?.value || {}) };
        renderBot();
    }
    function renderBot() {
        const b = wa.bot;
        $('#wb-enabled').checked = b.enabled !== false;
        $('#wb-pauseOnShabbat').checked = !!b.pauseOnShabbat;
        ['monthlyReplyCap', 'humanPauseHours', 'handoffMessage', 'capReachedMessage', 'extraKnowledge'].forEach(k => { $('#wb-' + k).value = b[k] ?? ''; });
        const s = (A.state().settings) || {};
        const missing = [['deliveryTime', 'זמן אספקה'], ['warranty', 'משך האחריות']].filter(([k]) => !s[k] || String(s[k]).startsWith('['));
        $('#wb-missing').innerHTML = missing.length
            ? `<div class="wa-note">⚠️ חסר באתר: <b>${missing.map(m => m[1]).join(', ')}</b>. עד שתמלא, הבוט יעביר אליך כל שאלה על זה. <button type="button" class="link" data-goto="settings">למילוי בהגדרות ←</button></div>`
            : '';
    }
    $('#wa-bot-save').addEventListener('click', e => busy(e.target, async () => {
        const v = {
            ...wa.bot,
            enabled: $('#wb-enabled').checked,
            pauseOnShabbat: $('#wb-pauseOnShabbat').checked,
            monthlyReplyCap: Math.min(1000, Math.max(0, parseInt($('#wb-monthlyReplyCap').value, 10) || 0)),
            humanPauseHours: Math.min(168, Math.max(1, parseInt($('#wb-humanPauseHours').value, 10) || 12)),
            handoffMessage: $('#wb-handoffMessage').value.trim() || BOT_DEFAULTS.handoffMessage,
            capReachedMessage: $('#wb-capReachedMessage').value.trim() || BOT_DEFAULTS.capReachedMessage,
            extraKnowledge: $('#wb-extraKnowledge').value.trim().slice(0, 6000)
        };
        const { error } = await db.from('site_config').upsert({ key: 'whatsapp_bot', value: v, updated_at: new Date().toISOString() });
        if (error) return fail(error, 'שמירת הגדרות הבוט');
        wa.bot = v;
        renderKpis();
        toast('נשמר. הבוט משתמש בזה מההודעה הבאה');
    }));

    // ---------- סטודיו שיווק ----------
    function renderProductChips() {
        const box = $('#ms-products');
        if (box.dataset.done) return;
        const prods = (A.state().products || []).filter(p => p.active !== false);
        box.innerHTML = prods.map(p => `<button type="button" data-pid="${esc(p.id)}">${esc(p.name)}</button>`).join('');
        box.dataset.done = '1';
    }
    $('#ms-channels').addEventListener('click', e => { const b = e.target.closest('button'); if (b) b.classList.toggle('on'); });
    $('#ms-products').addEventListener('click', e => { const b = e.target.closest('button'); if (b) b.classList.toggle('on'); });

    $('#ms-go').addEventListener('click', e => {
        const channels = $$('#ms-channels .on').map(b => b.dataset.ch);
        if (!channels.length) { toast('בחר לפחות מקום פרסום אחד', true); return; }
        const body = {
            action: 'marketing', goal: $('#ms-goal').value, tone: $('#ms-tone').value.trim(), notes: $('#ms-notes').value.trim(),
            channels, productIds: $$('#ms-products .on').map(b => b.dataset.pid)
        };
        $('#ms-results').innerHTML = '<div class="card"><p class="muted">✍️ כותב… זה לוקח בערך 10–30 שניות.</p></div>';
        $('#ms-insights').innerHTML = '';
        busy(e.target, async () => {
            const { data, error } = await db.functions.invoke('wa-admin', { body });
            const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : data?.error;
            if (msg) { $('#ms-results').innerHTML = ''; toast(msg, true); return; }
            renderStudio(data);
        });
    });
    function renderStudio(data) {
        const ins = data.insights || [];
        $('#ms-insights').innerHTML = ins.length ? `<div class="card wa-insights"><h2>💡 מה לקוחות מחפשים</h2><ul>${ins.map(i => `<li>${esc(i)}</li>`).join('')}</ul></div>` : '';
        const groups = {};
        (data.items || []).forEach(it => { (groups[it.channel] = groups[it.channel] || []).push(it); });
        $('#ms-results').innerHTML = Object.entries(groups).map(([ch, items]) => `
            <div class="card"><h2>${esc(CH_LABEL[ch] || ch)}</h2>
                <div class="ms-grid">${items.map(it => `
                    <div class="ms-item">
                        ${it.headline ? `<b class="ms-head">${esc(it.headline)}</b>` : ''}
                        <div class="ms-text">${esc(it.text)}</div>
                        ${it.cta ? `<div class="ms-cta">${esc(it.cta)}</div>` : ''}
                        ${it.image ? `<div class="muted small">🖼️ רעיון לתמונה: ${esc(it.image)}</div>` : ''}
                        <button type="button" class="btn small" data-copy="${esc([it.headline, it.text, it.cta].filter(Boolean).join('\n\n'))}">📋 העתקה</button>
                    </div>`).join('')}</div>
            </div>`).join('') || '<div class="card"><p class="muted">לא התקבלו טקסטים. נסה שוב.</p></div>';
    }
    $('#ms-results').addEventListener('click', async e => {
        const b = e.target.closest('[data-copy]'); if (!b) return;
        try { await navigator.clipboard.writeText(b.dataset.copy); toast('הועתק'); }
        catch { toast('לא הצלחתי להעתיק. סמן את הטקסט והעתק ידנית', true); }
    });

    // ---------- נסה את הבוט (בלי וואטסאפ) ----------
    const sim = { msgs: [], busy: false };
    function renderSim(typing) {
        const box = $('#sim-msgs');
        if (!sim.msgs.length && !typing) { box.innerHTML = '<p class="muted small" style="margin:auto;text-align:center">למשל: "יש לי 2 מתגים בקופסה, מה מתאים?" או "מתי ההזמנה שלי תגיע?"</p>'; return; }
        box.innerHTML = sim.msgs.map(m => `<div class="wa-msg ${m.from === 'customer' ? 'in' : 'out_bot'}"><div class="wa-body">${esc(m.text)}</div>${
            m.note ? `<small class="${m.handoff ? 'wa-sim-handoff' : 'muted'}">${esc(m.note)}</small>` : ''}</div>`).join('')
            + (typing ? '<div class="wa-msg out_bot"><div class="wa-body muted">מקליד…</div></div>' : '');
        box.scrollTop = box.scrollHeight;
    }
    $('#sim-form').addEventListener('submit', async e => {
        e.preventDefault();
        const text = $('#sim-text').value.trim();
        if (!text || sim.busy) return;
        sim.busy = true; $('#sim-send').disabled = true;
        sim.msgs.push({ from: 'customer', text });
        $('#sim-text').value = '';
        renderSim(true);
        try {
            const body = { action: 'simulate', phone: $('#sim-phone').value.trim(), messages: sim.msgs.map(m => ({ from: m.from, text: m.text })) };
            const { data, error } = await db.functions.invoke('wa-admin', { body });
            const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : data?.error;
            if (msg) { sim.msgs.pop(); $('#sim-text').value = text; toast(msg, true); return; }
            sim.msgs.push({
                from: 'bot', text: data.reply, handoff: !!data.handoff,
                note: data.handoff ? `🙋 כאן הבוט היה מעביר אליך את השיחה ושולח לך מייל${data.reason ? `: ${data.reason}` : ''}` : ''
            });
        } catch (err) { sim.msgs.pop(); $('#sim-text').value = text; toast(String(err?.message || err), true); }
        finally { sim.busy = false; $('#sim-send').disabled = false; renderSim(false); $('#sim-text').focus(); }
    });
    $('#sim-text').addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#sim-form').requestSubmit(); }
    });
    $('#sim-clear').addEventListener('click', () => { sim.msgs = []; renderSim(false); });
})();
