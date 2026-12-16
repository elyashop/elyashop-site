/* Elyashop ניהול — המודעות שרצות במטא (גם אלה שהופעלו ישר מהמנהל המודעות), לקריאה בלבד.
   לכל מודעה: כמה הוצאת, כמה ראו, כמה לחצו, רכישות ושיחות לפי מטא, ולידן מה החנות עצמה ראתה:
   הזמנות מהאתר שהגיעו מהמודעה וצ'אטים בווטסאפ שנפתחו ממנה. שום דבר לא משתנה במטא מכאן. */
(function () {
    'use strict';
    const RANGES = [['7', '7 ימים'], ['30', '30 יום'], ['90', '90 יום'], ['month', 'החודש']];
    const STATUS = { ACTIVE: ['פעילה', 'on'], PAUSED: ['מושהית', ''], CAMPAIGN_PAUSED: ['הקמפיין מושהה', ''], ADSET_PAUSED: ['הקבוצה מושהית', ''],
        IN_PROCESS: ['בבדיקה', 'wait'], PENDING_REVIEW: ['בבדיקה', 'wait'], DISAPPROVED: ['נדחתה', 'bad'], WITH_ISSUES: ['יש בעיה', 'bad'],
        ARCHIVED: ['בארכיון', ''], DELETED: ['נמחקה', ''], PREAPPROVED: ['אושרה', 'wait'], PENDING_BILLING_INFO: ['חסר אמצעי תשלום', 'bad'] };
    const S = { range: '30', data: null, loading: false, loaded: false, open: null };

    const A = () => window.ELYA_ADMIN;
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const box = () => document.getElementById('ma-body');
    const n0 = v => Math.round(Number(v) || 0).toLocaleString('he-IL');
    const cur = () => (S.data?.account?.currency || 'ILS') === 'ILS' ? '₪' : (S.data?.account?.currency + ' ');
    const money = v => cur() + (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL');
    const pct = v => (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL') + '%';
    const ymd = d => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const actDigits = () => String(S.data?.account?.id || '').replace(/\D/g, '');

    function period() {
        const today = new Date();
        if (S.range === 'month') return { from: ymd(new Date(today.getFullYear(), today.getMonth(), 1, 12)), to: ymd(today) };
        const from = new Date(today.getTime() - (Number(S.range) - 1) * 864e5);
        return { from: ymd(from), to: ymd(today) };
    }

    async function load() {
        if (S.loading) return;
        S.loading = true;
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
    }

    const chips = () => `<div class="chips">${RANGES.map(([k, l]) => `<button type="button" data-ma-range="${k}" class="${S.range === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;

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
                    <li>ב<a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noopener">הגדרות העסק במטא ↗</a>, תחת משתמשי מערכת, ליצור טוקן עם ההרשאה <code>ads_read</code> ולתת לו גישה לחשבון המודעות.</li>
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
            <p class="muted small">חשבון: <b>${esc(d.account.name || d.account.id)}</b> · ${active} מודעות פעילות · <a href="https://adsmanager.facebook.com/adsmanager/manage/ads?act=${actDigits()}" target="_blank" rel="noopener">למנהל המודעות ↗</a></p>
            <div class="kpis">
                ${kpi('הוצאה', money(t.spend), `${n0(t.impressions)} חשיפות · ${n0(t.reach)} אנשים`)}
                ${kpi('לחיצות לאתר', n0(t.clicks), t.clicks ? `${money(t.spend / t.clicks)} ללחיצה · ${pct(t.ctr)} לחצו` : '')}
                ${kpi('הזמנות באתר ממודעות', n0(st.orders), st.orders ? `${money(st.revenue)}${roas ? ` · כל ₪1 החזיר ${(Math.round(roas * 100) / 100).toLocaleString('he-IL')}` : ''}` : (t.purchases ? `מטא סופרת ${n0(t.purchases)} רכישות` : ''))}
                ${kpi('שיחות בווטסאפ', n0(Math.max(t.messages || 0, st.chats || 0)), st.chats ? `${n0(st.chats)} נפתחו ישר ממודעה` : '')}
            </div>
            ${ads.length ? `<div class="ma-list">${ads.map(row).join('')}</div>` : '<p class="muted">אין מודעות שרצו בתקופה הזאת.</p>'}
            ${urlTip()}
            <p class="muted small">הנתונים של מטא מתעדכנים אצלה בעיכוב של כמה שעות. רכישות לפי מטא כוללות גם ייחוס של הפיקסל, ולכן לא תמיד שוות להזמנות באתר.</p>`;
    }

    function row(a) {
        const [stLbl, stCls] = STATUS[a.status] || [a.status ? a.status.toLowerCase() : '', ''];
        const open = S.open === a.id;
        const link = `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${actDigits()}&selected_ad_ids=${encodeURIComponent(a.id)}`;
        const res = [];
        if (a.siteOrders) res.push(`<b>${n0(a.siteOrders)}</b> הזמנות · ${money(a.siteRevenue)}`);
        else if (a.purchases) res.push(`<b>${n0(a.purchases)}</b> רכישות (מטא)`);
        if (a.waChats || a.messages) res.push(`<b>${n0(Math.max(a.waChats, a.messages))}</b> צ'אטים`);
        return `<div class="ma-row ${open ? 'open' : ''}">
            <button type="button" class="ma-head" data-ma-open="${esc(a.id)}" aria-expanded="${open}">
                ${a.thumb ? `<img src="${esc(a.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="sa-noimg">📣</span>'}
                <span class="ma-mid"><b>${esc(a.name)}</b><small><span class="ma-st ${stCls}">${esc(stLbl)}</span> ${esc(a.campaign)}</small></span>
                <span class="ma-num"><b>${money(a.spend)}</b><small>${n0(a.clicks)} לחיצות</small></span>
                <span class="ma-num"><small>${res.join('<br>') || '—'}</small></span>
            </button>
            ${open ? `<div class="ma-more">
                ${a.title || a.body ? `<p class="small">${a.title ? `<b>${esc(a.title)}</b><br>` : ''}${esc(a.body).replace(/\n/g, '<br>')}</p>` : ''}
                <div class="ma-facts small">
                    <span>חשיפות <b>${n0(a.impressions)}</b></span><span>אנשים <b>${n0(a.reach)}</b></span>
                    <span>לחצו <b>${pct(a.ctr)}</b></span><span>ללחיצה <b>${a.clicks ? money(a.spend / a.clicks) : '—'}</b></span>
                    <span>רכישות לפי מטא <b>${n0(a.purchases)}</b>${a.purchaseValue ? ` (${money(a.purchaseValue)})` : ''}</span>
                    <span>הזמנות באתר <b>${n0(a.siteOrders)}</b>${a.siteRevenue ? ` (${money(a.siteRevenue)})` : ''}</span>
                    <span>צ'אטים בווטסאפ <b>${n0(a.waChats)}</b></span>
                    ${a.spend && a.siteOrders ? `<span>עלות להזמנה <b>${money(a.spend / a.siteOrders)}</b></span>` : ''}
                </div>
                <p class="muted small">${esc(a.adset)}${a.created ? ` · נוצרה ${new Date(a.created).toLocaleDateString('he-IL')}` : ''}</p>
                <a class="btn small" href="${esc(link)}" target="_blank" rel="noopener">לפתוח במנהל המודעות ↗</a>
            </div>` : ''}
        </div>`;
    }

    function bind() {
        const root = document.getElementById('ma-card');
        if (!root || root.dataset.bound) return;
        root.dataset.bound = '1';
        root.addEventListener('click', async e => {
            const b = e.target.closest('button'); if (!b || !root.contains(b)) return;
            const ds = b.dataset;
            if (ds.maRange) { S.range = ds.maRange; load(); }
            else if (ds.maReload !== undefined) load();
            else if (ds.maOpen) { S.open = S.open === ds.maOpen ? null : ds.maOpen; render(); }
            else if (ds.maCp !== undefined) {
                try { await navigator.clipboard.writeText('utm_source=meta&utm_medium=paid&utm_content={{ad.id}}'); A().toast('הועתק'); }
                catch { A().toast('ההעתקה לא הצליחה בדפדפן הזה', true); }
            }
        });
    }

    document.addEventListener('elya:tab', e => {
        if (e.detail !== 'marketing') return;
        bind();
        if (!S.loaded) { S.loaded = true; load(); }
    });
})();
