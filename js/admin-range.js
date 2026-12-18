/* Elyashop ניהול — בחירת תקופה וגרף ברור, משותפים לדשבורד (מכירות ומבקרים) וללשונית המודעות.
   ElyaRange: כפתורי תקופה מוכנים (היום, אתמול, 7 ימים, החודש...) ובחירת תאריכים חופשית. נזכר בבחירה האחרונה.
   ElyaChart: גרף עמודות עם ציר מספרים, תאריכים מתחת, קו ממוצע, ומגע או מעבר עכבר על עמודה מראה את כל הנתונים של אותו יום.
   יום אחד מוצג לפי שעה, עד חודשיים לפי יום, עד חצי שנה לפי שבוע, ומעבר לזה לפי חודש. */
(function () {
    'use strict';
    const DAY = 864e5;
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const ymd = d => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const parse = s => new Date(s + 'T12:00:00');
    const addDays = (s, n) => ymd(new Date(parse(s).getTime() + n * DAY));
    const span = (from, to) => Math.round((parse(to) - parse(from)) / DAY) + 1;
    const dm = s => { const [, m, d] = s.split('-'); return `${Number(d)}.${Number(m)}`; };
    const dmy = s => { const [y, m, d] = s.split('-'); return `${Number(d)}.${Number(m)}.${y.slice(2)}`; };
    const weekday = s => parse(s).toLocaleDateString('he-IL', { weekday: 'long' });
    const monthEnd = first => addDays(`${first.slice(0, 5)}${String(Number(first.slice(5, 7)) % 12 + 1).padStart(2, '0')}-01`.replace(/^(\d{4})-01-01$/, (_, y) => `${Number(y) + 1}-01-01`), -1);

    // ---------- בחירת תקופה ----------
    const PRESETS = [
        ['today', 'היום'], ['yesterday', 'אתמול'], ['7', '7 ימים'], ['30', '30 יום'],
        ['month', 'החודש'], ['lastmonth', 'החודש שעבר'], ['90', '90 יום'], ['365', 'שנה'], ['custom', '📅 תאריכים']
    ];
    const R = {};
    function compute(key, custom) {
        const today = ymd(new Date());
        const [y, m] = today.split('-').map(Number);
        if (key === 'today') return { from: today, to: today };
        if (key === 'yesterday') { const t = addDays(today, -1); return { from: t, to: t }; }
        if (key === 'month') return { from: `${y}-${String(m).padStart(2, '0')}-01`, to: today };
        if (key === 'lastmonth') {
            const first = `${y}-${String(m).padStart(2, '0')}-01`, last = addDays(first, -1);
            return { from: last.slice(0, 8) + '01', to: last };
        }
        if (key === 'custom' && custom?.from && custom?.to) {
            let { from, to } = custom;
            if (to > today) to = today;
            if (from > to) [from, to] = [to, from];
            if (span(from, to) > 731) from = addDays(to, -730);
            return { from, to };
        }
        const n = Number(key) || 30;
        return { from: addDays(today, -(n - 1)), to: today };
    }
    function state(scope, def) {
        if (!R[scope]) {
            let saved = null;
            try { saved = JSON.parse(localStorage.getItem('elya-range-' + scope) || 'null'); } catch { /* ignore */ }
            R[scope] = saved && PRESETS.some(([k]) => k === saved.key) ? saved : { key: def || '30' };
            R[scope].open = false;
        }
        return R[scope];
    }
    function get(scope, def) {
        const s = state(scope, def);
        const r = compute(s.key, s.custom);
        const days = span(r.from, r.to);
        const label = r.from === r.to ? `${weekday(r.from)} ${dmy(r.from)}` : `${dmy(r.from)} – ${dmy(r.to)}`;
        return { key: s.key, from: r.from, to: r.to, days, label: label + (days > 1 ? ` · ${days} ימים` : '') };
    }
    function html(scope, def) {
        const s = state(scope, def), r = get(scope, def), today = ymd(new Date());
        return `<div class="rg" data-rg="${esc(scope)}">
            <div class="chips rg-chips" role="group" aria-label="תקופה">${PRESETS.map(([k, l]) =>
                `<button type="button" data-rg-key="${k}" class="${s.key === k ? 'on' : ''}" aria-pressed="${s.key === k}">${l}</button>`).join('')}</div>
            <div class="rg-custom" ${s.open ? '' : 'hidden'}>
                <label>מתאריך<input type="date" data-rg-from value="${r.from}" max="${today}"></label>
                <label>עד תאריך<input type="date" data-rg-to value="${r.to}" max="${today}"></label>
                <button type="button" class="btn small primary" data-rg-apply>להציג</button>
            </div>
            <div class="rg-nav">
                <button type="button" class="rg-step" data-rg-step="-1" aria-label="${r.days === 1 ? 'יום קודם' : 'תקופה קודמת'}">‹ ${r.days === 1 ? 'יום קודם' : 'קודם'}</button>
                <span class="rg-note">${esc(r.label)}</span>
                <button type="button" class="rg-step" data-rg-step="1" ${r.to >= today ? 'disabled' : ''} aria-label="${r.days === 1 ? 'יום הבא' : 'תקופה הבאה'}">${r.days === 1 ? 'יום הבא' : 'הבא'} ›</button>
            </div>
        </div>`;
    }
    function emit(scope) {
        const s = R[scope];
        try { localStorage.setItem('elya-range-' + scope, JSON.stringify({ key: s.key, custom: s.custom })); } catch { /* ignore */ }
        document.querySelectorAll(`.rg[data-rg="${scope}"]`).forEach(el => { el.outerHTML = html(scope); });
        document.dispatchEvent(new CustomEvent('elya:range', { detail: { scope, ...get(scope) } }));
    }
    document.addEventListener('click', e => {
        const wrap = e.target.closest('.rg'); if (!wrap) return;
        const scope = wrap.dataset.rg, s = state(scope);
        const k = e.target.closest('[data-rg-key]');
        if (k) {
            if (k.dataset.rgKey === 'custom') {
                s.open = !s.open || s.key !== 'custom';
                wrap.querySelector('.rg-custom').hidden = !s.open;
                wrap.querySelectorAll('[data-rg-key]').forEach(b => b.classList.toggle('on', b === k || (b.dataset.rgKey === s.key && !s.open)));
                if (s.open) wrap.querySelector('[data-rg-from]')?.focus();
                return;
            }
            s.key = k.dataset.rgKey; s.open = false; emit(scope); return;
        }
        const st = e.target.closest('[data-rg-step]');
        if (st) {
            if (st.disabled) return;
            const dir = Number(st.dataset.rgStep), r = get(scope), today = ymd(new Date());
            let from, to;
            const wholeMonth = r.from.endsWith('-01') && (r.to === monthEnd(r.from) || (s.key === 'month'));
            if (wholeMonth) {
                // חודש שלם: עוברים לחודש הקודם או הבא
                const [y, m] = r.from.split('-').map(Number);
                const nm = m + dir, yy = y + Math.floor((nm - 1) / 12), mm = ((nm - 1) % 12 + 12) % 12 + 1;
                from = `${yy}-${String(mm).padStart(2, '0')}-01`; to = monthEnd(from);
            } else {
                from = addDays(r.from, dir * r.days); to = addDays(r.to, dir * r.days);
            }
            if (to > today) { to = today; if (!wholeMonth) from = addDays(today, -(r.days - 1)); }
            if (from > to) return;
            const yest = addDays(today, -1);
            if (from === to && to === today) s.key = 'today';
            else if (from === to && to === yest) s.key = 'yesterday';
            else if (wholeMonth && from === today.slice(0, 8) + '01') s.key = 'month';
            else { s.key = 'custom'; s.custom = { from, to }; }
            s.open = false; emit(scope); return;
        }
        if (e.target.closest('[data-rg-apply]')) {
            const from = wrap.querySelector('[data-rg-from]').value, to = wrap.querySelector('[data-rg-to]').value;
            if (!from || !to) return;
            s.key = 'custom'; s.custom = { from, to }; s.open = false; emit(scope);
        }
    });
    window.ElyaRange = { html, get, dm, dmy, addDays, span, ymd };

    // ---------- גרף ----------
    const CH = new Map(); // id -> { cfg, metric, sel }
    const HEB_MONTHS = ['ינו׳', 'פבר׳', 'מרץ', 'אפר׳', 'מאי', 'יוני', 'יולי', 'אוג׳', 'ספט׳', 'אוק׳', 'נוב׳', 'דצמ׳'];

    // מחלק לסלים לפי שעה, יום, שבוע או חודש, וממלא אפס בימים בלי נתונים
    function buckets(cfg) {
        const keys = cfg.metrics.map(m => m.key).concat((cfg.extra || []).map(m => m.key));
        const zero = () => Object.fromEntries(keys.map(k => [k, 0]));
        const add = (b, p) => keys.forEach(k => { b[k] += Number(p[k]) || 0; });
        if (cfg.hourly) {
            const list = Array.from({ length: 24 }, (_, h) => ({ label: `${h}:00`, title: `${dmy(cfg.from)} · ${h}:00–${h + 1}:00`, ...zero() }));
            (cfg.points || []).forEach(p => { const h = Number(p.hour); if (h >= 0 && h < 24) add(list[h], p); });
            // היום: השעות שעוד לא הגיעו לא נספרות בממוצע ומסומנות באפור
            if (cfg.from === ymd(new Date())) {
                const now = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false })) % 24;
                list.forEach((b, h) => { if (h > now) b.future = true; });
            }
            return { list, unit: 'שעה', peakWord: 'השעה החזקה' };
        }
        const n = span(cfg.from, cfg.to);
        const by = n <= 62 ? 'day' : n <= 200 ? 'week' : 'month';
        const list = [], index = new Map();
        for (let i = 0; i < n; i++) {
            const d = addDays(cfg.from, i);
            let k, start;
            if (by === 'day') { k = d; start = d; }
            else if (by === 'week') { k = Math.floor(i / 7); start = addDays(cfg.from, k * 7); }
            else { k = d.slice(0, 7); start = d; }
            if (!index.has(k)) {
                const end = by === 'day' ? d : by === 'week' ? (addDays(start, 6) > cfg.to ? cfg.to : addDays(start, 6)) : null;
                const [yy, mm] = d.split('-').map(Number);
                const b = by === 'month'
                    ? { label: `${HEB_MONTHS[mm - 1]} ${String(yy).slice(2)}`, title: `${HEB_MONTHS[mm - 1]} ${yy}`, ...zero() }
                    : by === 'week'
                        ? { label: dm(start), title: `שבוע ${dm(start)} – ${dm(end)}`, ...zero() }
                        : { label: dm(d), title: new Date(d + 'T12:00:00').toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'numeric' }), ...zero() };
                index.set(k, b); list.push(b);
            }
            if (by === 'month') { const b = index.get(k); b._last = d; }
        }
        (cfg.points || []).forEach(p => {
            const d = String(p.date || '').slice(0, 10); if (d < cfg.from || d > cfg.to) return;
            const i = span(cfg.from, d) - 1;
            const k = by === 'day' ? d : by === 'week' ? Math.floor(i / 7) : d.slice(0, 7);
            const b = index.get(k); if (b) add(b, p);
        });
        return { list, unit: by === 'day' ? 'יום' : by === 'week' ? 'שבוע' : 'חודש', peakWord: by === 'day' ? 'היום החזק' : by === 'week' ? 'השבוע החזק' : 'החודש החזק' };
    }
    function niceMax(v) {
        if (v <= 0) return { max: 4, step: 1 };
        const raw = v / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
        const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
        const st = step < 1 ? 1 : step;
        return { max: Math.ceil(v / st) * st, step: st };
    }
    const short = v => v >= 1e6 ? (Math.round(v / 1e5) / 10).toLocaleString('he-IL') + 'M' : v >= 1e4 ? (Math.round(v / 100) / 10).toLocaleString('he-IL') + 'K' : Math.round(v).toLocaleString('he-IL');

    function draw(id) {
        const c = CH.get(id), el = document.getElementById(id);
        if (!c || !el) return;
        const { cfg } = c, m = cfg.metrics.find(x => x.key === c.metric) || cfg.metrics[0];
        const { list, unit, peakWord } = buckets(cfg);
        c.list = list;
        const vals = list.map(b => b[m.key]), total = vals.reduce((a, v) => a + v, 0);
        const counted = list.filter(b => !b.future).length || 1;
        const all = cfg.metrics.concat(cfg.extra || []);
        const seg = cfg.metrics.length > 1 ? `<div class="seg xc-seg" role="group" aria-label="מה להציג בגרף">${cfg.metrics.map(x =>
            `<button type="button" data-xc-metric="${x.key}" class="${x.key === m.key ? 'on' : ''}" aria-pressed="${x.key === m.key}">${esc(x.label)}</button>`).join('')}</div>` : '';
        if (!total) {
            el.innerHTML = `<div class="xc-top">${seg}</div><div class="xc-empty">אין ${esc(m.label)} בתקופה הזאת</div>`;
            return;
        }
        const W = 680, H = 230, top = 14, bottom = 26, axisW = 46, left = 6;
        const { max, step } = niceMax(Math.max(...vals));
        const n = list.length, plotW = W - axisW - left, bw = plotW / n;
        const y = v => top + (H - top - bottom) * (1 - v / max);
        // מימין לשמאל: הישן מימין, החדש משמאל, כמו שקוראים
        const x = i => W - axisW - (i + 1) * bw;
        const ticks = []; for (let v = 0; v <= max + 1e-9; v += step) ticks.push(v);
        const avg = total / counted;
        let peak = 0; list.forEach((b, i) => { if (b[m.key] > list[peak][m.key]) peak = i; });
        const showAvg = counted > 1;
        const labels = n <= 14;
        const firstFuture = list.findIndex(b => b.future);
        const every = Math.max(1, Math.ceil(n / (cfg.hourly ? 8 : 7)));
        const fmt = m.fmt || (v => Math.round(v).toLocaleString('he-IL'));
        const sum = `סה״כ <b>${esc(fmt(total))}</b>`
            + (showAvg ? ` · ממוצע ל${unit} <b>${esc(m.fmt ? fmt(avg) : (avg < 10 ? Math.round(avg * 10) / 10 : Math.round(avg)).toLocaleString('he-IL'))}</b> · ${peakWord}: <b>${esc(list[peak].label)}</b>` : '');
        el.innerHTML = `<div class="xc-top">${seg}<span class="xc-sum">${sum}</span></div>
            <div class="xc-wrap">
                <svg viewBox="0 0 ${W} ${H}" class="xc-svg" role="img" aria-label="${esc(m.label)} לפי ${unit}">
                    ${ticks.map(v => `<line class="xc-grid" x1="${left}" x2="${W - axisW}" y1="${y(v)}" y2="${y(v)}"/>
                        <text class="xc-ax" x="${W - axisW + 6}" y="${y(v) + 4}" text-anchor="start">${esc(m.axis ? m.axis(v) : short(v))}</text>`).join('')}
                    ${firstFuture >= 0 ? `<rect class="xc-future" x="${left}" y="${top}" width="${x(firstFuture) + bw - left}" height="${H - top - bottom}"/>
                        <text class="xc-futl" x="${(left + x(firstFuture) + bw) / 2}" y="${top + 16}" text-anchor="middle">עוד לא הגיע</text>` : ''}
                    ${list.map((b, i) => {
                        if (b.future) return '';
                        const h = Math.max(b[m.key] > 0 ? 2 : 0, y(0) - y(b[m.key]));
                        const bwid = Math.min(bw * (bw > 12 ? .72 : .8), 46);
                        const bx = x(i) + (bw - bwid) / 2;
                        const lab = labels && b[m.key] > 0 ? `<text class="xc-val" x="${x(i) + bw / 2}" y="${y(0) - h - 5}" text-anchor="middle">${esc(m.axis ? m.axis(b[m.key]) : short(b[m.key]))}</text>` : '';
                        return `<rect class="xc-bar${c.sel === i ? ' sel' : ''}" x="${bx}" y="${y(0) - h}" width="${Math.max(1.5, bwid)}" height="${h}" rx="${Math.min(4, bwid / 4)}"/>${lab}`;
                    }).join('')}
                    ${showAvg ? `<line class="xc-avg" x1="${left}" x2="${W - axisW}" y1="${y(avg)}" y2="${y(avg)}"/>
                    <text class="xc-avgl" x="${left + 2}" y="${y(avg) - 4}" style="direction:ltr" text-anchor="start">ממוצע</text>` : ''}
                    ${list.map((b, i) => i % every === 0 ? `<text class="xc-ax" x="${x(i) + bw / 2}" y="${H - 8}" text-anchor="middle">${esc(b.label)}</text>` : '').join('')}
                    ${list.map((b, i) => `<rect class="xc-hit" data-xc-i="${i}" x="${x(i)}" y="${top}" width="${bw}" height="${H - top - bottom}"/>`).join('')}
                </svg>
                <div class="xc-tip" hidden></div>
            </div>
            <p class="muted small xc-hint">נגיעה בעמודה מראה את כל המספרים של אותו ${unit}.</p>`;
        if (c.sel !== null && c.sel !== undefined && c.sel < n) tip(id, c.sel);
        c.all = all;
    }
    function tip(id, i) {
        const c = CH.get(id), el = document.getElementById(id); if (!c || !el || !c.list) return;
        const b = c.list[i], t = el.querySelector('.xc-tip'); if (!b || !t || b.future) return;
        const all = c.cfg.metrics.concat(c.cfg.extra || []);
        t.innerHTML = `<b>${esc(b.title)}</b>${all.map(mm => `<span class="${mm.key === c.metric ? 'cur' : ''}">${esc(mm.label)}: <b>${esc((mm.fmt || (v => Math.round(v).toLocaleString('he-IL')))(b[mm.key]))}</b></span>`).join('')}`;
        t.hidden = false;
        el.querySelectorAll('.xc-bar').forEach((r, j) => r.classList.toggle('sel', j === i));
        // ממקמים את הבועה מעל העמודה, בתוך גבולות הגרף
        const hit = el.querySelector(`.xc-hit[data-xc-i="${i}"]`), wrap = el.querySelector('.xc-wrap');
        if (hit && wrap) {
            const hr = hit.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
            const center = hr.left + hr.width / 2 - wr.left;
            const tw = t.offsetWidth;
            t.style.left = Math.max(0, Math.min(wr.width - tw, center - tw / 2)) + 'px';
        }
    }
    function mount(el, cfg) {
        if (!el) return;
        if (!el.id) el.id = 'xc' + Math.random().toString(36).slice(2, 8);
        const old = CH.get(el.id);
        const metric = old && cfg.metrics.some(x => x.key === old.metric) ? old.metric : (cfg.metric || cfg.metrics[0].key);
        CH.set(el.id, { cfg, metric, sel: null });
        el.classList.add('xc');
        draw(el.id);
    }
    const chartOf = node => { const el = node.closest('.xc'); return el && CH.has(el.id) ? el.id : null; };
    document.addEventListener('click', e => {
        const b = e.target.closest('[data-xc-metric]');
        if (b) { const id = chartOf(b); if (id) { CH.get(id).metric = b.dataset.xcMetric; draw(id); } return; }
        const h = e.target.closest('.xc-hit');
        if (h) { const id = chartOf(h); if (id) { const c = CH.get(id); c.sel = Number(h.dataset.xcI); tip(id, c.sel); } }
    });
    document.addEventListener('pointerover', e => {
        if (e.pointerType !== 'mouse') return;
        const h = e.target.closest?.('.xc-hit'); if (!h) return;
        const id = chartOf(h); if (id) { CH.get(id).sel = Number(h.dataset.xcI); tip(id, CH.get(id).sel); }
    });
    window.ElyaChart = { mount };
})();
