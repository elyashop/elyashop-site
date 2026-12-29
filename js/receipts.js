/* Elyashop — קבלות של החנות: הגדרות, רשימה, ביטול וייצוא. ההפקה עצמה נעשית בשרת (pay > issue_receipt) */
(function () {
    'use strict';
    const A = window.ELYA_ADMIN;
    if (!A) return;
    const { db, $, esc, toast, fail, busy } = A;
    const VIA = { sumit: 'אשראי באתר', card_phone: 'אשראי בטלפון', bit: 'ביט', paybox: 'פייבוקס', transfer: 'העברה בנקאית', cash: 'מזומן' };
    const money = n => '₪' + (Math.round(Number(n || 0) * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 });
    const day = d => new Date(d).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' });
    let list = [], priv = {}, set = {};

    async function load() {
        const [r, c] = await Promise.all([
            db.from('receipts').select('*').order('number', { ascending: false }).limit(5000),
            db.from('site_config').select('key,value').in('key', ['settings', 'receipts_private'])
        ]);
        if (r.error) return fail(r.error, 'טעינת הקבלות');
        if (c.error) return fail(c.error, 'טעינת הגדרות הקבלות');
        list = r.data || [];
        for (const x of c.data || []) { if (x.key === 'settings') set = x.value || {}; else priv = x.value || {}; }
        render();
    }
    function render() {
        const active = window.ELYA_OWN_RECEIPTS(set);
        const state = active ? '✅ פעיל. הקבלות יוצאות מכאן' : set.ownReceipts ? `🕒 יתחיל לבד ב-${day(set.ownReceiptsFrom)}` : '⏸ כבוי. הקבלות יוצאות מ-SUMIT';
        const sum = list.filter(x => !x.cancelled_at).reduce((a, x) => a + Number(x.amount), 0);
        $('#rc-state').textContent = state;
        $('#rc-body').innerHTML = `
            <form id="rc-form" class="grid-form">
                <label>שם העוסק (כמו במע"מ)<input id="rc-name" maxlength="100" value="${esc(priv.issuerName || '')}"></label>
                <label>מספר עוסק<input id="rc-id" dir="ltr" maxlength="12" value="${esc(priv.businessId || '')}"></label>
                <label>כתובת העסק<input id="rc-addr" maxlength="150" value="${esc(priv.address || '')}"></label>
                <label>מספר הקבלה הראשונה<input id="rc-start" type="number" min="1" step="1" value="${esc(priv.startNumber || 41207)}" ${list.length ? 'disabled title="כבר יצאו קבלות, אי אפשר לשנות"' : ''}></label>
                <label>מתחיל בתאריך<input id="rc-from" type="date" value="${esc(set.ownReceiptsFrom || '2027-01-01')}"></label>
                <label style="flex-direction:row;align-items:center;gap:.5rem"><input id="rc-on" type="checkbox" style="width:auto" ${set.ownReceipts ? 'checked' : ''}> להפיק קבלות מהמערכת של החנות</label>
                <p class="wide muted small">הפרטים האלה מופיעים רק על הקבלה, לא באתר. ביום המעבר צריך גם לסמן ב-SUMIT, בהגדרות מודול סליקת אשראי, "הפקת מסמכי טיוטה בלבד". אחרת על תשלום באשראי ייצאו שתי קבלות.</p>
                <button class="btn primary" type="submit" id="rc-save">שמירה</button>
            </form>
            <div class="card-head" style="margin-top:1rem"><h3 style="margin:0">${list.length ? `${list.length} קבלות · ${money(sum)}` : 'עוד לא יצאו קבלות'}</h3>${list.length ? '<button type="button" class="btn small" id="rc-csv">ייצוא לאקסל</button>' : ''}</div>
            ${list.map(x => `<div class="small" style="padding:.5rem 0;border-top:1px solid #eee${x.cancelled_at ? ';opacity:.6' : ''}">
                <b>${x.number}</b> · ${esc(day(x.issued_at))} · ${esc(x.customer_name)} · ${esc(x.order_number)} · <b>${money(x.amount)}</b> · ${esc(VIA[x.via] || x.via)}
                ${x.cancelled_at ? ` · <b style="color:#c53030">בוטלה</b> (${esc(x.cancel_reason)})` : ''}
                · <a href="receipt?n=${x.number}" target="_blank" rel="noopener">${x.printed_at ? 'צפייה' : 'הדפסה'}</a>
                ${x.cancelled_at ? '' : ` · <button type="button" class="link" data-rc-cancel="${x.number}">ביטול</button>`}</div>`).join('')}`;
    }
    async function save(btn) {
        const p = { ...priv, issuerName: $('#rc-name').value.trim(), businessId: $('#rc-id').value.replace(/\D/g, ''), address: $('#rc-addr').value.trim() };
        if (!list.length) p.startNumber = Math.max(1, parseInt($('#rc-start').value, 10) || 41207);
        const on = $('#rc-on').checked, from = $('#rc-from').value || '2027-01-01';
        if (on && (!p.issuerName || !p.businessId)) return toast('כדי להדליק צריך שם ומספר עוסק', true);
        if (on && !set.ownReceipts && !confirm(`מ-${day(from)} הקבלות ייצאו מהמערכת של החנות ולא מ-SUMIT. להמשיך?`)) return;
        await busy(btn, async () => {
            const a = await db.from('site_config').update({ value: p, updated_at: new Date().toISOString() }).eq('key', 'receipts_private');
            if (a.error) return fail(a.error, 'שמירת פרטי הקבלות');
            // קוראים שוב כדי לא לדרוס הגדרות אחרות
            const { data, error } = await db.from('site_config').select('value').eq('key', 'settings').single();
            if (error) return fail(error, 'שמירת ההגדרות');
            const b = await db.from('site_config').update({ value: { ...data.value, ownReceipts: on, ownReceiptsFrom: from }, updated_at: new Date().toISOString() }).eq('key', 'settings');
            if (b.error) return fail(b.error, 'שמירת ההגדרות');
            const st = A.state();
            if (st.settings) Object.assign(st.settings, { ownReceipts: on, ownReceiptsFrom: from });
            toast('נשמר');
            await load();
        });
    }
    function csv() {
        const q = v => `"${String(v ?? '').replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
        const rows = [['מספר', 'תאריך', 'לקוח', 'הזמנה', 'סכום', 'אמצעי תשלום', 'בוטלה', 'סיבת ביטול'],
            ...[...list].reverse().map(x => [x.number, day(x.issued_at), x.customer_name, x.order_number, x.amount, VIA[x.via] || x.via, x.cancelled_at ? day(x.cancelled_at) : '', x.cancel_reason])];
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
        a.download = 'receipts.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    document.addEventListener('submit', e => { if (e.target.id === 'rc-form') { e.preventDefault(); save($('#rc-save')); } });
    document.addEventListener('click', async e => {
        if (e.target.closest('#rc-csv')) return csv();
        const b = e.target.closest('[data-rc-cancel]');
        if (!b) return;
        const x = list.find(r => String(r.number) === b.dataset.rcCancel);
        const note = x.via === 'sumit' ? 'ההזמנה תישאר משולמת, ותוכל להפיק לה קבלה חדשה.' : 'ההזמנה תחזור ל"לא שולם".';
        const why = prompt(`ביטול קבלה ${x.number} (${money(x.amount)}).\nהמספר נשאר ברשימה כמבוטל. ${note}\nמה הסיבה?`);
        if (!why || !why.trim()) return;
        const { error } = await db.rpc('receipt_cancel', { p_number: x.number, p_reason: why.trim() });
        if (error) return fail(error, 'ביטול הקבלה');
        toast('הקבלה בוטלה');
        load();
    });
    document.addEventListener('elya:tab', e => { if (e.detail === 'expenses') load(); });
})();
