/* Elyashop ניהול — המודעות שרצות במטא (גם אלה שהופעלו ישר במנהל המודעות).
   לפי קמפיין או לפי מודעה: כמה הוצאת, כמה לחצו, רכישות ושיחות לפי מטא, ולידן מה החנות עצמה ראתה:
   הזמנות מהאתר וצ'אטים בווטסאפ שנפתחו מהמודעה. מכאן אפשר גם להפעיל ולעצור קמפיין, קבוצה או מודעה
   ולשנות תקציב יומי. כל שינוי מבקש אישור לפני שהוא נשלח למטא. */
(function () {
    'use strict';
    const STATUS = { ACTIVE: ['פעילה', 'on'], PAUSED: ['מושהית', ''], CAMPAIGN_PAUSED: ['הקמפיין מושהה', ''], ADSET_PAUSED: ['הקבוצה מושהית', ''],
        IN_PROCESS: ['בבדיקה', 'wait'], PENDING_REVIEW: ['בבדיקה', 'wait'], DISAPPROVED: ['נדחתה', 'bad'], WITH_ISSUES: ['יש בעיה', 'bad'],
        ARCHIVED: ['בארכיון', ''], DELETED: ['נמחקה', ''], PREAPPROVED: ['אושרה', 'wait'], PENDING_BILLING_INFO: ['חסר אמצעי תשלום', 'bad'] };
    const OBJ = { OUTCOME_SALES: 'מכירות', OUTCOME_TRAFFIC: 'כניסות לאתר', OUTCOME_ENGAGEMENT: 'מעורבות והודעות', OUTCOME_LEADS: 'לידים', OUTCOME_AWARENESS: 'חשיפה', OUTCOME_APP_PROMOTION: 'אפליקציה', MESSAGES: 'הודעות', CONVERSIONS: 'המרות', LINK_CLICKS: 'כניסות לאתר' };
    const S = { view: 'campaigns', funnel: false, data: null, loading: false, loaded: false, open: null, copen: null, edit: null, busy: false };

    const A = () => window.ELYA_ADMIN;
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const box = () => document.getElementById('ma-body');
    const n0 = v => Math.round(Number(v) || 0).toLocaleString('he-IL');
    const cur = () => (S.data?.account?.currency || 'ILS') === 'ILS' ? '₪' : (S.data?.account?.currency + ' ');
    const money = v => cur() + (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL');
    const pct = v => (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL') + '%';
    const ymd = d => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const actDigits = () => String(S.data?.account?.id || '').replace(/\D/g, '');

    // התקופה נבחרת בכפתורים שמעל המודעות (admin-range.js) ונשמרת בנפרד מהדשבורד
    function period() {
        const r = window.ElyaRange.get('ads', '30');
        return { from: r.from, to: r.to };
    }

    async function load() {
        if (S.loading) { S.again = true; return; }
        S.loading = true; S.again = false;
        box().innerHTML = '<p class="muted">טוען את המודעות ממטא…</p>';
        try {
            const { data, error } = await A().db.functions.invoke('meta-ads', { body: { action: 'ads', ...period() } });
            const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : data?.error;
            if (msg) throw new Error(msg);
            S.data = data;
            render();
        } catch (e) {
            box().innerHTML = `<p class="muted">לא הצלחתי לטעון את המודעות ממטא. ${esc(e.message || '')}</p>
                <button type="button" class="btn small" data-ma-reload>לנסות שוב</button>`;
        }
        S.loading = false;
        if (S.again) load();
    }

    const chips = () => window.ElyaRange.html('ads', '30');
    const views = () => `<div class="seg ma-views"><button type="button" data-ma-view="campaigns" class="${S.view === 'campaigns' ? 'on' : ''}">לפי קמפיין</button><button type="button" data-ma-view="ads" class="${S.view === 'ads' ? 'on' : ''}">לפי מודעה</button></div>`;
    const sw = (kind, id, on, name) => `<button type="button" class="ma-sw${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${on ? 'לעצור' : 'להפעיל'} את ${esc(name)}" data-ma-sw="${kind}" data-id="${esc(id)}" data-on="${on ? 1 : 0}" data-name="${esc(name)}" ${S.busy ? 'disabled' : ''}><i></i></button>`;
    const stLabel = st => { const [l, c] = STATUS[st] || [st ? st.toLowerCase() : '', '']; return `<span class="ma-st ${c}">${esc(l)}</span>`; };
    const results = a => {
        const res = [];
        if (a.siteOrders) res.push(`<b>${n0(a.siteOrders)}</b> הזמנות · ${money(a.siteRevenue)}`);
        else if (a.purchases) res.push(`<b>${n0(a.purchases)}</b> רכישות (מטא)`);
        if (a.waChats || a.messages) res.push(`<b>${n0(Math.max(a.waChats, a.messages))}</b> צ'אטים`);
        return res.join('<br>') || '—';
    };

    function storeLine(st) {
        if (!st) return '';
        return `<p class="muted small">לפי האתר באותה תקופה: <b>${n0(st.orders)}</b> הזמנות הגיעו ממודעות מטא (${money(st.revenue)}),
            ${st.withAdId ? `<b>${n0(st.withAdId)}</b> מהן עם מספר מודעה, ` : ''}ו-<b>${n0(st.chats)}</b> צ'אטים בווטסאפ נפתחו מלחיצה על מודעה.</p>`;
    }

    function setup(d) {
        const why = d.reason === 'no_token'
            ? 'עוד אין לחנות גישה לחשבון המודעות שלך במטא.'
            : 'הגישה שיש לחנות במטא לא מספיקה כדי לקרוא את חשבון המודעות.';
        return `${chips()}${storeLine(d.store)}
            <div class="ma-setup">
                <b>${why}</b>
                <p class="small">כדי לראות פה את כל המודעות, גם אלה שהופעלו ישר במנהל המודעות, צריך פעם אחת:</p>
                <ol class="small">
                    <li>ב<a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noopener">הגדרות העסק במטא ↗</a>, תחת משתמשי מערכת: לתת למשתמש גישה לחשבון המודעות, וליצור טוקן עם <code>ads_read</code> ו-<code>ads_management</code> (השני כדי להפעיל, לעצור ולשנות תקציב מכאן).</li>
                    <li>ב-Supabase, תחת Edge Functions ואז Secrets, להוסיף אותו בשם <code>META_ADS_TOKEN</code>. את הטוקן לא שולחים בצ'אט.</li>
                    <li>אם יש לך יותר מחשבון מודעות אחד, להוסיף גם <code>META_AD_ACCOUNT</code> עם מספר החשבון.</li>
                </ol>
                ${d.detail ? `<p class="muted small">מה מטא ענתה: ${esc(d.detail)}</p>` : ''}
                <button type="button" class="btn small" data-ma-reload>בדיקה שוב</button>
            </div>
            ${urlTip()}`;
    }

    // כדי שהזמנה מהאתר תשויך למודעה מסוימת גם כשהמודעה נבנתה במנהל המודעות
    const urlTip = () => `<details class="ma-tip"><summary>איך לראות גם אילו הזמנות הגיעו מכל מודעה</summary>
        <p class="small">במודעה במנהל המודעות, בשדה "פרמטרים של כתובת ה-URL" (URL parameters), להדביק:</p>
        <div class="sa-crow"><code>utm_source=meta&amp;utm_medium=paid&amp;utm_content={{ad.id}}</code><button type="button" class="btn small" data-ma-cp>העתקה</button></div>
        <p class="muted small">מטא ממלאת לבד את מספר המודעה, והאתר שומר אותו עם ההזמנה. מודעות שנבנו כאן בניהול כבר מסומנות.</p></details>`;

    // מה דורש תשומת לב: מודעה שנדחתה, בעיה בחשבון, מודעה שלא לוחצים עליה, אותם אנשים רואים שוב ושוב
    const ACCT = { 2: 'חשבון המודעות מושבת במטא', 3: 'יש בחשבון המודעות חוב שלא שולם', 7: 'חשבון המודעות בבדיקה של מטא', 8: 'יש בעיה בתשלום בחשבון המודעות', 9: 'חשבון המודעות בתקופת חסד על תשלום', 100: 'חשבון המודעות עומד להיסגר', 101: 'חשבון המודעות סגור' };
    function alerts(d) {
        const out = [];
        const s = Number(d.account?.status);
        if (s && s !== 1) out.push(['bad', ACCT[s] || 'יש בעיה בחשבון המודעות במטא', 'המודעות לא ירוצו עד שזה יסודר במנהל המודעות.']);
        for (const a of d.ads || []) {
            if (['DISAPPROVED', 'WITH_ISSUES', 'PENDING_BILLING_INFO'].includes(a.status)) {
                out.push(['bad', `המודעה "${a.name}" ${a.status === 'DISAPPROVED' ? 'נדחתה' : a.status === 'PENDING_BILLING_INFO' ? 'מחכה לאמצעי תשלום' : 'לא רצה בגלל בעיה'}`, (a.issues || []).join(' · ') || 'הפרטים במנהל המודעות.']);
            } else if (a.status === 'ACTIVE') {
                if (a.impressions >= 1000 && a.ctr < 0.5) out.push(['warn', `כמעט לא לוחצים על "${a.name}"`, `רק ${pct(a.ctr)} מהצופים לחצו. אולי שווה להחליף תמונה או כותרת.`]);
                if (a.frequency >= 4) out.push(['warn', `אותם אנשים רואים את "${a.name}" שוב ושוב`, `כל אחד ראה אותה בממוצע ${(Math.round(a.frequency * 10) / 10).toLocaleString('he-IL')} פעמים. אפשר להרחיב קהל או לרענן את המודעה.`]);
            }
        }
        for (const c of d.campaigns || []) {
            if (c.status === 'ACTIVE' && !c.spend && !c.impressions) out.push(['warn', `הקמפיין "${c.name}" פעיל אבל לא רץ בתקופה הזאת`, 'בדרך כלל זה אומר שהמודעות בו בבדיקה או מושהות.']);
        }
        if (!out.length) return '';
        return `<div class="ma-alerts">${out.slice(0, 6).map(([c, t, m]) => `<div class="ma-alert ${c}"><b>${esc(t)}</b><span class="small">${esc(m)}</span></div>`).join('')}</div>`;
    }

    // גרף: הוצאה, לחיצות, חשיפות או רכישות לפי יום (שבוע או חודש בתקופות ארוכות). נגיעה בעמודה מראה הכל על אותו יום
    function chart(d) {
        const p = period();
        if (!(d.daily || []).length && !(d.hourly || []).length) return;
        // יום אחד: לפי שעה, כשמטא מחזירה פירוט שעתי
        const hourly = p.days === 1 && Array.isArray(d.hourly);
        const rows = hourly ? d.hourly : (d.daily || []);
        window.ElyaChart.mount(document.getElementById('ma-chart'), {
            from: p.from, to: p.to, hourly,
            points: rows.map(x => ({ date: x.day, hour: x.hour, spend: x.spend, clicks: x.clicks, impressions: x.impressions, purchases: x.purchases })),
            metrics: [
                { key: 'spend', label: 'הוצאה', fmt: money, axis: v => cur() + Math.round(v).toLocaleString('he-IL') },
                { key: 'clicks', label: 'לחיצות' },
                { key: 'impressions', label: 'חשיפות' },
                { key: 'purchases', label: 'רכישות (מטא)' }
            ]
        });
    }

    // הדרך לקנייה לפי הפיקסל: איפה אנשים נופלים
    function funnel(t, st) {
        const steps = [['לחצו על המודעה', t.clicks], ['הגיעו לאתר', t.landing], ['ראו מוצר', t.viewContent], ['הוסיפו לסל', t.addToCart], ['התחילו קופה', t.checkout], ['קנו', Math.max(t.purchases || 0, st.orders || 0)]]
            .filter(([, v], i) => i === 0 || i === 5 || v > 0);
        if (steps.length <= 2 && !steps[1]?.[1]) return `<p class="muted small">הפיקסל עוד לא דיווח על צעדים באתר אחרי הלחיצה (צפייה במוצר, סל, קופה), אז אין עדיין משפך להציג.</p>`;
        const top = Math.max(steps[0][1] || 0, 1);
        return `<div class="ma-funnel">${steps.map(([l, v], i) => {
            const prev = i ? steps[i - 1][1] : 0;
            const drop = i && prev ? Math.round((v || 0) / prev * 100) : null;
            return `<div class="ma-fstep"><span class="ma-flbl">${l}</span><span class="ma-fbar"><i style="width:${Math.max(3, Math.round((v || 0) / top * 100))}%"></i></span><b>${n0(v)}</b><small>${drop !== null ? `${drop}% מהשלב הקודם` : ''}</small></div>`;
        }).join('')}</div>`;
    }

    function kpi(lbl, val, sub) { return `<div class="kpi"><div class="lbl">${lbl}</div><div class="val">${val}</div>${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`; }

    function render() {
        const d = S.data;
        if (!d) return;
        if (!d.ok) { box().innerHTML = setup(d); return; }
        const t = d.totals || {}, st = d.store || {};
        const roas = t.spend > 0 && st.revenue > 0 ? (st.revenue / t.spend) : 0;
        const ads = d.ads || [];
        const active = ads.filter(a => a.status === 'ACTIVE').length;
        box().innerHTML = `${chips()}
            ${alerts(d)}
            <p class="muted small">חשבון: <b>${esc(d.account.name || d.account.id)}</b> · ${active} מודעות פעילות · <a href="https://adsmanager.facebook.com/adsmanager/manage/ads?act=${actDigits()}" target="_blank" rel="noopener">למנהל המודעות ↗</a></p>
            <div class="kpis">
                ${kpi('הוצאה', money(t.spend), (d.daily || []).length ? `בממוצע ${money(t.spend / d.daily.length)} ליום` : '')}
                ${kpi('צפיות (חשיפות)', n0(t.impressions), `${n0(t.reach)} אנשים${t.frequency ? ` · כל אחד ראה ${(Math.round(t.frequency * 10) / 10).toLocaleString('he-IL')} פעמים` : ''}${t.cpm ? ` · ${money(t.cpm)} לאלף` : ''}${t.videoViews ? `<br>וידאו: ${n0(t.videoViews)} צפו 3 שניות · ${n0(t.thruplays)} צפו עד 15 שניות או הסוף` : ''}`)}
                ${kpi('לחיצות לאתר', n0(t.clicks), t.clicks ? `${money(t.spend / t.clicks)} ללחיצה · ${pct(t.ctr)} לחצו` : '')}
                ${kpi('הזמנות באתר ממודעות', n0(st.orders), st.orders ? `${money(st.revenue)}${roas ? ` · כל ₪1 החזיר ${(Math.round(roas * 100) / 100).toLocaleString('he-IL')}` : ''}` : (t.purchases ? `מטא סופרת ${n0(t.purchases)} רכישות` : ''))}
                ${kpi('שיחות בווטסאפ', n0(Math.max(t.messages || 0, st.chats || 0)), st.chats ? `${n0(st.chats)} נפתחו ישר ממודעה` : '')}
            </div>
            ${(d.daily || []).length || (d.hourly || []).length ? '<div class="ma-chart" id="ma-chart"></div>' : ''}
            <details class="ma-fd" ${S.funnel ? 'open' : ''}><summary>מה קורה אחרי הלחיצה: מהמודעה ועד קנייה</summary>${funnel(t, st)}</details>
            ${views()}
            ${S.view === 'campaigns'
                ? ((d.campaigns || []).length ? `<div class="ma-list">${d.campaigns.map(camp).join('')}</div>` : '<p class="muted">אין קמפיינים שרצו בתקופה הזאת.</p>')
                : (ads.length ? `<div class="ma-list">${ads.map(row).join('')}</div>` : '<p class="muted">אין מודעות שרצו בתקופה הזאת.</p>')}
            ${urlTip()}
            <p class="muted small">הנתונים של מטא מתעדכנים אצלה בעיכוב של כמה שעות. רכישות לפי מטא כוללות גם ייחוס של הפיקסל, ולכן לא תמיד שוות להזמנות באתר.</p>`;
        chart(d);
    }

    // תאריך סיום, עותק ומחיקה. מחיקה רק אחרי שעוצרים
    const dayOf = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const endNote = o => o.endsAt ? ` <span class="ma-end">⏱ עד ${dayOf(o.endsAt).split('-').reverse().slice(0, 2).join('.')}</span>` : '';
    function tools(kind, o) {
        const at = `data-kind="${kind}" data-id="${esc(o.id)}" data-name="${esc(o.name)}" ${S.busy ? 'disabled' : ''}`;
        return `<div class="ma-tools"><label class="small">לעצור לבד בסוף היום של <input type="date" min="${ymd(new Date())}" value="${o.endsAt ? dayOf(o.endsAt) : ''}" data-ma-end ${at}></label>
            ${o.endsAt ? `<button type="button" class="linkish" data-ma-endx ${at}>בלי תאריך סיום</button>` : ''}
            <button type="button" class="btn small" data-ma-copy ${at}>📄 שכפול</button>
            ${o.on ? '<span class="muted small">כדי למחוק, קודם עוצרים</span>' : `<button type="button" class="btn small ma-del" data-ma-del ${at}>🗑 מחיקה</button>`}</div>`;
    }

    function row(a) {
        const [stLbl, stCls] = STATUS[a.status] || [a.status ? a.status.toLowerCase() : '', ''];
        const open = S.open === a.id;
        const link = `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${actDigits()}&selected_ad_ids=${encodeURIComponent(a.id)}`;
        return `<div class="ma-row ${open ? 'open' : ''}">
            <div class="ma-line">${sw('ad', a.id, a.on, a.name)}
            <button type="button" class="ma-head" data-ma-open="${esc(a.id)}" aria-expanded="${open}">
                ${a.thumb ? `<img src="${esc(a.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="sa-noimg">📣</span>'}
                <span class="ma-mid"><b>${esc(a.name)}</b><small><span class="ma-st ${stCls}">${esc(stLbl)}</span>${endNote(a)} ${esc(a.campaign)}</small></span>
                <span class="ma-num"><b>${money(a.spend)}</b><small>${n0(a.impressions)} צפיות · ${n0(a.clicks)} לחיצות</small></span>
                <span class="ma-num"><small>${results(a)}</small></span>
            </button></div>
            ${open ? `<div class="ma-more">
                ${(a.issues || []).length ? `<p class="small ma-issue">${a.issues.map(esc).join('<br>')}</p>` : ''}
                ${a.title || a.body ? `<p class="small">${a.title ? `<b>${esc(a.title)}</b><br>` : ''}${esc(a.body).replace(/\n/g, '<br>')}</p>` : ''}
                <div class="ma-facts small">
                    <span>חשיפות <b>${n0(a.impressions)}</b></span><span>אנשים <b>${n0(a.reach)}</b></span>
                    ${a.frequency ? `<span>כל אחד ראה <b>${(Math.round(a.frequency * 10) / 10).toLocaleString('he-IL')}</b> פעמים</span>` : ''}
                    ${a.cpm ? `<span>לאלף חשיפות <b>${money(a.cpm)}</b></span>` : ''}
                    ${a.videoViews ? `<span>צפו 3 שניות <b>${n0(a.videoViews)}</b></span><span>צפו עד 15 שניות או הסוף <b>${n0(a.thruplays)}</b></span><span>צפו עד הסוף <b>${n0(a.videoDone)}</b></span>` : ''}
                    <span>לחצו <b>${pct(a.ctr)}</b></span><span>ללחיצה <b>${a.clicks ? money(a.spend / a.clicks) : '—'}</b></span>
                    <span>רכישות לפי מטא <b>${n0(a.purchases)}</b>${a.purchaseValue ? ` (${money(a.purchaseValue)})` : ''}</span>
                    <span>הזמנות באתר <b>${n0(a.siteOrders)}</b>${a.siteRevenue ? ` (${money(a.siteRevenue)})` : ''}</span>
                    <span>צ'אטים בווטסאפ <b>${n0(a.waChats)}</b></span>
                    ${a.spend && a.siteOrders ? `<span>עלות להזמנה <b>${money(a.spend / a.siteOrders)}</b></span>` : ''}
                </div>
                <p class="muted small">${esc(a.adset)}${a.created ? ` · נוצרה ${new Date(a.created).toLocaleDateString('he-IL')}` : ''}</p>
                ${tools('ad', a)}
                <a class="btn small" href="${esc(link)}" target="_blank" rel="noopener">לפתוח במנהל המודעות ↗</a>
            </div>` : ''}
        </div>`;
    }

    // קמפיין: מצב, תקציב ותוצאות בשורה אחת. בפתיחה: הקבוצות עם התקציב שלהן והמודעות
    function budgetLine(kind, o) {
        if (o.lifetime && !o.daily) return `<span class="muted small">תקציב לכל התקופה ${money(o.lifetime)} (משנים במנהל המודעות)</span>`;
        if (!o.daily) return '';
        const key = kind + ':' + o.id;
        if (S.edit === key) return `<span class="ma-bedit"><label class="small">תקציב יומי <span class="ma-in"><input type="number" inputmode="decimal" min="5" max="5000" step="1" value="${esc(o.daily)}" data-ma-bval aria-label="תקציב יומי חדש"><i>${cur().trim()}</i></span></label>
            <button type="button" class="btn small primary" data-ma-bsave="${kind}" data-id="${esc(o.id)}" data-old="${esc(o.daily)}" data-name="${esc(o.name)}" ${S.busy ? 'disabled' : ''}>שמירה</button>
            <button type="button" class="btn small" data-ma-bcancel>ביטול</button></span>`;
        return `<span class="ma-budget small">תקציב יומי <b>${money(o.daily)}</b> <button type="button" class="linkish" data-ma-bedit="${esc(key)}">שינוי</button></span>`;
    }
    function camp(cp) {
        const open = S.copen === cp.id;
        const sets = cp.adsets || [];
        const ads = (S.data.ads || []).filter(a => a.campaignId === cp.id);
        const cpo = cp.siteOrders ? cp.spend / cp.siteOrders : 0;
        return `<div class="ma-row ma-camp ${open ? 'open' : ''}">
            <div class="ma-line">${sw('campaign', cp.id, cp.on, cp.name)}
            <button type="button" class="ma-head ma-chead" data-ma-copen="${esc(cp.id)}" aria-expanded="${open}">
                <span class="ma-mid"><b>${esc(cp.name)}</b><small>${stLabel(cp.status)}${endNote(cp)} ${esc(OBJ[cp.objective] || '')}${cp.ads ? ` · ${cp.ads} מודעות` : ''}</small></span>
                <span class="ma-num"><b>${money(cp.spend)}</b><small>${n0(cp.impressions)} צפיות · ${n0(cp.clicks)} לחיצות</small></span>
                <span class="ma-num"><small>${results(cp)}</small></span>
            </button></div>
            <div class="ma-cbud">${cp.budgetOn === 'campaign' ? budgetLine('campaign', cp) : (sets.length === 1 ? budgetLine('adset', sets[0]) : '')}${cpo ? `<span class="muted small">עלות להזמנה <b>${money(cpo)}</b></span>` : ''}</div>
            ${open ? `<div class="ma-more">
                ${sets.length > 1 || (sets.length === 1 && (cp.budgetOn === 'campaign' || !sets[0].on)) ? `<p class="ma-sub">קבוצות מודעות</p>${sets.map(x => `<div class="ma-subrow">${sw('adset', x.id, x.on, x.name)}<span class="ma-mid"><b>${esc(x.name)}</b><small>${stLabel(x.status)}</small></span>${cp.budgetOn === 'adset' && sets.length > 1 ? budgetLine('adset', x) : ''}</div>`).join('')}` : ''}
                ${ads.length ? `<p class="ma-sub">מודעות</p>${ads.map(a => `<div class="ma-subrow">${sw('ad', a.id, a.on, a.name)}
                    ${a.thumb ? `<img src="${esc(a.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="sa-noimg">📣</span>'}
                    <span class="ma-mid"><b>${esc(a.name)}</b><small>${stLabel(a.status)} ${money(a.spend)} · ${n0(a.clicks)} לחיצות</small></span>
                    <span class="ma-num"><small>${results(a)}</small></span></div>`).join('')}` : ''}
                ${cp.on && (sets.every(x => !x.on) || (ads.length && ads.every(a => !a.on))) ? '<p class="small ma-issue">הקמפיין דלוק, אבל בתוכו הכול כבוי ולכן שום דבר לא רץ. מפעילים כאן גם את הקבוצה וגם מודעה אחת לפחות.</p>' : ''}
                ${tools('campaign', cp)}
                <a class="btn small" href="https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${actDigits()}&selected_campaign_ids=${encodeURIComponent(cp.id)}" target="_blank" rel="noopener">לפתוח במנהל המודעות ↗</a>
            </div>` : ''}
        </div>`;
    }

    // שינוי במטא: רק אחרי אישור, ואז טוענים מחדש
    const KIND = { campaign: 'הקמפיין', adset: 'קבוצת המודעות', ad: 'המודעה' };
    async function change(body, okMsg, action = 'set') {
        S.busy = true; render();
        let msg = '';
        try {
            const { data, error } = await A().db.functions.invoke('meta-ads', { body: { action, ...body } });
            msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : (data?.ok ? '' : data?.error || 'השינוי לא נשמר');
        } catch (e) { msg = e.message || 'השינוי לא נשמר'; }
        S.busy = false;
        if (msg) { A().toast(msg, true); render(); return; }
        S.edit = null;
        A().toast(okMsg);
        load();
    }

    function bind() {
        const root = document.getElementById('ma-card');
        if (!root || root.dataset.bound) return;
        root.dataset.bound = '1';
        root.addEventListener('toggle', e => { if (e.target.classList?.contains('ma-fd')) S.funnel = e.target.open; }, true);
        root.addEventListener('change', e => {
            const i = e.target; if (i.dataset?.maEnd === undefined || !i.value) return;
            if (i.value < ymd(new Date())) { A().toast('התאריך כבר עבר', true); return; }
            const day = i.value.split('-').reverse().join('.');
            if (!confirm(`לעצור לבד את ${KIND[i.dataset.kind]} "${i.dataset.name}" בסוף היום של ${day}?`)) { render(); return; }
            change({ kind: i.dataset.kind, id: i.dataset.id, date: i.value }, `ייעצר לבד בסוף ${day}`, 'end');
        });
        root.addEventListener('click', async e => {
            const b = e.target.closest('button'); if (!b || !root.contains(b)) return;
            const ds = b.dataset;
            if (ds.maReload !== undefined) load();
            else if (ds.maOpen) { S.open = S.open === ds.maOpen ? null : ds.maOpen; render(); }
            else if (ds.maCopen) { S.copen = S.copen === ds.maCopen ? null : ds.maCopen; render(); }
            else if (ds.maView) { S.view = ds.maView; render(); }
            else if (ds.maSw) {
                const on = ds.on === '1', what = `${KIND[ds.maSw]} "${ds.name}"`;
                if (!confirm(on ? `לעצור את ${what}? המודעות שבו יפסיקו לרוץ ולגבות כסף עד שתפעיל שוב.` : `להפעיל את ${what}? הוא יתחיל לרוץ ולגבות כסף לפי התקציב שלו.`)) return;
                change({ kind: ds.maSw, id: ds.id, status: on ? 'PAUSED' : 'ACTIVE' }, on ? 'נעצר במטא' : 'הופעל במטא');
            }
            else if (ds.maBedit) { S.edit = ds.maBedit; render(); const i = root.querySelector('[data-ma-bval]'); if (i) { i.focus(); i.select(); } }
            else if (ds.maBcancel !== undefined) { S.edit = null; render(); }
            else if (ds.maBsave) {
                const v = Math.round(Number(root.querySelector('[data-ma-bval]')?.value) * 100) / 100;
                if (!(v >= 5 && v <= 5000)) { A().toast('תקציב יומי בין 5 ל-5,000', true); return; }
                if (v === Number(ds.old)) { S.edit = null; render(); return; }
                if (!confirm(`לשנות את התקציב היומי של ${KIND[ds.maBsave]} "${ds.name}" מ-${money(ds.old)} ל-${money(v)}?`)) return;
                change({ kind: ds.maBsave, id: ds.id, dailyBudget: v }, 'התקציב עודכן במטא');
            }
            else if (ds.maEndx !== undefined) change({ kind: ds.kind, id: ds.id, date: null }, 'תאריך הסיום הוסר', 'end');
            else if (ds.maCopy !== undefined) {
                if (!confirm(`לשכפל את ${KIND[ds.kind]} "${ds.name}"?\n\nהעותק נוצר מושהה ולא עולה כסף עד שמפעילים אותו.`)) return;
                change({ kind: ds.kind, id: ds.id }, ds.kind === 'campaign' ? 'נוצר עותק מושהה. כדי שירוץ מפעילים את הקמפיין, הקבוצה והמודעה' : 'נוצר עותק מושהה', 'copy');
            }
            else if (ds.maDel !== undefined) {
                if (!confirm(`למחוק ממטא את ${KIND[ds.kind]} "${ds.name}"${ds.kind === 'campaign' ? ' ואת כל המודעות שבתוכו' : ''}?\n\nאי אפשר לשחזר. אם אולי תרצה אותה שוב, עדיף להשאיר מושהה.`)) return;
                change({ kind: ds.kind, id: ds.id }, 'נמחק במטא', 'remove');
            }
            else if (ds.maCp !== undefined) {
                try { await navigator.clipboard.writeText('utm_source=meta&utm_medium=paid&utm_content={{ad.id}}'); A().toast('הועתק'); }
                catch { A().toast('ההעתקה לא הצליחה בדפדפן הזה', true); }
            }
        });
    }

    document.addEventListener('elya:range', e => { if (e.detail.scope === 'ads' && S.loaded) load(); });
    document.addEventListener('elya:tab', e => {
        if (e.detail !== 'marketing') return;
        bind();
        if (!S.loaded) { S.loaded = true; load(); }
    });
    window.ElyaMetaAds = { reload() { S.loading = false; load(); } };
})();
