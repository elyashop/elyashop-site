// Elyashop – לקוחות והודעות (בתוך אפליקציית הצ'אטים).
// שליחה ידנית אחד-אחד דרך וואטסאפ, לפי חוק הספאם (סעיף 30א לחוק התקשורת):
//  • הודעת יידוע (notice) – רק ללקוחות שקנו ועוד לא קיבלו אותה. בלי תוכן שיווקי, עם אפשרות לסרב.
//  • פרסומת (promo) – רק למי שהסכים, או לקוח שקיבל הודעת יידוע לפני 3 ימים לפחות ולא סירב.
//    מתחילה תמיד ב"פרסומת:" ומסתיימת תמיד בפרטי העסק ובדרך להסרה – אי אפשר למחוק אותם.
(function () {
    'use strict';
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const db = () => window.ElyaDB;
    const toast = (m, e) => window.ElyaToast ? window.ElyaToast(m, e) : alert(m);
    const SITE = 'https://www.elyashop.net';
    const NOTICE_DAYS = 3;
    const DAY = 86400000;

    const C = { contacts: [], campaigns: [], sends: {}, settings: {}, products: [], filter: 'todo', sort: 'last', q: '', loaded: false, edit: null };

    const pretty = p => /^972\d{8,9}$/.test(p) ? '0' + p.slice(3).replace(/(\d{2})(\d{3})(\d+)/, '$1-$2-$3') : p;
    const first = n => String(n || '').trim().split(/\s+/)[0] || '';
    const fmtDate = d => d ? new Date(d).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' }) : '';
    const CONSENT = {
        none: ['אין הסכמה', 'gray', 'אפשר לכתוב לו רק בענייני שירות (לא פרסומת).'],
        notice: ['קיבל הודעת יידוע', 'blue', 'קיבל הודעה שנשלח לו עדכונים עם אפשרות לסרב, ולא סירב.'],
        granted: ['הסכים לעדכונים', 'green', 'הסכים במפורש לקבל עדכונים ומבצעים.'],
        optout: ['ביקש לא לפנות', 'red', 'לא שולחים לו שום פרסומת, לעולם.']
    };
    const promoOk = c => c.consent === 'granted' || (c.consent === 'notice' && c.consent_at && Date.now() - new Date(c.consent_at) >= NOTICE_DAYS * DAY);
    const LEADS_FROM = '2025-01-01';
    const noticeOk = c => c.status === 'buyer' && c.consent === 'none';
    // יידוע למתעניינים נעול כברירת מחדל: שטח אפור בחוק. נפתח רק אחרי אישור עורך דין (הגדרה allowLeadNotice).
    const leadsAllowed = () => !!(C.settings && C.settings.allowLeadNotice);
    const leadNoticeOk = c => leadsAllowed() && c.status === 'lead' && c.consent === 'none' && !!(c.topics || '').trim() && (c.last_contact || '') >= LEADS_FROM;
    const audOk = aud => aud === 'leads' ? leadNoticeOk : aud === 'promo' ? promoOk : noticeOk;
    const promoFrom = c => c.consent === 'notice' && c.consent_at ? new Date(new Date(c.consent_at).getTime() + NOTICE_DAYS * DAY) : null;

    // ---------- מעקב אישי (followup) ----------
    // שלב לכל איש קשר + הודעה אישית מוכנה. נבנה ממעבר על כל צ'אטי הוואטסאפ (12/2026).
    const STAGES = {
        urgent: ['בעיה פתוחה', 'red', 'לטפל לפני כל דבר אחר.'],
        hot: ['ליד חם', 'orange', 'שווה לשלוח עכשיו.'],
        one: ['הודעה אחת', 'yellow', 'הודעה קצרה אחת, ואם אין תשובה – לעזוב.'],
        wait: ['לחכות', 'blue', 'לא לשלוח עכשיו.'],
        done: ['טופל', 'green', 'נסגר, אין צורך בהודעה.'],
        skip: ['לא לפנות', 'gray', 'לא לשלוח הודעות.']
    };
    const STAGE_ORDER = ['urgent', 'hot', 'one', 'wait', 'done', 'skip'];
    const toSend = c => (c.followup_stage === 'hot' || c.followup_stage === 'one') && c.followup_msg && !c.followup_sent_at && c.consent !== 'optout';
    const waLink = c => `https://wa.me/${c.phone}?text=${encodeURIComponent(c.followup_msg || '')}`;
    async function saveFollow(phone, patch) {
        const { error } = await db().from('contacts').update({ ...patch, updated_at: new Date().toISOString() }).eq('phone', phone);
        if (error) { toast('השמירה נכשלה', true); return false; }
        const c = byPhone(phone); if (c) Object.assign(c, patch);
        return true;
    }

    // ---------- טקסט ההודעה ----------
    const unsubUrl = c => `${SITE}/u?t=${c.unsub_token}`;
    function footer(c) {
        const s = C.settings;
        const who = [s.storeName || 'Elyashop', s.businessName, s.businessAddress].filter(x => x && !String(x).startsWith('[')).join(' · ');
        const contact = [s.whatsappDisplay, s.email].filter(Boolean).join(' · ');
        return `—\n${who}\n${contact}\nלהסרה מרשימת התפוצה השב/י "הסר" או לחץ/י: ${unsubUrl(c)}`;
    }
    function personal(body, c) {
        const n = first(c.name);
        return body.replace(/\s?\{שם\}/g, n ? ' ' + n : '').replace(/\{קישור הסרה\}/g, unsubUrl(c)).replace(/\{קישור ביקורת\}/g, c.review_token ? `${SITE}/review?o=C&k=${c.review_token}` : SITE);
    }
    function finalText(camp, c) {
        let body = personal(camp.body, c).trim();
        if (camp.link) body += '\n' + camp.link;
        if (camp.kind === 'promo') return `פרסומת: ${body}\n\n${footer(c)}`;
        if (!/\/u\?t=/.test(body)) body += `\nאם אינך מעוניין/ת, השב/י "הסר" או לחץ/י: ${unsubUrl(c)}`;
        return body;
    }
    const TEMPLATES = {
        notice: { title: 'תודה + ביקורת ללקוחות שקנו', body: 'היי{שם}, כאן אליסף מ-Elyashop 👋\nתודה שקנית אצלנו! איך המוצר עובד לך?\nאשמח מאוד אם תכתוב/י כמה מילים על החוויה כאן: {קישור ביקורת}\nואם צריך עזרה עם ההתקנה או האפליקציה, אני כאן.\n\nמדי פעם נשלח לך כאן עדכונים ומבצעים על מוצרי בית חכם דומים. אם אינך מעוניין/ת, השב/י "הסר" או לחץ/י כאן ולא נשלח: {קישור הסרה}' },
        leads: { title: 'יידוע למתעניינים (שאלו על מוצר מ-2025)', body: 'היי{שם}, כאן אליסף מ-Elyashop 👋\nדיברנו בעבר על מתגים חכמים לבית.\nמדי פעם אשלח לך כאן עדכונים ומבצעים על מוצרי בית חכם. אם אינך מעוניין/ת, השב/י "הסר" או לחץ/י כאן ולא נשלח: {קישור הסרה}' },
        promo: { title: 'מבצע', body: 'היי{שם}! 🎉\n' }
    };

    // ---------- נתונים ----------
    async function load() {
        const [c, k, s, st, p, o] = await Promise.all([
            db().from('contacts').select('*').order('last_contact', { ascending: false, nullsFirst: false }),
            db().from('campaigns').select('*').order('id', { ascending: false }),
            db().from('campaign_sends').select('campaign_id,phone,sent_at'),
            db().from('site_config').select('value').eq('key', 'settings').maybeSingle(),
            db().from('products').select('id,name').eq('active', true).order('sort_order'),
            db().from('orders').select('order_number,created_at,phone,items,total,status').neq('status', 'cancelled').order('created_at', { ascending: false }).limit(1000)
        ]);
        if (c.error) { toast('טעינת הלקוחות נכשלה', true); $('#crm-body').innerHTML = '<p class="empty">לא הצלחתי לטעון את הרשימה.<br><button class="pill-btn" onclick="location.reload()">נסה שוב</button></p>'; return false; }
        C.contacts = c.data || [];
        C.campaigns = k.data || [];
        C.sends = {};
        for (const r of s.data || []) (C.sends[r.campaign_id] ||= {})[r.phone] = r.sent_at;
        C.settings = st.data?.value || {};
        C.products = p.data || [];
        // הזמנות מהאתר, לפי מספר טלפון (972...)
        C.orders = {};
        for (const r of o.data || []) {
            const d = String(r.phone || '').replace(/\D/g, ''); const ph = d.startsWith('0') ? '972' + d.slice(1) : d;
            (C.orders[ph] ||= []).push({ date: r.created_at, item: (r.items || []).map(i => `${i.name}${i.option ? ' · ' + i.option : ''}${i.qty > 1 ? ' ×' + i.qty : ''}`).join(', '), price: Number(r.total) || 0, note: 'הזמנה ' + r.order_number, site: true });
        }
        C.loaded = true;
    }
    // כל הרכישות של איש קשר: מהאתר + שנרשמו ידנית. החדשה ראשונה.
    const purchasesOf = c => [...(C.orders[c.phone] || []), ...(c.purchases || [])].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const nis = n => '₪' + Number(n || 0).toLocaleString('he-IL');
    const byPhone = p => C.contacts.find(c => c.phone === p);

    // ---------- תצוגה ----------
    function show(hash) {
        $('#crm-view').hidden = false;
        const go = () => {
            const [, a, b] = hash.split('/');
            if (a === 'new') renderCompose(b === 'notice' ? 'notice' : b === 'leads' ? 'leads' : 'promo');
            else if (a === 'c') renderCampaign(Number(b));
            else if (a === 'msgs') renderCampaigns();
            else if (a === 'follow') { C.filter = 'todo'; renderContacts(); }
            else renderContacts();
        };
        if (!C.loaded) { $('#crm-body').innerHTML = '<p class="empty">טוען...</p>'; load().then(ok => { if (ok !== false) go(); }); } else go();
    }
    function hide() { $('#crm-view').hidden = true; closeContact(); }
    function tabs(on) {
        $('#crm-tabs').innerHTML = `<a href="#crm" class="${on === 'contacts' ? 'on' : ''}">לקוחות</a><a href="#crm/msgs" class="${on === 'msgs' ? 'on' : ''}">הודעות</a>`;
    }

    // ---------- "הלקוח ענה": צילום מסך / טקסט -> הצעת תשובה + שלב ----------
    function shrinkImage(file) {
        return new Promise((res, rej) => {
            const img = new Image(), url = URL.createObjectURL(file);
            img.onload = () => {
                const k = Math.min(1, 1400 / Math.max(img.width, img.height));
                const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
                cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
                res(cv.toDataURL('image/jpeg', 0.85).split(',')[1]);
            };
            img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('img')); };
            img.src = url;
        });
    }
    // ---------- הצ'אט עם הלקוח (כמו בוואטסאפ) ----------
    // ההיסטוריה יובאה מגיבוי הוואטסאפ (source=backup). הודעות חדשות מוסיפים ידנית כאן.
    async function addMsg(phone, me, body) {
        body = String(body || '').trim(); if (!body) return null;
        const { data, error } = await db().from('contact_messages').insert({ phone, me, body, source: 'manual' }).select().single();
        if (error) { toast('לא נשמר', true); return null; }
        return data;
    }
    const dayLabel = d => {
        const t = new Date(); t.setHours(0, 0, 0, 0);
        const x = new Date(d); x.setHours(0, 0, 0, 0);
        const diff = Math.round((t - x) / DAY);
        return diff === 0 ? 'היום' : diff === 1 ? 'אתמול' : x.toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: x.getFullYear() === t.getFullYear() ? undefined : 'numeric' });
    };
    const hhmm = d => new Date(d).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
    const linkify = s => esc(s).replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
    function bubbles(list) {
        let last = '', out = '';
        for (const m of list) {
            const day = new Date(m.at).toDateString();
            if (day !== last) { out += `<div class="chat-day"><span>${esc(dayLabel(m.at))}</span></div>`; last = day; }
            out += `<div class="msg ${m.me ? 'out' : 'in'}${m.source === 'manual' ? ' manual' : ''}" data-id="${m.id}"><span class="text">${linkify(m.body)}</span><span class="meta">${hhmm(m.at)}${m.source === 'manual' ? ' · ✎' : ''}</span></div>`;
        }
        return out || '<p class="muted small" style="text-align:center;margin:2rem 0">אין עדיין הודעות. אפשר להוסיף מה הוא כתב למטה.</p>';
    }
    async function openChat(phone) {
        const c = byPhone(phone); if (!c) return;
        C.edit = c;
        const card = $('#contact-card');
        card.classList.add('ct-chat');
        card.innerHTML = `
            <div class="sheet-head"><button class="icon" id="ch-back" aria-label="חזרה">→</button><h2>${esc(c.name || pretty(c.phone))}</h2><a class="icon" href="https://wa.me/${c.phone}" target="_blank" rel="noopener" aria-label="פתח בוואטסאפ">↗</a><button class="icon" data-close aria-label="סגירה">✕</button></div>
            <div class="msgs" id="ch-msgs"><p class="muted small" style="text-align:center">טוען…</p></div>
            <div class="ch-compose">
                <textarea id="ch-text" rows="2" placeholder="להדביק מה הוא כתב, או לכתוב תשובה"></textarea>
                <div class="ch-btns">
                    <button class="pill-btn" id="ch-in">⬅ הוא כתב</button>
                    <button class="pill-btn" id="ch-out">אני כתבתי ➡</button>
                    ${c.consent === 'optout' ? '' : '<a class="pill-btn primary" id="ch-send" href="#" target="_blank" rel="noopener">שלח בוואטסאפ</a>'}
                </div>
            </div>`;
        $('#contact-sheet').hidden = false;
        let list = [];
        const box = $('#ch-msgs');
        const draw = () => { box.innerHTML = bubbles(list); box.scrollTop = box.scrollHeight; };
        const { data, error } = await db().from('contact_messages').select('id,me,body,at,source').eq('phone', phone).order('at').order('id').limit(3000);
        if (C.edit !== c) return;
        if (error) { box.innerHTML = '<p class="warn">לא הצלחתי לטעון את הצ\'אט</p>'; return; }
        list = data || []; draw();
        const push = async me => {
            const ta = $('#ch-text'), m = await addMsg(c.phone, me, ta.value);
            if (!m) return false;
            list.push(m); ta.value = ''; draw();
            const now = new Date().toISOString();
            const patch = { last_contact: now.slice(0, 10) };
            if (me) patch.followup_sent_at = now;
            await saveFollow(c.phone, patch);
            return true;
        };
        $('#ch-in').addEventListener('click', () => { if (!$('#ch-text').value.trim()) return toast('אין מה לשמור', true); push(false); });
        $('#ch-out').addEventListener('click', () => { if (!$('#ch-text').value.trim()) return toast('אין מה לשמור', true); push(true); });
        $('#ch-send')?.addEventListener('click', e => {
            const t = $('#ch-text').value.trim();
            if (!t) { e.preventDefault(); return toast('כתוב קודם את ההודעה', true); }
            e.currentTarget.href = `https://wa.me/${c.phone}?text=${encodeURIComponent(t)}`;
            setTimeout(() => push(true), 300);
        });
        $('#ch-back').addEventListener('click', () => openContact(c.phone));
        box.addEventListener('click', async e => {
            const b = e.target.closest('.msg.manual'); if (!b || e.target.closest('a')) return;
            if (!confirm('למחוק את ההודעה הזאת?')) return;
            const id = Number(b.dataset.id);
            const { error } = await db().from('contact_messages').delete().eq('id', id);
            if (error) return toast('המחיקה נכשלה', true);
            list = list.filter(m => m.id !== id); draw();
        });
    }

    function openReply(phone) {
        const c = byPhone(phone); if (!c) return;
        C.edit = c;
        $('#contact-card').classList.remove('ct-chat');
        $('#contact-card').innerHTML = `
            <div class="sheet-head"><h2>💬 ${esc(c.name || pretty(c.phone))} ענה</h2><button class="icon" data-close aria-label="סגירה">✕</button></div>
            ${c.followup_note ? `<p class="fu-note">${esc(c.followup_note)}</p>` : ''}
            <label class="fld">מה הוא כתב <small class="muted">להדביק, או לצרף צילום מסך של הצ'אט</small><textarea id="rp-text" rows="3" placeholder="למשל: כן, עדיין רלוונטי"></textarea></label>
            <label class="fld">צילום מסך<input id="rp-img" type="file" accept="image/*"></label>
            <div class="btns"><button class="primary" id="rp-go">הצע תשובה</button></div>
            <div id="rp-out"></div>`;
        $('#contact-sheet').hidden = false;
        $('#rp-go').addEventListener('click', async () => {
            const text = $('#rp-text').value.trim(), f = $('#rp-img').files[0];
            if (!text && !f) return toast('צריך להדביק מה הוא כתב או לצרף צילום מסך', true);
            const btn = $('#rp-go'); btn.disabled = true; btn.textContent = 'חושב…';
            try {
                const body = { phone: c.phone, text };
                if (f) body.image = { data: await shrinkImage(f), mime: 'image/jpeg' };
                const { data, error } = await db().functions.invoke('followup-reply', { body });
                if (error || !data || data.error) throw new Error(data?.error || 'לא הצלחתי להציע תשובה');
                showSuggestion(c, data);
            } catch (e) { toast(e.message || 'משהו השתבש', true); }
            btn.disabled = false; btn.textContent = 'הצע תשובה שוב';
        });
    }
    function showSuggestion(c, d) {
        $('#rp-out').innerHTML = `
            ${d.customer_said ? `<h3>הוא כתב</h3><p class="fu-note">${esc(d.customer_said)}</p>` : ''}
            <label class="fld">התשובה שלך <small class="muted">אפשר לערוך לפני השליחה</small><textarea id="rp-reply" rows="5">${esc(d.reply)}</textarea></label>
            <label class="fld">להעביר ל<select id="rp-stage">${STAGE_ORDER.map(k => `<option value="${k}" ${d.stage === k ? 'selected' : ''}>${STAGES[k][0]}</option>`).join('')}</select></label>
            <label class="fld">הערה למעקב<input id="rp-note" value="${esc(d.note || '')}"></label>
            <div class="btns">${c.consent === 'optout' ? '<small class="warn">ביקש לא לפנות – לא לשלוח</small>' : `<a class="pill-btn primary" id="rp-send" href="#" target="_blank" rel="noopener">שלח בוואטסאפ</a>`}<button id="rp-save">שמור בלי לשלוח</button></div>`;
        const save = async sent => {
            const today = new Date(), stamp = `${today.getDate()}.${today.getMonth() + 1}`;
            const note = $('#rp-note').value.trim(), reply = $('#rp-reply').value.trim();
            const patch = {
                followup_stage: $('#rp-stage').value,
                followup_note: [c.followup_note, note ? `${stamp}: ${note}` : ''].filter(Boolean).join(' | ').slice(-1500),
                last_contact: today.toISOString().slice(0, 10),
                log: [...(c.log || []), { at: today.toISOString(), consent: c.consent, note: `הלקוח ענה${sent ? ' ונשלחה תשובה' : ''}: ${note}`.slice(0, 300) }]
            };
            if (sent) Object.assign(patch, { followup_msg: reply, followup_sent_at: today.toISOString() });
            if (d.customer_said) await addMsg(c.phone, false, d.customer_said);
            if (sent) await addMsg(c.phone, true, reply);
            if (await saveFollow(c.phone, patch)) toast(sent ? 'נשלח ועודכן' : 'עודכן');
            closeContact(); if (!$('#crm-view').hidden) renderContacts();
        };
        $('#rp-send')?.addEventListener('click', e => {
            const t = $('#rp-reply').value.trim(); if (!t) { e.preventDefault(); return toast('התשובה ריקה', true); }
            e.currentTarget.href = `https://wa.me/${c.phone}?text=${encodeURIComponent(t)}`;
            setTimeout(() => save(true), 300);
        });
        $('#rp-save').addEventListener('click', () => save(false));
    }

    function renderContacts() {
        tabs('contacts');
        const all = C.contacts;
        const ORDER = { urgent: 0, hot: 1, one: 2, wait: 3 };
        const F = {
            todo: ['לטפל', c => c.followup_stage in { urgent: 1, hot: 1, one: 1 }],
            wait: ['ממתינים', c => c.followup_stage === 'wait'],
            buyer: ['קנו', c => c.status === 'buyer'],
            all: ['הכול', () => true]
        };
        if (!F[C.filter]) C.filter = 'todo';
        const q = C.q.trim().toLowerCase();
        const rows = (q ? all : all.filter(F[C.filter][1])).filter(c => !q || `${c.name || ''} ${c.phone} ${pretty(c.phone)} ${c.topics || ''} ${c.notes || ''} ${c.followup_note || ''} ${purchasesOf(c).map(x => x.item).join(' ')}`.toLowerCase().includes(q));
        if (C.filter === 'todo' && !q) rows.sort((a, b) => (ORDER[a.followup_stage] - ORDER[b.followup_stage]) || ((a.followup_sent_at ? 1 : 0) - (b.followup_sent_at ? 1 : 0)));
        const line2 = c => {
            if (c.followup_note) return esc(c.followup_note.split(' | ').pop());
            const l = purchasesOf(c)[0];
            return l ? '🛒 ' + esc(l.item || 'רכישה') : esc(c.topics || '');
        };
        const tag = c => {
            if (c.consent === 'optout') return '<span class="tag c-red">ביקש להסיר</span>';
            const st = STAGES[c.followup_stage];
            if (!st || c.followup_stage === 'skip') return '';
            if (c.followup_sent_at && (c.followup_stage === 'hot' || c.followup_stage === 'one')) return '<span class="tag c-green">✓ נשלח</span>';
            return `<span class="tag c-${st[1]}">${st[0]}</span>`;
        };
        $('#crm-body').innerHTML = `
            <div class="tools">
                <input type="search" id="crm-q" placeholder="חיפוש לפי שם, מספר או מוצר" value="${esc(C.q)}">
                <div class="chips" id="crm-f">${Object.entries(F).map(([k, [l, f]]) => `<button data-f="${k}" class="${C.filter === k && !q ? 'on' : ''}">${l} <small>${all.filter(f).length}</small></button>`).join('')}</div>
            </div>
            <ul class="convs crm-list">${rows.length ? rows.map(c => `<li><button data-c="${esc(c.phone)}">
                <span class="avatar">${c.status === 'buyer' ? '🛍️' : '👤'}</span>
                <span class="mid"><span class="line1"><b>${esc(c.name || pretty(c.phone))}</b><time>${esc(fmtDate(c.last_contact))}</time></span>
                <span class="line2"><span class="prev">${line2(c)}</span>${tag(c)}</span></span>
            </button></li>`).join('') : `<li class="empty">${C.filter === 'todo' ? 'אין כרגע אף אחד לטפל בו 👌' : 'אין אנשי קשר שמתאימים'}</li>`}</ul>
            <p class="crm-more"><button class="linkish" id="crm-add">➕ איש קשר חדש</button> · <button class="linkish" id="crm-csv">ייצוא לאקסל</button></p>`;
        $('#crm-q').addEventListener('input', e => { C.q = e.target.value; const pos = e.target.selectionStart; renderContacts(); const i = $('#crm-q'); i.focus(); i.setSelectionRange(pos, pos); });
        $('#crm-f').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) { C.filter = b.dataset.f; C.q = ''; renderContacts(); } });
        $('#crm-add').addEventListener('click', () => openContact(null));
        $('#crm-csv').addEventListener('click', () => exportCsv(rows));
        $('.crm-list').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) openContact(b.dataset.c); });
    }

    // ---------- כרטיס איש קשר ----------
    function openContact(phone) {
        const c = phone ? byPhone(phone) : { phone: '', name: '', status: 'lead', consent: 'none', notes: '', log: [] };
        C.edit = c;
        const [label, color, expl] = CONSENT[c.consent];
        const wa = phone ? `https://wa.me/${c.phone}` : '';
        const hasChat = phone && window.ElyaHasChat && window.ElyaHasChat(c.phone);
        const pf = promoFrom(c);
        $('#contact-card').classList.remove('ct-chat');
        $('#contact-card').innerHTML = `
            <div class="sheet-head"><h2>${phone ? esc(c.name || pretty(c.phone)) : 'איש קשר חדש'}</h2><button class="icon" data-close aria-label="סגירה">✕</button></div>
            ${phone ? `${c.name ? `<p class="muted small" dir="ltr" style="text-align:right">${esc(pretty(c.phone))}</p>` : ''}
            <div class="btns"><button class="pill-btn primary" id="ct-chat">💬 הצ'אט</button>${hasChat ? `<a class="pill-btn" href="#${encodeURIComponent(c.phone)}">שיחת הבוט</a>` : ''}<a class="pill-btn" href="${wa}" target="_blank" rel="noopener">פתח בוואטסאפ ↗</a></div>` :
            `<label class="fld">טלפון<input id="ct-phone" inputmode="tel" placeholder="050-1234567" dir="ltr"></label>`}
            ${phone ? `<div class="ct-now">
            <label class="fld">איפה הוא עומד<select id="ct-stage"><option value="">—</option>${STAGE_ORDER.map(k => `<option value="${k}" ${c.followup_stage === k ? 'selected' : ''}>${STAGES[k][0]}</option>`).join('')}</select></label>
            ${c.followup_note ? `<p class="fu-note">${esc(c.followup_note)}</p>` : ''}
            ${c.followup_sent_at ? `<p class="ok">✓ נשלחה הודעה ${esc(fmtDate(c.followup_sent_at))}</p>` : ''}
            <label class="fld">הודעה מוכנה<textarea id="ct-fmsg" rows="4">${esc(c.followup_msg || '')}</textarea></label>
            <div class="btns">${c.followup_msg && c.consent !== 'optout' ? `<a class="pill-btn primary" id="ct-fsend" href="${waLink(c)}" target="_blank" rel="noopener">${c.followup_sent_at ? 'שלח שוב' : 'שלח בוואטסאפ'}</a>` : ''}<button class="pill-btn" id="ct-freply">💬 הלקוח ענה</button></div>
            </div>` : ''}
            ${phone ? '<details class="ct-more"><summary>פרטים והערות</summary>' : ''}
            <label class="fld">שם<input id="ct-name" value="${esc(c.name || '')}"></label>
            <label class="fld">סטטוס<select id="ct-status"><option value="lead" ${c.status === 'lead' ? 'selected' : ''}>מתעניין</option><option value="buyer" ${c.status === 'buyer' ? 'selected' : ''}>קנה</option></select></label>
            <label class="fld">הערות<textarea id="ct-notes" rows="2">${esc(c.notes || '')}</textarea></label>
            ${c.topics ? `<p class="small"><b>שאל על:</b> ${esc(c.topics)}</p>` : ''}
            <div class="btns"><button class="primary" id="ct-save">שמירה</button></div>
            ${phone ? '</details>' : ''}
            ${phone ? purchasesHtml(c) : ''}
            ${phone ? `<details class="ct-more"><summary>הסכמה לפרסומת: ${label}</summary>
            <div class="consent c-${color}"><b>${label}</b><span>${expl}</span>${pf && pf > new Date() ? `<span>אפשר לשלוח לו פרסומת מ-${fmtDate(pf)}.</span>` : ''}</div>
            <div class="btns">
                ${c.consent !== 'optout' ? '<button id="ct-optout" class="danger-btn">ביקש להסיר / לא לפנות</button>' : ''}
                ${c.consent !== 'granted' ? '<button id="ct-grant">הלקוח הסכים לקבל עדכונים</button>' : ''}
            </div>
            ${(c.log || []).length ? `<details class="log"><summary>היסטוריה (${c.log.length})</summary>${c.log.slice().reverse().map(l => `<div><time>${esc(fmtDate(l.at))}</time> ${esc(CONSENT[l.consent]?.[0] || l.consent)} – ${esc(l.note || '')}</div>`).join('')}</details>` : ''}</details>` : ''}`;
        $('#contact-sheet').hidden = false;
        $('#ct-save').addEventListener('click', saveContact);
        $('#ct-freply')?.addEventListener('click', () => openReply(c.phone));
        $('#ct-chat')?.addEventListener('click', () => openChat(c.phone));
        $('#ct-fsend')?.addEventListener('click', () => setTimeout(async () => {
            const now = new Date().toISOString();
            await addMsg(c.phone, true, c.followup_msg);
            const log = [...(c.log || []), { at: now, consent: c.consent, note: 'נשלחה הודעת מעקב אישית' }];
            if (await saveFollow(c.phone, { followup_sent_at: now, last_contact: now.slice(0, 10), log })) { toast('סומן כנשלח'); closeContact(); if (!$('#crm-view').hidden) renderContacts(); }
        }, 300));
        $('#ct-stage')?.addEventListener('change', async e => {
            if (await saveFollow(c.phone, { followup_stage: e.target.value || null })) { toast('עודכן'); if (!$('#crm-view').hidden) renderContacts(); }
        });
        $('#ct-fmsg')?.addEventListener('change', async e => {
            const t = e.target.value.trim() || null;
            if (await saveFollow(c.phone, { followup_msg: t })) { toast('ההודעה נשמרה'); openContact(c.phone); }
        });
        $('#pu-add')?.addEventListener('click', addPurchase);
        $('#pu-list')?.addEventListener('click', e => { const b = e.target.closest('[data-del]'); if (b) delPurchase(Number(b.dataset.del)); });
        $('#ct-optout')?.addEventListener('click', () => setConsent('optout', prompt('איך הלקוח ביקש? (למשל: כתב "הסר" בוואטסאפ)', 'כתב "הסר" בוואטסאפ')));
        $('#ct-grant')?.addEventListener('click', () => {
            const note = prompt(c.consent === 'optout'
                ? 'הלקוח ביקש בעבר לא לפנות. כתוב איך ומתי הוא ביקש לחזור (חובה):'
                : 'איך ומתי הלקוח הסכים? (למשל: "כתב לי בוואטסאפ 7.12 שהוא רוצה עדכונים"). זו הראיה שלך אם יהיה צורך.');
            if (note && note.trim().length >= 5) setConsent('granted', note);
            else if (note !== null) toast('צריך לכתוב איך הלקוח הסכים', true);
        });
    }
    function purchasesHtml(c) {
        const list = purchasesOf(c);
        const total = list.reduce((s, x) => s + (Number(x.price) || 0), 0);
        const manual = c.purchases || [];
        const today = new Date().toISOString().slice(0, 10);
        return `<h3>רכישות ${list.length ? `<small class="muted">${list.length} · סה"כ ${nis(total)}</small>` : ''}</h3>
            <ul class="purchases" id="pu-list">${list.length ? list.map(x => `<li><span><b>${esc(x.item || 'רכישה')}</b><br><small class="muted">${esc(fmtDate(x.date))}${x.note ? ' · ' + esc(x.note) : ''}${x.site ? ' · מהאתר' : ''}</small></span><span class="pu-r">${x.price ? nis(x.price) : ''}${x.site ? '' : ` <button class="icon" data-del="${manual.indexOf(x)}" aria-label="מחיקה">🗑</button>`}</span></li>`).join('') : '<li class="muted small">עוד לא נרשמו רכישות</li>'}</ul>
            <details class="pu-form"><summary>➕ הוסף רכישה (וואטסאפ / טלפון / פנים אל פנים)</summary>
                <label class="fld">מה קנה<input id="pu-item" list="pu-products" placeholder="למשל: מתג לדוד לבן"></label>
                <datalist id="pu-products">${(C.products || []).map(p => `<option value="${esc(p.name)}">`).join('')}</datalist>
                <div class="row2"><label class="fld">מתי<input id="pu-date" type="date" value="${today}"></label><label class="fld">סכום ₪<input id="pu-price" inputmode="decimal" placeholder="120"></label></div>
                <label class="fld">הערה<input id="pu-note" placeholder="למשל: שולם בביט, נשלח בדואר"></label>
                <div class="btns"><button class="primary" id="pu-add">הוסף רכישה</button></div>
            </details>`;
    }
    async function savePurchases(list, extra = {}) {
        const phone = C.edit.phone;
        const { error } = await db().from('contacts').update({ purchases: list, updated_at: new Date().toISOString(), ...extra }).eq('phone', phone);
        if (error) { toast('השמירה נכשלה', true); return false; }
        await load(); openContact(phone); if (location.hash === '#crm') renderContacts();
        return true;
    }
    async function addPurchase() {
        const item = $('#pu-item').value.trim();
        if (!item) return toast('כתוב מה הלקוח קנה', true);
        const p = { date: $('#pu-date').value || new Date().toISOString().slice(0, 10), item: item.slice(0, 200), price: Number(String($('#pu-price').value).replace(/[^\d.]/g, '')) || 0, note: $('#pu-note').value.trim().slice(0, 200) };
        const c = C.edit;
        // מי שקנה הופך ל"קנה"; תאריך הקשר האחרון מתעדכן
        const extra = { status: 'buyer', ...(String(c.last_contact || '') < p.date ? { last_contact: p.date } : {}) };
        if (await savePurchases([...(c.purchases || []), p], extra)) toast('הרכישה נשמרה');
    }
    async function delPurchase(i) {
        const list = (C.edit.purchases || []).slice();
        if (!(i >= 0 && i < list.length) || !confirm(`למחוק את הרכישה "${list[i].item}"?`)) return;
        list.splice(i, 1);
        if (await savePurchases(list)) toast('נמחק');
    }
    function exportCsv(rows) {
        const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = [['שם', 'טלפון', 'סטטוס', 'הסכמה', 'רכישה אחרונה', 'תאריך רכישה אחרונה', 'מספר רכישות', 'סה"כ ₪', 'כל הרכישות', 'שאל על', 'הערות', 'קשר אחרון'].map(q).join(',')];
        for (const c of rows) {
            const l = purchasesOf(c);
            lines.push([c.name, pretty(c.phone), c.status === 'buyer' ? 'קנה' : 'מתעניין', CONSENT[c.consent][0], l[0]?.item, l[0] ? fmtDate(l[0].date) : '', l.length, l.reduce((s, x) => s + (Number(x.price) || 0), 0), l.map(x => `${fmtDate(x.date)} ${x.item}${x.price ? ' ' + nis(x.price) : ''}`).join(' | '), c.topics, c.notes, fmtDate(c.last_contact)].map(q).join(','));
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
        a.download = `לקוחות-Elyashop-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    function closeContact() { $('#contact-sheet').hidden = true; $('#contact-card').classList.remove('ct-chat'); C.edit = null; }
    async function saveContact() {
        const c = C.edit;
        const row = { name: $('#ct-name').value.trim() || null, status: $('#ct-status').value, notes: $('#ct-notes').value.trim() || null, updated_at: new Date().toISOString() };
        let error;
        if (c.phone) ({ error } = await db().from('contacts').update(row).eq('phone', c.phone));
        else {
            const d = $('#ct-phone').value.replace(/\D/g, '');
            const phone = d.startsWith('0') ? '972' + d.slice(1) : d;
            if (!/^972\d{8,9}$/.test(phone)) return toast('מספר טלפון לא תקין', true);
            if (byPhone(phone)) return toast('המספר הזה כבר ברשימה', true);
            ({ error } = await db().from('contacts').insert({ ...row, phone, source: 'manual', first_contact: new Date().toISOString().slice(0, 10), last_contact: new Date().toISOString().slice(0, 10) }));
        }
        if (error) return toast('השמירה נכשלה', true);
        toast('נשמר');
        await load(); closeContact(); renderContacts();
    }
    async function setConsent(consent, note) {
        if (note === null) return;
        const phone = C.edit.phone;
        const { error } = await db().rpc('admin_contact_consent', { p_phone: phone, p_consent: consent, p_note: note || '' });
        if (error) return toast('העדכון נכשל', true);
        toast(consent === 'optout' ? 'סומן: לא לפנות' : 'סומן: הסכים לעדכונים');
        await load(); openContact(phone); if (!$('#crm-view').hidden && location.hash === '#crm') renderContacts();
    }

    // ---------- כתיבת הודעה ----------
    function renderCompose(kind) {
        tabs('msgs');
        const t = TEMPLATES[kind];
        const aud = kind === 'notice' ? 'buyers' : kind;           // buyers | leads | promo
        const dbKind = kind === 'promo' ? 'promo' : 'notice';
        const audience = C.contacts.filter(audOk(aud));
        const sample = audience[0] || C.contacts[0] || { name: 'דני', unsub_token: 'xxxx', phone: '' };
        const waiting = C.contacts.filter(c => c.consent === 'notice' && !promoOk(c)).length;
        const H = { notice: '📨 תודה + ביקורת ללקוחות שקנו', leads: '📨 יידוע למתעניינים', promo: '📣 מבצע / עדכון' };
        const LAW = {
            notice: `<b>מה זה ולמה?</b> לפי סעיף 30א(ג), מותר לשלוח פרסומת ללקוח שקנה אצלך אם הודעת לו שתשלח עדכונים על מוצרים דומים ונתת לו אפשרות לסרב. ההודעה הזו היא היידוע. <b>אל תכניס בה מבצע או הנחה</b> – רק תודה, שירות והאפשרות לסרב. אחרי ${NOTICE_DAYS} ימים בלי "הסר", הלקוח עובר לרשימה שמותר לשלוח לה פרסומת.`,
            leads: `${leadsAllowed() ? '' : '<b style="color:#B42318">🔒 נעול כרגע.</b> כדי לא להסתכן בקנס לפי חוק הספאם, שליחה למתעניינים שלא קנו נעולה עד שעורך דין יאשר. אחרי אישור, אפשר לפתוח בהגדרות ("שליחת יידוע למתעניינים").<br>'}<b>פחות בטוח מאשר ללקוחות שקנו.</b> החריג בסעיף 30א(ג) חל גם על מי שמסר פרטים "במהלך משא ומתן לרכישה". הקבוצה הזו: מתעניינים ששאלו על מחיר או מוצר מ-2025 ואילך, ולא ביקשו להסיר. מי שרק לחץ על מודעה ולא שאל כלום – לא כאן. <b>מומלץ שעורך דין יאשר לפני השליחה.</b> בלי מבצע או הנחה בהודעה.`,
            promo: `<b>נשלח רק למי שמותר:</b> מי שהסכים במפורש, ומי שקיבל הודעת יידוע לפני ${NOTICE_DAYS} ימים לפחות ולא סירב. ההודעה מתחילה ב"פרסומת:" ומסתיימת בפרטי העסק ובדרך להסרה – זה נוסף אוטומטית ואי אפשר להוריד. רק על מוצרי בית חכם (מוצרים דומים למה שהתעניינו בו).${waiting ? ` <br>עוד ${waiting} יצטרפו כשיעברו ${NOTICE_DAYS} ימים מהיידוע.` : ''}`
        };
        const WHO = { notice: 'לקוחות שקנו ועוד לא קיבלו יידוע', leads: 'מתעניינים ששאלו על מוצר מ-2025', promo: 'אנשי קשר שמותר לשלוח להם' };
        $('#crm-body').innerHTML = `<div class="compose">
            <a href="#crm/msgs" class="muted small">→ חזרה להודעות</a>
            <h2>${H[kind]}</h2>
            <div class="law ${dbKind}">${LAW[kind]}</div>
            <label class="fld">שם פנימי (רק אתה רואה)<input id="cp-title" value="${esc(t.title)}"></label>
            <label class="fld">ההודעה <small class="muted">{שם} = השם הפרטי, אם ידוע${kind === 'notice' ? ' · {קישור ביקורת} = דף ביקורת אישי, שבסופו הלקוח מקבל קופון תודה' : ''}</small><textarea id="cp-body" rows="7">${esc(t.body)}</textarea></label>
            ${kind === 'promo' ? `<label class="fld">קישור למוצר או לדף באתר <small class="muted">וואטסאפ יציג אותו עם תמונה</small>
                <select id="cp-link"><option value="">בלי קישור</option><option value="${SITE}/">דף הבית</option>${C.products.map(p => `<option value="${SITE}/products/${esc(p.id)}/">${esc(p.name)}</option>`).join('')}</select></label>` : ''}
            <h3>כך זה ייראה${sample.name ? ` אצל ${esc(first(sample.name))}` : ''}:</h3>
            <div class="msg out preview"><span class="text" id="cp-prev"></span></div>
            <p class="small"><b>יישלח ל-${audience.length}</b> ${WHO[kind]}.</p>
            <div class="btns"><button class="primary" id="cp-save" ${audience.length ? '' : 'disabled'}>שמירה ורשימת השליחה ←</button></div>
        </div>`;
        const camp = () => ({ kind: dbKind, audience: aud, title: $('#cp-title').value.trim() || t.title, body: $('#cp-body').value, link: $('#cp-link')?.value || null });
        const prev = () => { $('#cp-prev').textContent = finalText(camp(), sample); };
        $('#cp-body').addEventListener('input', prev); $('#cp-link')?.addEventListener('change', prev); prev();
        $('#cp-save').addEventListener('click', async () => {
            const k = camp();
            if (kind === 'promo' && k.body.replace(/\{שם\}|היי|\s|🎉|!/g, '').length < 5) return toast('כתוב מה המבצע או העדכון', true);
            if (dbKind === 'notice' && /%|הנחה|קופון|₪|ש"ח|שקל|מבצע(?!ים)/.test(k.body)) return toast('בהודעת יידוע אסור מבצע או הנחה. תשאיר את זה להודעת המבצע.', true);
            const { data, error } = await db().from('campaigns').insert(k).select().single();
            if (error) return toast('השמירה נכשלה', true);
            C.campaigns.unshift(data);
            location.hash = 'crm/c/' + data.id;
        });
    }

    // ---------- רשימת שליחה ----------
    function audienceOf(camp) {
        const sent = C.sends[camp.id] || {};
        const ok = audOk(camp.audience || (camp.kind === 'promo' ? 'promo' : 'buyers'));
        // מי שכבר נשלח לו נשאר ברשימה (מסומן), גם אם מצבו השתנה בגלל ההודעה עצמה – אלא אם ביקש להסיר
        return C.contacts.filter(c => c.consent !== 'optout' && (sent[c.phone] || ok(c)));
    }
    function renderCampaign(id) {
        tabs('msgs');
        const camp = C.campaigns.find(k => k.id === id);
        if (!camp) { $('#crm-body').innerHTML = '<p class="empty">ההודעה לא נמצאה</p>'; return; }
        const list = audienceOf(camp);
        const sent = C.sends[id] || {};
        const opened = (C.opened ||= {})[id] ||= {};
        const done = list.filter(c => sent[c.phone]).length;
        $('#crm-body').innerHTML = `<div class="compose">
            <a href="#crm/msgs" class="muted small">→ חזרה להודעות</a>
            <h2>${camp.kind === 'notice' ? '📨' : '📣'} ${esc(camp.title)}</h2>
            <div class="progress"><i style="width:${list.length ? Math.round(done / list.length * 100) : 0}%"></i></div>
            <p class="small">נשלחו <b>${done}</b> מתוך ${list.length}. לוחצים "שלח", וואטסאפ נפתח עם ההודעה מוכנה, שולחים משם, וחוזרים לכאן לאשר "✓ כן". רק אז הלקוח מסומן כמי שקיבל. כדאי לא לשלוח יותר מ-15–20 ברצף.</p>
            <details class="small"><summary>ההודעה</summary><div class="msg out preview"><span class="text">${esc(finalText(camp, list[0] || { name: '', unsub_token: 'xxxx' }))}</span></div></details>
            <ul class="send-list">${list.map(c => `<li class="${sent[c.phone] ? 'sent' : ''}">
                <span class="who2"><b>${esc(c.name || pretty(c.phone))}</b><small>${esc(c.name ? pretty(c.phone) : (c.topics || ''))}</small>${/^⚠️/.test(c.notes || '') ? `<small class="warn">${esc(c.notes)}</small>` : ''}</span>
                ${sent[c.phone] ? `<span class="ok">✓ נשלח ${esc(fmtDate(sent[c.phone]))}</span>` : ''}
                ${!sent[c.phone] && opened[c.phone] ? `<span class="confirm">שלחת? <button class="pill-btn primary" data-yes="${esc(c.phone)}">✓ כן</button><button class="pill-btn" data-no="${esc(c.phone)}">לא</button></span>` :
                `<a class="pill-btn ${sent[c.phone] ? '' : 'primary'}" data-send="${esc(c.phone)}" href="https://wa.me/${c.phone}?text=${encodeURIComponent(finalText(camp, c))}" target="_blank" rel="noopener">${sent[c.phone] ? 'שוב' : 'שלח'}</a>`}
            </li>`).join('') || '<li class="empty">אין למי לשלוח</li>'}</ul>
        </div>`;
        $('.send-list').addEventListener('click', async e => {
            const a = e.target.closest('[data-send]');
            if (a) { if (!sent[a.dataset.send]) { opened[a.dataset.send] = true; setTimeout(() => renderCampaign(id), 400); } return; }
            const no = e.target.closest('[data-no]');
            if (no) { delete opened[no.dataset.no]; renderCampaign(id); return; }
            const yes = e.target.closest('[data-yes]'); if (!yes) return;
            const phone = yes.dataset.yes;
            yes.disabled = true;
            const { error } = await db().from('campaign_sends').upsert({ campaign_id: id, phone });
            if (error) { toast('לא הצלחתי לסמן כנשלח', true); yes.disabled = false; return; }
            if (camp.kind === 'notice') await db().rpc('admin_contact_consent', { p_phone: phone, p_consent: 'notice', p_note: `נשלחה הודעת יידוע (${camp.title}) עם אפשרות הסרה${camp.audience === 'leads' ? ' – מתעניין, על בסיס משא ומתן לרכישה' : ''}` });
            delete opened[phone];
            await load();
            renderCampaign(id);
        });
    }
    function renderCampaigns() {
        tabs('msgs');
        $('#crm-body').innerHTML = `
            <div class="crm-actions">
                <a class="pill-btn" href="#crm/new/notice">📨 תודה + ביקורת ללקוחות שקנו</a>
                <a class="pill-btn" href="#crm/new/leads">📨 יידוע למתעניינים</a>
                <a class="pill-btn primary" href="#crm/new/promo">📣 מבצע / עדכון</a>
            </div>
            <ul class="convs">${C.campaigns.length ? C.campaigns.map(k => {
                const n = Object.keys(C.sends[k.id] || {}).length;
                return `<li><button onclick="location.hash='crm/c/${k.id}'"><span class="avatar">${k.kind === 'notice' ? '📨' : '📣'}</span>
                    <span class="mid"><span class="line1"><b>${esc(k.title)}</b><time>${esc(fmtDate(k.created_at))}</time></span>
                    <span class="line2"><span class="prev">${esc(k.body.split('\n')[0])}</span><span class="tag c-green">נשלחו ${n}</span></span></span></button></li>`;
            }).join('') : '<li class="empty">עוד לא שלחת הודעות. כדאי להתחיל בהודעת יידוע ללקוחות שקנו.</li>'}</ul>`;
    }

    $('#contact-sheet').addEventListener('click', e => { if (e.target.id === 'contact-sheet' || e.target.closest('[data-close]')) closeContact(); });
    window.ElyaCRM = { show, hide, reload: load, _finalText: finalText };
})();
