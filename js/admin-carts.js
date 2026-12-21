/* Elyashop ניהול — סלים באתר: מה הוסיפו לסל, כמה הגיעו לקופה וכמה לא הזמינו. בלי פרטי לקוחות.
   התקופה הולכת לפי בחירת התקופה של הדשבורד (admin-range.js). */
(function () {
    'use strict';
    const A = () => window.ELYA_ADMIN;
    const box = document.getElementById('carts-body');
    if (!A() || !box) return;
    const esc = A().esc;
    const money = n => '₪' + Math.round(Number(n) || 0).toLocaleString('he-IL');
    const LEFT_MS = 3600e3; // אחרי שעה בלי שינוי הסל נחשב כזה שלא הושלם
    let want = 0, ready = false, showAll = false, last = [];

    function variants() {
        const m = new Map();
        for (const p of A().state().products || []) for (const v of p.product_variants || p.variants || []) m.set(String(v.id), { p, v, many: (p.product_variants || p.variants).length > 1 });
        return m;
    }
    function status(c) {
        if (c.stage === 'ordered') return ['הזמין', 'ok'];
        if (c.emptied) return ['רוקן את הסל', 'off'];
        if (Date.now() - new Date(c.updated_at) < LEFT_MS) return [c.stage === 'checkout' ? 'בקופה עכשיו' : 'פעיל עכשיו', 'now'];
        return [c.stage === 'checkout' ? 'הגיע לקופה ולא הזמין' : 'לא הזמין', 'left'];
    }
    const when = d => new Date(d).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

    async function load() {
        if (!ready) return;
        const r = window.ElyaRange.get('dash', '30'), my = ++want;
        const from = new Date(r.from + 'T00:00:00'), to = new Date(r.to + 'T00:00:00');
        to.setDate(to.getDate() + 1);
        const { data, error } = await A().db.from('site_carts').select('id,items,stage,emptied,created_at,updated_at')
            .gte('created_at', from.toISOString()).lt('created_at', to.toISOString()).order('updated_at', { ascending: false }).limit(1000);
        if (my !== want) return;
        if (error) { box.innerHTML = '<p class="muted">לא הצלחתי לטעון את הסלים. נסו לרענן את הדף.</p>'; return; }
        last = data || [];
        render();
    }
    function render() {
        document.getElementById('carts-note').textContent = window.ElyaRange.get('dash').label;
        if (!last.length) { box.innerHTML = '<p class="muted">עוד אין סלים בתקופה הזו. כשלקוח יוסיף מוצר לסל, זה יופיע כאן.</p>'; return; }
        const vars = variants();
        const sum = c => c.items.reduce((s, i) => s + (vars.get(String(i.variant_id))?.v.price || 0) * i.qty, 0);
        const ordered = last.filter(c => c.stage === 'ordered').length;
        const checkout = last.filter(c => c.stage !== 'cart').length;
        const left = last.filter(c => status(c)[1] === 'left');
        const pct = n => Math.round(n / last.length * 100) + '% מהסלים';
        const kpi = (l, v, s) => `<div class="kpi"><div class="lbl">${l}</div><div class="val">${v}</div><span class="delta flat">${s}</span></div>`;

        const top = new Map();
        for (const c of last) for (const pid of new Set(c.items.map(i => vars.get(String(i.variant_id))?.p.id).filter(Boolean))) {
            const t = top.get(pid) || { n: 0, sold: 0 };
            t.n++; if (c.stage === 'ordered') t.sold++;
            top.set(pid, t);
        }
        const names = new Map((A().state().products || []).map(p => [p.id, p.name]));
        const ranks = [...top].sort((a, b) => b[1].n - a[1].n).slice(0, 6), max = ranks[0]?.[1].n || 1;
        const list = showAll ? last.slice(0, 100) : last.slice(0, 6);
        box.innerHTML = `
            <div class="kpis ga-kpis">
                ${kpi('הוסיפו לסל', last.length, 'סלים באתר')}
                ${kpi('הגיעו לקופה', checkout, pct(checkout))}
                ${kpi('הזמינו', ordered, pct(ordered))}
                ${kpi('לא הזמינו', left.length, money(left.reduce((s, c) => s + sum(c), 0)) + ' בסלים האלה')}
            </div>
            <div class="carts-grid">
                <div><h3>מה הוסיפו הכי הרבה</h3>${ranks.map(([id, t]) => `<div class="rank"><span>${esc(names.get(id) || id)}</span><b>${t.n === 1 ? "סל אחד" : t.n + " סלים"} · ${t.sold} הזמינו</b><div class="meter"><i style="width:${Math.round(t.n / max * 100)}%"></i></div></div>`).join('')}</div>
                <div><h3>סלים אחרונים</h3>${list.map(c => {
                    const [label, cls] = status(c);
                    const lines = c.items.map(i => { const x = vars.get(String(i.variant_id)); return `${esc(x ? x.p.name + (x.many ? ' · ' + x.v.option : '') : 'מוצר שהוסר')}${i.qty > 1 ? ' ×' + i.qty : ''}`; });
                    return `<div class="cart-row"><div>${lines.join('<br>')}<small class="muted">${when(c.updated_at)}</small></div><div><b>${money(sum(c))}</b><span class="cart-tag ${cls}">${label}</span></div></div>`;
                }).join('')}${last.length > 6 ? `<button type="button" class="link" data-carts-all>${showAll ? 'להציג פחות' : 'לכל הסלים'}</button>` : ''}</div>
            </div>
            <p class="muted small">האתר לא יודע מי הלקוח עד שהוא ממלא פרטים בקופה, לכן אין כאן שמות. "לא הזמין" = עברה שעה בלי הזמנה. הסכומים לפי המחירים של היום.</p>`;
    }
    box.addEventListener('click', e => { if (e.target.closest('[data-carts-all]')) { showAll = !showAll; render(); } });
    document.addEventListener('elya:ready', () => { ready = true; load(); });
    if ((A().state().products || []).length) { ready = true; load(); } // הנתונים נטענו לפני שהקובץ הזה הגיע
    document.addEventListener('elya:range', e => { if (e.detail.scope === 'dash') load(); });
    document.addEventListener('elya:tab', e => { if (e.detail === 'dashboard') load(); });
})();
