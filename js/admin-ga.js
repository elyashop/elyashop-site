/* Elyashop ניהול — מבקרים באתר מ-Google Analytics, בדשבורד.
   כמה אנשים נכנסו, מאיפה הגיעו, אילו עמודים ראו, מטלפון או ממחשב, וכמה מהם הזמינו.
   התקופה הולכת לפי הכפתורים של הדשבורד. קריאה בלבד: לא משנה כלום ב-GA. */
(function () {
    'use strict';
    const A = () => window.ELYA_ADMIN;
    if (!A()) return;
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const n0 = v => Math.round(Number(v) || 0).toLocaleString('he-IL');
    const ymd = d => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const box = () => document.getElementById('ga-body');
    const S = { days: 30, cache: new Map(), loading: false, setup: false };

    const PAGES = { '/': 'דף הבית', '/shop': 'החנות', '/checkout': 'קופה', '/paid': 'אחרי תשלום', '/track': 'מעקב הזמנה', '/page': 'עמוד מידע', '/review': 'כתיבת ביקורת' };
    const DEV = { mobile: '📱 טלפון', desktop: '💻 מחשב', tablet: 'טאבלט' };
    function pageName(p) {
        const path = String(p || '/').split('?')[0].replace(/\.html$/, '').replace(/\/$/, '') || '/';
        if (PAGES[path]) return PAGES[path];
        const m = path.match(/^\/products\/([^/]+)/);
        if (m) {
            const prod = (A().state().products || []).find(x => String(x.id) === m[1]);
            return prod ? prod.name : 'מוצר ' + m[1];
        }
        return path;
    }
    function sourceName(s, m) {
        const src = String(s || ''), med = String(m || '');
        if (src === '(direct)') return 'נכנסו ישר (הקלידו או משמור)';
        if (/facebook|fb|instagram|ig|meta/i.test(src)) return (/paid|cpc|ads/i.test(med) ? 'מודעה ב' : '') + (/insta|ig/i.test(src) ? 'אינסטגרם' : 'פייסבוק');
        if (/google/i.test(src)) return /cpc|paid/i.test(med) ? 'מודעה בגוגל' : 'חיפוש בגוגל';
        if (/whatsapp|wa\b/i.test(src)) return 'וואטסאפ';
        if (/bing|yahoo|duckduckgo/i.test(src)) return 'חיפוש ב-' + src;
        return src + (med && med !== '(none)' && med !== 'referral' ? ' · ' + med : '');
    }
    const delta = (cur, prev) => {
        if (!prev) return cur ? '<span class="delta up">חדש בתקופה</span>' : '<span class="delta flat">—</span>';
        const d = Math.round((cur - prev) / prev * 100);
        return `<span class="delta ${d > 0 ? 'up' : d < 0 ? 'down' : 'flat'}">${d > 0 ? '▲' : d < 0 ? '▼' : ''} ${Math.abs(d)}% מהתקופה הקודמת</span>`;
    };
    const dur = s => { s = Math.round(Number(s) || 0); return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} דק'` : `${s} שנ'`; };

    function period() {
        const today = new Date();
        return { from: ymd(new Date(today.getTime() - (S.days - 1) * 864e5)), to: ymd(today) };
    }
    function ordersIn(from, to) {
        const f = new Date(from + 'T00:00:00'), t = new Date(Date.parse(to + 'T00:00:00') + 864e5);
        return (A().state().orders || []).filter(o => o.status !== 'cancelled' && new Date(o.created_at) >= f && new Date(o.created_at) < t).length;
    }

    async function load(force) {
        if (!box()) return;
        const p = period(), key = p.from + p.to;
        if (!force && S.cache.has(key)) return render(S.cache.get(key));
        if (S.loading) return;
        S.loading = true;
        box().innerHTML = '<p class="muted">טוען מ-Google Analytics…</p>';
        try {
            const { data, error } = await A().db.functions.invoke('ga-report', { body: p });
            const msg = error ? (await error.context?.json?.().catch(() => null))?.error || error.message : '';
            if (msg) throw new Error(msg);
            if (data?.setup) { S.setup = true; return renderSetup(data.missing || []); }
            if (!data?.ok) throw new Error(data?.error || 'לא התקבלו נתונים');
            S.cache.set(key, data);
            render(data);
        } catch (e) {
            box().innerHTML = `<p class="muted">לא הצלחתי לטעון מ-Google Analytics. ${esc(e.message || '')}</p><button type="button" class="btn small" data-ga-reload>לנסות שוב</button>`;
        } finally { S.loading = false; }
    }

    function renderSetup(missing) {
        box().innerHTML = `<p>כאן יופיעו המבקרים באתר מ-Google Analytics: כמה נכנסו, מאיפה הגיעו ואילו מוצרים ראו. נשאר לחבר:</p>
            <ol class="small" style="line-height:1.8;padding-inline-start:1.2rem">
                <li>ב-Google Cloud: ליצור חשבון שירות, להפעיל את Google Analytics Data API, ולהוריד מפתח JSON.</li>
                <li>ב-Google Analytics: ניהול › ניהול גישה לנכס › להוסיף את המייל של חשבון השירות כ-Viewer.</li>
                <li>ב-Supabase › Edge Functions › Secrets: ${missing.includes('GA_SERVICE_ACCOUNT') ? '<b dir="ltr">GA_SERVICE_ACCOUNT</b> עם כל תוכן קובץ ה-JSON' : ''}${missing.length > 1 ? ', ו-' : ''}${missing.includes('GA_PROPERTY_ID') ? '<b dir="ltr">GA_PROPERTY_ID</b> עם מספר הנכס (ניהול › פרטי הנכס)' : ''}.</li>
            </ol>
            <button type="button" class="btn small" data-ga-reload>בדיקה שוב</button>`;
        document.getElementById('ga-live').textContent = '';
    }

    function chart(daily) {
        if (!daily.length) return '';
        const max = Math.max(1, ...daily.map(d => d.users)), W = 640, H = 150, pad = 36, n = daily.length, bw = (W - pad) / n;
        const every = Math.ceil(n / 8);
        const lbl = s => { const [y, m, d] = s.split('-'); return `${Number(d)}.${Number(m)}`; };
        return `<div class="chart"><svg viewBox="0 0 ${W} ${H + 20}" role="img" aria-label="מבקרים לפי יום">
            ${[0, .5, 1].map(f => `<line class="grid" x1="${pad}" x2="${W}" y1="${H - f * (H - 10)}" y2="${H - f * (H - 10)}"/><text class="axis" x="${pad - 4}" y="${H - f * (H - 10) + 4}" text-anchor="end">${f ? Math.round(max * f) : 0}</text>`).join('')}
            ${daily.map((d, i) => { const h = d.users / max * (H - 10); const x = W - (i + 1) * bw + 2;
                return `<rect class="bar" x="${x}" y="${H - h}" width="${Math.max(2, bw - 4)}" height="${Math.max(0, h)}" rx="3"><title>${lbl(d.date)}: ${n0(d.users)} מבקרים · ${n0(d.sessions)} כניסות</title></rect>
                ${i % every === 0 ? `<text class="axis" x="${x + bw / 2}" y="${H + 15}" text-anchor="middle">${lbl(d.date)}</text>` : ''}`; }).join('')}
        </svg></div>`;
    }
    const ranks = (list, name, val, sub) => {
        if (!list.length) return '<p class="muted">אין נתונים בתקופה</p>';
        const max = Math.max(1, ...list.map(val));
        return list.map(x => `<div class="rank"><span>${esc(name(x))}</span><b>${n0(val(x))}${sub ? ' ' + sub : ''}</b><div class="meter"><i style="width:${Math.round(val(x) / max * 100)}%"></i></div></div>`).join('');
    };

    function render(d) {
        S.setup = false;
        const t = d.totals, pv = d.prev, orders = ordersIn(d.from, d.to), prevOrders = ordersIn(d.prevFrom, d.prevTo);
        const conv = t.users ? orders / t.users * 100 : 0, prevConv = pv.users ? prevOrders / pv.users * 100 : 0;
        const live = document.getElementById('ga-live');
        live.textContent = d.live === null || d.live === undefined ? '' : `🟢 ${n0(d.live)} באתר עכשיו`;
        const kpis = [
            ['מבקרים', n0(t.users), delta(t.users, pv.users)],
            ['חדשים', n0(t.newUsers), `<span class="delta flat">${t.users ? Math.round(t.newUsers / t.users * 100) : 0}% מהמבקרים</span>`],
            ['צפיות בעמודים', n0(t.views), `<span class="delta flat">${t.sessions ? (Math.round(t.views / t.sessions * 10) / 10).toLocaleString('he-IL') : 0} עמודים לכניסה · ${dur(t.avgSec)}</span>`],
            ['הזמינו', conv ? (Math.round(conv * 10) / 10).toLocaleString('he-IL') + '%' : '0%', `<span class="delta flat">${n0(orders)} הזמנות מ-${n0(t.users)} מבקרים</span>`],
        ];
        box().innerHTML = `
            <div class="kpis ga-kpis">${kpis.map(([l, v, dl]) => `<div class="kpi"><div class="lbl">${l}</div><div class="val">${v}</div>${dl}</div>`).join('')}</div>
            ${chart(d.daily || [])}
            <div class="ga-grid">
                <div><h3>מאיפה הגיעו</h3>${ranks(d.sources || [], x => sourceName(x.source, x.medium), x => x.sessions, 'כניסות')}</div>
                <div><h3>מה ראו</h3>${ranks(d.pages || [], x => pageName(x.path), x => x.views, 'צפיות')}</div>
                <div><h3>מאיזה מכשיר</h3>${ranks(d.devices || [], x => DEV[x.device] || x.device, x => x.users, 'מבקרים')}</div>
            </div>
            <p class="muted small">מ-Google Analytics. חוסמי פרסומות וגולשים שלא אישרו עוגיות לא נספרים, אז המספר האמיתי קצת גבוה יותר. ${prevConv ? `בתקופה הקודמת הזמינו ${(Math.round(prevConv * 10) / 10).toLocaleString('he-IL')}%.` : ''}</p>`;
    }

    document.addEventListener('click', e => {
        if (e.target.closest('[data-ga-reload]')) { S.cache.clear(); load(true); return; }
        const b = e.target.closest('#period button[data-days]');
        if (b) { S.days = Number(b.dataset.days) || 30; load(); }
    });
    document.addEventListener('elya:tab', e => { if (e.detail === 'dashboard') load(); });
    // הדשבורד נפתח ראשון: מחכים שההזמנות ייטענו כדי לחשב כמה הזמינו
    let tries = 0;
    const first = setInterval(() => {
        tries++;
        const ready = (A().state().orders || []).length || tries > 20;
        if (ready) { clearInterval(first); if (!document.querySelector('[data-panel="dashboard"]')?.hidden) load(); }
    }, 300);
})();
