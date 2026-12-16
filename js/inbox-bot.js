/* Elyashop צ'אטים — הגדרות הבוט (עברו לכאן מהניהול): מכסה חודשית, כמה זמן הבוט שותק אחרי שאתה עונה,
   ההודעות הקבועות, מה עוד הבוט צריך לדעת, ו"נסה את הבוט" בלי וואטסאפ באמצע. */
(function () {
    'use strict';
    const I = () => window.ElyaInbox;
    const $ = (s, r = document) => r.querySelector(s);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const DEF = {
        monthlyReplyCap: 900, humanPauseHours: 12, extraKnowledge: '',
        handoffMessage: 'אני מעביר את השיחה לצוות שלנו, נחזור אליך בהקדם 🙏', capReachedMessage: 'תודה על ההודעה! נחזור אליך בהקדם 🙏'
    };
    const sim = { msgs: [], busy: false };
    let openedAt = 0;

    function sheet() {
        let el = $('#bot-sheet');
        if (!el) {
            el = document.createElement('div');
            el.className = 'sheet'; el.id = 'bot-sheet'; el.hidden = true;
            el.innerHTML = '<div class="sheet-card"></div>';
            document.body.appendChild(el);
            el.addEventListener('click', e => {
                if ((e.target === el && Date.now() - openedAt > 700) || e.target.closest('[data-close]')) el.hidden = true;
            });
        }
        return el;
    }

    async function open() {
        const el = sheet();
        const card = $('.sheet-card', el);
        card.innerHTML = '<div class="sheet-head"><h2>🤖 הבוט</h2><button class="icon" data-close aria-label="סגירה">✕</button></div><p class="empty">טוען…</p>';
        el.hidden = false; openedAt = Date.now();
        const db = I().db;
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
        const [{ data: botRow }, { data: setRow }, { count }] = await Promise.all([
            db.from('site_config').select('value').eq('key', 'whatsapp_bot').maybeSingle(),
            db.from('site_config').select('value').eq('key', 'settings').maybeSingle(),
            db.from('wa_messages').select('id', { count: 'exact', head: true }).eq('direction', 'out_bot').gte('created_at', monthStart.toISOString())
        ]);
        const b = { ...DEF, ...(botRow?.value || {}) };
        const s = setRow?.value || {};
        const cap = Number(b.monthlyReplyCap) || 0, used = count || 0;
        const pct = Math.min(100, Math.round(used / Math.max(cap, 1) * 100));
        const missing = [['deliveryTime', 'זמן אספקה'], ['warranty', 'משך האחריות']].filter(([k]) => !s[k] || String(s[k]).startsWith('['));
        card.innerHTML = `<div class="sheet-head"><h2>🤖 הבוט</h2><button class="icon" data-close aria-label="סגירה">✕</button></div>
            <div class="soft-box bot-usage"><div><b>${used.toLocaleString('he-IL')}</b> <span class="muted">מתוך ${cap.toLocaleString('he-IL')} תשובות החודש</span></div>
                <div class="meter"><i style="width:${pct}%;${used >= cap * .85 ? 'background:var(--wait)' : ''}"></i></div>
                <small class="muted">להפעיל או לכבות את הבוט ולענות בשבת: בהגדרות (⋮ במסך הצ'אטים).</small></div>
            ${missing.length ? `<div class="shop-warn">⚠️ חסר באתר: <b>${missing.map(m => m[1]).join(', ')}</b>. עד שימולא, הבוט מעביר אליך כל שאלה על זה. ממלאים בניהול החנות ← הגדרות ← משלוח ואיסוף / פרטים לתקנון.</div>` : ''}

            <h3>🧪 נסה את הבוט</h3>
            <p class="muted small">כותבים כמו לקוח ורואים מה הבוט היה עונה. שום דבר לא נשלח ללקוח ולא נשמר בשיחות.</p>
            <div class="msgs sim-msgs" id="bs-msgs"></div>
            <form class="composer sim-composer" id="bs-form">
                <textarea id="bs-text" rows="1" placeholder="הודעה כמו לקוח…"></textarea>
                <button class="send" id="bs-send" aria-label="שליחה"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M3.4 20.4l17.4-7.5a1 1 0 0 0 0-1.8L3.4 3.6a1 1 0 0 0-1.4 1.2L4.5 12l-2.5 7.2a1 1 0 0 0 1.4 1.2z" transform="scale(-1,1) translate(-24,0)"/></svg></button>
            </form>
            <div class="btns"><input class="shop-field sim-phone" id="bs-phone" inputmode="tel" placeholder="לבדוק הזמנות של מספר (לא חובה)"><button type="button" class="plain" id="bs-clear">🗑️ שיחה חדשה</button></div>

            <h3>הגדרות</h3>
            <label class="fld">מכסת תשובות בחודש<input id="bs-cap" type="number" min="0" max="1000" step="10" value="${esc(b.monthlyReplyCap)}"><small class="muted">Meta נותנת 1,000 בחינם לחודש</small></label>
            <label class="fld">כמה שעות הבוט שותק אחרי שאתה עונה<input id="bs-pause" type="number" min="1" max="168" step="1" value="${esc(b.humanPauseHours)}"></label>
            <label class="fld">הודעה כשהבוט מעביר אליך שיחה<input id="bs-handoff" value="${esc(b.handoffMessage)}"></label>
            <label class="fld">הודעה כשנגמרה המכסה החודשית<input id="bs-capmsg" value="${esc(b.capReachedMessage)}"></label>
            <label class="fld">מה עוד הבוט צריך לדעת<textarea id="bs-know" rows="6" maxlength="6000" placeholder="כל שורה – עובדה אחת. למשל: בחגים אין משלוחים">${esc(b.extraKnowledge)}</textarea>
                <small class="muted">הבוט כבר מכיר את המוצרים, המחירים, השאלות הנפוצות, המשלוחים וההחזרות מהאתר.</small></label>
            <div class="btns"><button class="primary" type="button" id="bs-save">שמירה</button><button class="plain" type="button" data-close>סגירה</button></div>`;
        renderSim(false);
    }

    function renderSim(typing) {
        const box = $('#bs-msgs'); if (!box) return;
        if (!sim.msgs.length && !typing) { box.innerHTML = '<p class="empty small">למשל: "יש לי 2 מתגים בקופסה, מה מתאים?" או "מתי ההזמנה שלי תגיע?"</p>'; return; }
        box.innerHTML = sim.msgs.map(m => `<div class="msg ${m.from === 'customer' ? 'in' : 'out out_bot'}"><span class="text">${esc(m.text)}</span>${
            m.note ? `<span class="meta sim-note${m.handoff ? ' warn' : ''}">${esc(m.note)}</span>` : ''}</div>`).join('')
            + (typing ? '<div class="msg out out_bot"><span class="text muted">מקליד…</span></div>' : '');
        box.scrollTop = box.scrollHeight;
    }

    async function send() {
        const t = $('#bs-text'); const text = t.value.trim();
        if (!text || sim.busy) return;
        sim.busy = true; $('#bs-send').disabled = true;
        sim.msgs.push({ from: 'customer', text }); t.value = '';
        renderSim(true);
        try {
            const body = { action: 'simulate', phone: $('#bs-phone').value.trim(), messages: sim.msgs.map(m => ({ from: m.from, text: m.text })) };
            const { data, error } = await I().db.functions.invoke('wa-admin', { body });
            const msg = await I().fnError(error, data);
            if (msg) { sim.msgs.pop(); t.value = text; I().toast(msg, true); return; }
            sim.msgs.push({ from: 'bot', text: data.reply, handoff: !!data.handoff,
                note: data.handoff ? `🙋 כאן הבוט היה מעביר אליך את השיחה${data.reason ? `: ${data.reason}` : ''}` : '' });
        } catch (err) { sim.msgs.pop(); t.value = text; I().toast(String(err?.message || err), true); }
        finally { sim.busy = false; const sb = $('#bs-send'); if (sb) sb.disabled = false; renderSim(false); }
    }

    async function save(btn) {
        btn.disabled = true;
        const db = I().db;
        const { data, error } = await db.from('site_config').select('value').eq('key', 'whatsapp_bot').maybeSingle();
        if (error) { btn.disabled = false; I().toast('השמירה נכשלה', true); return; }
        const v = {
            ...(data?.value || {}),
            monthlyReplyCap: Math.min(1000, Math.max(0, parseInt($('#bs-cap').value, 10) || 0)),
            humanPauseHours: Math.min(168, Math.max(1, parseInt($('#bs-pause').value, 10) || 12)),
            handoffMessage: $('#bs-handoff').value.trim() || DEF.handoffMessage,
            capReachedMessage: $('#bs-capmsg').value.trim() || DEF.capReachedMessage,
            extraKnowledge: $('#bs-know').value.trim().slice(0, 6000)
        };
        const { error: e2 } = await db.from('site_config').upsert({ key: 'whatsapp_bot', value: v, updated_at: new Date().toISOString() });
        btn.disabled = false;
        if (e2) { I().toast('השמירה נכשלה', true); return; }
        I().state.bot = v;
        I().toast('נשמר. הבוט משתמש בזה מההודעה הבאה');
    }

    document.addEventListener('submit', e => { if (e.target.id === 'bs-form') { e.preventDefault(); send(); } });
    document.addEventListener('keydown', e => { if (e.target.id === 'bs-text' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    document.addEventListener('click', e => {
        if (e.target.closest('#bs-save')) save(e.target.closest('#bs-save'));
        else if (e.target.closest('#bs-clear')) { sim.msgs = []; renderSim(false); }
        else if (e.target.closest('[data-open-bot]')) { const s = $('#settings'); if (s) s.hidden = true; open(); }
    });

    window.ElyaBot = { open };
})();
