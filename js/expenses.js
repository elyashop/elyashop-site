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

    const X = { list: [], orders: [], variants: [], editId: null, period: 'month', loaded: false, receipt: null, items: [], orig: null };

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
        if (!X.variants.length) {
            const { data: prods } = await db.from('products').select('id,name,active,sort_order,product_variants(id,option,active)').order('sort_order');
            X.variants = (prods || []).flatMap(p => (p.product_variants || []).map(v => ({ id: v.id, label: `${p.name} · ${v.option}`, name: p.name, option: v.option, on: p.active && v.active !== false })));
        }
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
            <td>${e.receipt_path ? `<button class="link" data-ex-receipt="${e.id}">קבלה</button> ` : ''}${e.category === 'supplier' && e.receipt_path && !(e.items || []).some(i => i.applied) ? `<button class="link" data-ex-map="${e.id}">שיוך למוצרים</button> ` : ''}<button class="link danger" data-ex-del="${e.id}">מחיקה</button></td></tr>`).join('')}</tbody></table>`
            : '<p class="muted">אין הוצאות בתקופה הזו.</p>';
    }

    // התאמה אוטומטית של פריט מהקבלה לדגם באתר (לפי מילים משותפות ומספר לחצנים)
    function guess(name) {
        const n = String(name || '').toLowerCase();
        const words = w => String(w).toLowerCase().replace(/[,·()+]/g, ' ').split(/\s+/).filter(x => x.length > 2 && !['חכם', 'מתג', 'smart', 'tuya', 'wifi'].includes(x));
        const btn = (n.match(/(\d)\s*(?:לחצנ|כפתור|gang|button)/) || [])[1];
        let best = null, score = 0;
        for (const v of X.variants) {
            let sc = words(v.name).filter(w => n.includes(w) || (/^[לבהומש]/.test(w) && w.length > 3 && n.includes(w.slice(1)))).length * 2;
            if (/מתג/.test(n) && /מתג/.test(v.name)) sc += 1;
            if (btn && new RegExp('^' + btn + '\\s').test(v.option)) sc += 2;
            if (btn === '1' && /^1 |אחד/.test(v.option)) sc += 2;
            if (v.on) sc += 0.5;
            if (sc > score) { score = sc; best = v; }
        }
        return score >= 2.5 ? best.id : '';
    }
    const isILS = () => !X.orig || !X.orig.currency || X.orig.currency === 'ILS';
    function renderItems() {
        if (!X.items.length) { $('#ex-items').innerHTML = ''; return; }
        X.items.forEach(i => { if (i.variant_id === undefined) i.variant_id = guess(i.name); if (i.apply === undefined) i.apply = !!i.variant_id && !i.applied; });
        const opts = sel => `<option value="">— לא מוצר מהאתר —</option>` + X.variants.map(v => `<option value="${v.id}" ${v.id === sel ? 'selected' : ''}>${esc(v.label)}${v.on ? '' : ' (מוסתר)'}</option>`).join('');
        $('#ex-items').innerHTML = `<div class="muted small" style="margin:.4rem 0">פריטים מהקבלה. מסמנים לאיזה מוצר באתר שייך כל פריט, והכמות תתווסף ל"בדרך" והעלות (לפני הנחה) תתעדכן.</div>
            <table class="ex-items"><tbody>${X.items.map((i, k) => {
                const lp = i.list_price ?? i.price;
                return `<tr data-k="${k}">
                <td><div>${esc(i.name || '')}</div>
                    <select data-it="variant_id" style="margin-top:.3rem;max-width:100%">${opts(i.variant_id)}</select></td>
                <td style="white-space:nowrap">×<input data-it="qty" type="number" min="0" step="1" value="${Number(i.qty) || 1}" style="width:52px"></td>
                <td style="white-space:nowrap">${lp != null ? `${esc(String(lp))} ${isILS() ? '₪' : esc(X.orig.currency)}` : ''}${i.price != null && lp != null && Number(i.price) < Number(lp) ? `<div class="muted small">שולם ${esc(String(i.price))}</div>` : ''}${lp != null && isILS() ? `<div class="muted small">טווח <span dir="ltr">₪${Math.max(0, Math.round(lp - 5))}–${Math.round(Number(lp) + 5)}</span></div>` : ''}</td>
                <td>${i.applied ? '<span class="pill paid">עודכן</span>' : `<label style="display:flex;gap:.3rem;align-items:center;font-size:.8rem;white-space:nowrap"><input data-it="apply" type="checkbox" ${i.apply ? 'checked' : ''} style="width:auto">לעדכן</label>`}</td></tr>`;
            }).join('')}</tbody></table>`;
    }
    document.addEventListener('change', e => {
        const el = e.target.closest('#ex-items [data-it]');
        if (!el) return;
        const it = X.items[Number(el.closest('tr').dataset.k)];
        const f = el.dataset.it;
        if (f === 'apply') it.apply = el.checked;
        else if (f === 'qty') it.qty = Math.max(0, parseInt(el.value, 10) || 0);
        else { it.variant_id = el.value; it.apply = !!el.value; renderItems(); }
    });
    async function applyItems() {
        let n = 0;
        for (const it of X.items) {
            if (!it.apply || !it.variant_id || it.applied) continue;
            const lp = it.list_price ?? it.price;
            const { error } = await db.rpc('receipt_apply', { p_variant: it.variant_id, p_qty: Number(it.qty) || 0, p_cost: isILS() && lp != null ? Number(lp) : null });
            if (error) { fail(error, 'עדכון המלאי בדרך'); continue; }
            it.applied = true; delete it.apply; n++;
        }
        X.items.forEach(i => delete i.apply);
        return n;
    }

    function resetForm() {
        $('#ex-form').reset();
        $('#ex-date').value = today();
        $('#ex-note').textContent = '';
        $('#ex-drop-text').textContent = '📎 בחירת קבלה';
        X.receipt = null; X.items = []; X.orig = null; X.editId = null;
        $('#ex-save').textContent = 'שמירת ההוצאה';
        renderItems();
    }

    async function readReceipt(path, keepForm) {
        const { data, error: er } = await db.functions.invoke('receipt-read', { body: { path } });
        if (er || !data || data.error) {
            $('#ex-note').textContent = (data && data.error) || 'לא הצלחתי לקרוא את הקבלה. הקבלה נשמרה, אפשר למלא את הפרטים ידנית.';
            return;
        }
        const cur = String(data.currency || 'ILS').toUpperCase();
        X.orig = { currency: cur, total: data.total };
        X.items = Array.isArray(data.items) ? data.items : [];
        if (!keepForm) {
            if (data.date && /^\d{4}-\d{2}-\d{2}$/.test(data.date)) $('#ex-date').value = data.date;
            if (data.vendor) $('#ex-vendor').value = data.vendor;
            if (CAT[data.category]) $('#ex-cat').value = data.category;
            if (cur === 'ILS' && data.total != null) $('#ex-amount').value = data.total;
            else if (data.total_ils) $('#ex-amount').value = data.total_ils;
            if (X.items.length && !$('#ex-desc').value) $('#ex-desc').value = X.items.map(i => `${Number(i.qty) || 1} ${i.name}`).join(' + ').slice(0, 200);
        }
        $('#ex-note').textContent = cur !== 'ILS' && !data.total_ils
            ? `הקבלה ב-${cur}: ${data.total}. צריך להזין את הסכום בשקלים כפי שירד מהכרטיס.`
            : 'הפרטים מולאו מהקבלה. כדאי לבדוק לפני השמירה.';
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
            await readReceipt(path);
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
                currency: X.orig?.currency || 'ILS',
                original_amount: X.orig && X.orig.currency !== 'ILS' ? X.orig.total : null,
            };
            if (!(row.amount >= 0)) return toast('צריך סכום בשקלים', true);
            const n = await applyItems();
            row.items = X.items;
            const { error } = X.editId ? await db.from('expenses').update(row).eq('id', X.editId) : await db.from('expenses').insert(row);
            if (error) return fail(error, 'שמירת ההוצאה');
            toast(n ? `ההוצאה נשמרה. עודכנו ${n} מוצרים: הכמות נוספה ל"בדרך" והעלות התעדכנה` : 'ההוצאה נשמרה');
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
        const mp = e.target.closest('[data-ex-map]');
        if (mp) {
            const x = X.list.find(r => String(r.id) === mp.dataset.exMap);
            resetForm();
            X.editId = x.id; X.receipt = x.receipt_path;
            $('#ex-cat').value = x.category; $('#ex-date').value = x.spent_on; $('#ex-amount').value = x.amount;
            $('#ex-vendor').value = x.vendor || ''; $('#ex-desc').value = x.description || '';
            $('#ex-save').textContent = 'שמירה ועדכון המוצרים';
            $('#ex-drop-text').textContent = '⏳ קורא שוב את הקבלה…';
            $('#ex-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
            await readReceipt(x.receipt_path, true);
            $('#ex-drop-text').textContent = '✏️ עריכת הוצאה קיימת';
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
