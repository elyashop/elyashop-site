/* הדפסת קבלה (רק למנהל). ההדפסה הראשונה היא "מקור", וכל השאר "העתק" */
(function () {
    'use strict';
    const cfg = window.ELYA_CONFIG || {};
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
    const $ = s => document.querySelector(s);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = n => '₪' + Number(n).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const day = d => new Date(d).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' });
    const VIA = { sumit: 'כרטיס אשראי', max: 'כרטיס אשראי', card_phone: 'כרטיס אשראי', bit: 'ביט', paybox: 'פייבוקס', transfer: 'העברה בנקאית', cash: 'מזומן' };
    const msg = t => { $('#root').innerHTML = `<div class="msg">${t}</div>`; $('.bar').style.display = 'none'; };

    function html(r) {
        const s = r.issuer || {};
        const rows = (r.items || []).map(i => `<tr><td>${esc(i.name)}${i.option ? ' · ' + esc(i.option) : ''}</td><td>${esc(i.qty)}</td><td>${money(i.price * i.qty)}</td></tr>`).join('');
        return `<section class="rc">
            <div class="head">
                <div><b>${esc(s.name)}</b><br>Elyashop<br>עוסק פטור ${esc(s.businessId)}${s.address ? `<br>${esc(s.address)}` : ''}</div>
                <div class="title"><b>קבלה ${esc(r.number)}</b>תאריך: ${esc(day(r.issued_at))}<br><span class="kind" id="kind">${r.printed_at || r.emailed_at ? 'העתק' : 'מקור'}</span></div>
            </div>
            ${r.cancelled_at ? `<div class="void">מבוטלת · ${esc(day(r.cancelled_at))} · ${esc(r.cancel_reason)}</div>` : ''}
            <p>התקבל מאת: <b>${esc(r.customer_name)}</b>${r.customer_address ? `<br>כתובת: ${esc(r.customer_address)}` : ''}<br>עבור: הזמנה ${esc(r.order_number)}</p>
            <table>
                <thead><tr><th>פירוט</th><th>כמות</th><th>סכום</th></tr></thead>
                <tbody>${rows}
                    ${Number(r.shipping) ? `<tr><td>משלוח</td><td>1</td><td>${money(r.shipping)}</td></tr>` : ''}
                    ${Number(r.discount) ? `<tr><td>הנחה</td><td></td><td dir="ltr">-${money(r.discount)}</td></tr>` : ''}
                    <tr class="total"><td colspan="2">סה"כ התקבל</td><td>${money(r.amount)}</td></tr></tbody>
            </table>
            <p>אמצעי תשלום: <b>${esc(VIA[r.via] || r.via)}</b></p>
            <div class="sign">חתימה</div>
        </section>`;
    }
    (async () => {
        const { data: { session } } = await db.auth.getSession();
        if (!session) return msg('צריך להתחבר לפאנל הניהול קודם. <a href="admin">לכניסה</a>');
        const n = Number(new URLSearchParams(location.search).get('n'));
        if (!Number.isInteger(n) || n < 1) return msg('לא נבחרה קבלה');
        const { data: r, error } = await db.from('receipts').select('*').eq('number', n).maybeSingle();
        if (error) return msg('לא הצלחנו לטעון את הקבלה: ' + esc(error.message));
        if (!r) return msg('הקבלה לא נמצאה');
        document.title = `קבלה ${r.number}`;
        $('#count').textContent = `קבלה ${r.number}`;
        $('#root').innerHTML = html(r);
        $('#print').addEventListener('click', async () => {
            if (r.cancelled_at) { window.print(); return; }
            const { data: first, error: e } = await db.rpc('receipt_print', { p_number: r.number });
            if (e) { alert('ההדפסה לא נרשמה: ' + e.message); return; }
            $('#kind').textContent = first ? 'מקור' : 'העתק';
            window.print();
        });
    })();
})();
