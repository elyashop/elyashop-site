/* Elyashop — הוצאות ורווח: קבלות מספקים, פרסום ומשלוחים, מול ההכנסות מההזמנות */
(function () {
    'use strict';
    const A = window.ELYA_ADMIN;
    if (!A) return;
    const { db, $, $$, esc, toast, fail, busy } = A;

    const CAT = { supplier: 'קניית סחורה', ads: 'פרסום', shipping: 'משלוחים ודואר', tools: 'תוכנה ושירותים', other: 'אחר' };
    const PAID = ['paid', 'shipped', 'delivered'];
    const money = n => '₪' + (Math.round(Number(n || 0) * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 });
    const day = d => new Date(d).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' });
    const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

    const X = { list: [], orders: [], period: 'month', loaded: false, receipt: null, items: [], orig: null };

    function range() {
        const n = new Date(), y = n.getFullYear(), m = n.getMonth();
        if (X.period === 'month') return [new Date(y, m, 1), new Date(y, m + 1, 1)];
        if (X.period === 'prev') return [new Date(y, m - 1, 1), new Date(y, m, 1)];
        if (X.period === 'year') return [new Date(y, 0, 1), new Date(y + 1, 0, 1)];
        return [new Date(2000, 0, 1), new Date(2100, 0, 1)];
    }
    const inRange = (d, [a, b]) => { const t = new Date(d); return t >= a && t < b; };

    async function load() {
        const [{ data, error }, { data: ords, error: e2 }] = await Promise.all([
            db.from('expenses').select('*').order('spent_on', { ascending: false }).order('id', { ascending: false }),
            db.from('orders').select('total,status,payment_status,paid_at,created_at').limit(5000),
        ]);
        if (error) return fail(error, 'טעינת ההוצאות');
        if (e2) return fail(e2, 'טעינת ההזמנות');
        X.list = data || [];
        X.orders = ords || [];
        X.loaded = true;
        render();
    }

    function render() {
        const r = range();
        const orders = (X.orders || []).filter(o => PAID.includes(o.status) || o.payment_status === 'paid')
            .filter(o => o.status !== 'cancelled' && inRange(o.paid_at || o.created_at, r));
        const income = orders.reduce((s, o) => s + Number(o.total || 0), 0);
        const ex = X.list.filter(e => inRange(e.spent_on + 'T12:00:00', r));
        const spent = ex.reduce((s, e) => s + Number(e.amount || 0), 0);
        const by = k => ex.filter(e => e.category === k).reduce((s, e) => s + Number(e.amount || 0), 0);
        const profit = income - spent;
        const ads = by('ads');
        $('#ex-kpis').innerHTML = `
            <div class="kpi"><div class="lbl">הכנסות (הזמנות ששולמו)</div><div class="val">${money(income)}</div><div class="muted small">${orders.length} הזמנות</div></div>
            <div class="kpi"><div class="lbl">הוצאות</div><div class="val">${money(spent)}</div>
                <div class="ex-cat-bars">${Object.keys(CAT).filter(k => by(k)).map(k => `<div><span>${CAT[k]}</span><span>${money(by(k))}</span></div>`).join('') || '<div><span>עוד אין הוצאות</span></div>'}</div></div>
            <div class="kpi"><div class="lbl">רווח</div><div class="val ${profit < 0 ? 'neg' : 'pos'}">${money(profit)}</div><div class="muted small">${income ? Math.round(profit / income * 100) + '% מההכנסות' : ''}</div></div>
            <div class="kpi"><div class="lbl">עלות פרסום להזמנה</div><div class="val">${ads && orders.length ? money(ads / orders.length) : '—'}</div><div class="muted small">${ads ? `${money(ads)} פרסום` : 'אין הוצאות פרסום בתקופה'}</div></div>`;

        $('#ex-count').textContent = ex.length ? `${ex.length} בתקופה` : '';
        $('#ex-list').innerHTML = ex.length ? `<table class="table stack-table"><thead><tr><th>תאריך</th><th>סוג</th><th>ספק</th><th>תיאור</th><th>סכום</th><th></th></tr></thead><tbody>${ex.map(e => `
            <tr><td data-label="תאריך">${day(e.spent_on)}</td><td data-label="סוג">${CAT[e.category] || e.category}</td>
            <td data-label="ספק">${esc(e.vendor || '')}</td><td data-label="תיאור">${esc(e.description || '')}${e.original_amount && e.currency !== 'ILS' ? ` <span class="muted small">(${e.original_amount} ${esc(e.currency)})</span>` : ''}</td>
            <td data-label="סכום"><b>${money(e.amount)}</b></td>
            <td>${e.receipt_path ? `<button class="link" data-ex-receipt="${e.id}">קבלה</button> ` : ''}<button class="link danger" data-ex-del="${e.id}">מחיקה</button></td></tr>`).join('')}</tbody></table>`
            : '<p class="muted">אין הוצאות בתקופה הזו.</p>';
    }

    function renderItems() {
        $('#ex-items').innerHTML = X.items.length ? `<table class="ex-items"><tbody>${X.items.map(i => `<tr><td>${esc(i.name || '')}</td><td>×${Number(i.qty) || 1}</td><td>${i.price != null ? esc(String(i.price)) + (X.orig?.currency && X.orig.currency !== 'ILS' ? ' ' + esc(X.orig.currency) : ' ₪') : ''}</td></tr>`).join('')}</tbody></table>` : '';
    }

    function resetForm() {
        $('#ex-form').reset();
        $('#ex-date').value = today();
        $('#ex-note').textContent = '';
        $('#ex-drop-text').textContent = '📎 בחירת קבלה';
        X.receipt = null; X.items = []; X.orig = null;
        renderItems();
    }

    // העלאת קבלה וקריאה אוטומטית
    $('#ex-file').addEventListener('change', async e => {
        const f = e.target.files[0];
        if (!f) return;
        if (f.size > 12e6) return toast('הקובץ גדול מדי (עד 12MB)', true);
        const drop = $('#ex-drop');
        drop.classList.add('busy');
        $('#ex-drop-text').textContent = '⏳ מעלה וקורא את הקבלה…';
        try {
            const ext = (f.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
            const path = `${new Date().getFullYear()}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
            const { error } = await db.storage.from('receipts').upload(path, f, { contentType: f.type || undefined });
            if (error) throw error;
            X.receipt = path;
            $('#ex-drop-text').textContent = '✅ ' + f.name;
            const { data, error: er } = await db.functions.invoke('receipt-read', { body: { path } });
            if (er || !data || data.error) {
                $('#ex-note').textContent = (data && data.error) || 'לא הצלחתי לקרוא את הקבלה. הקבלה נשמרה, אפשר למלא את הפרטים ידנית.';
                return;
            }
            if (data.date && /^\d{4}-\d{2}-\d{2}$/.test(data.date)) $('#ex-date').value = data.date;
            if (data.vendor) $('#ex-vendor').value = data.vendor;
            if (CAT[data.category]) $('#ex-cat').value = data.category;
            X.items = Array.isArray(data.items) ? data.items : [];
            const cur = String(data.currency || 'ILS').toUpperCase();
            X.orig = { currency: cur, total: data.total };
            if (cur === 'ILS' && data.total != null) $('#ex-amount').value = data.total;
            else if (data.total_ils) $('#ex-amount').value = data.total_ils;
            if (X.items.length && !$('#ex-desc').value) $('#ex-desc').value = X.items.map(i => `${Number(i.qty) || 1} ${i.name}`).join(' + ').slice(0, 200);
            $('#ex-note').textContent = cur !== 'ILS' && !data.total_ils
                ? `הקבלה ב-${cur}: ${data.total}. צריך להזין את הסכום בשקלים כפי שירד מהכרטיס.`
                : 'הפרטים מולאו מהקבלה. כדאי לבדוק לפני השמירה.';
            renderItems();
        } catch (err) {
            fail(err, 'העלאת הקבלה');
            $('#ex-drop-text').textContent = '📎 בחירת קבלה';
            X.receipt = null;
        } finally {
            drop.classList.remove('busy');
            e.target.value = '';
        }
    });

    $('#ex-form').addEventListener('submit', e => {
        e.preventDefault();
        busy($('#ex-save'), async () => {
            const row = {
                spent_on: $('#ex-date').value || today(),
                category: $('#ex-cat').value,
                vendor: $('#ex-vendor').value.trim() || null,
                description: $('#ex-desc').value.trim() || null,
                amount: Number($('#ex-amount').value),
                receipt_path: X.receipt,
                items: X.items,
                currency: X.orig?.currency || 'ILS',
                original_amount: X.orig && X.orig.currency !== 'ILS' ? X.orig.total : null,
            };
            if (!(row.amount >= 0)) return toast('צריך סכום בשקלים', true);
            const { error } = await db.from('expenses').insert(row);
            if (error) return fail(error, 'שמירת ההוצאה');
            toast('ההוצאה נשמרה');
            resetForm();
            await load();
        });
    });

    document.addEventListener('click', async e => {
        const rc = e.target.closest('[data-ex-receipt]');
        if (rc) {
            const x = X.list.find(r => String(r.id) === rc.dataset.exReceipt);
            const { data, error } = await db.storage.from('receipts').createSignedUrl(x.receipt_path, 600);
            if (error) return fail(error, 'פתיחת הקבלה');
            window.open(data.signedUrl, '_blank', 'noopener');
            return;
        }
        const del = e.target.closest('[data-ex-del]');
        if (del) {
            const x = X.list.find(r => String(r.id) === del.dataset.exDel);
            if (!x || !confirm(`למחוק את ההוצאה של ${money(x.amount)} מ-${day(x.spent_on)}? אי אפשר לבטל.`)) return;
            const { error } = await db.from('expenses').delete().eq('id', x.id);
            if (error) return fail(error, 'מחיקת ההוצאה');
            if (x.receipt_path) await db.storage.from('receipts').remove([x.receipt_path]);
            toast('נמחק');
            load();
        }
        const seg = e.target.closest('#ex-period button');
        if (seg) {
            X.period = seg.dataset.m;
            $$('#ex-period button').forEach(b => b.classList.toggle('on', b === seg));
            render();
        }
    });

    document.addEventListener('elya:tab', e => {
        if (e.detail !== 'expenses') return;
        if (!$('#ex-date').value) $('#ex-date').value = today();
        X.loaded ? render() : load();
    });
})();
