/* חזרה מדף התשלום של SUMIT: אימות בשרת ותצוגת התוצאה */
(function () {
    const { $, esc, money } = E;
    const q = new URLSearchParams(location.search);
    const order = (q.get('o') || q.get('OG-ExternalIdentifier') || '').trim();
    const paymentId = (q.get('OG-PaymentID') || '').trim();
    const cancelled = q.get('cancel') === '1';

    function show(title, text, actions, ok) {
        $('#pay-result').innerHTML = `
            ${ok ? '<div class="check"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg></div>' : ''}
            <h1 style="font-size:28px" tabindex="-1" id="pay-title">${esc(title)}</h1>
            <p style="font-size:18px">${text}</p>
            <div class="actions" style="justify-content:center;margin-top:16px">${actions}</div>`;
        $('#pay-result').classList.toggle('success', !!ok);
        $('#pay-title').focus();
    }
    const wa = () => `<a class="btn btn-ghost" href="${esc(E.waLink(`היי, לגבי התשלום על הזמנה ${order}`))}" target="_blank" rel="noopener">כתבו לנו בוואטסאפ</a>`;
    const retry = () => `<button type="button" class="btn btn-primary" id="pay-retry">לנסות לשלם שוב</button>`;

    async function retryPay(btn) {
        btn.disabled = true; btn.textContent = 'פותחים דף תשלום...';
        const r = await E.db.functions.invoke('pay', { body: { action: 'start', order } });
        const url = r.data && r.data.url;
        if (url && /^https:\/\//.test(url)) { location.href = url; return; }
        btn.disabled = false; btn.textContent = 'לנסות לשלם שוב';
        show('לא הצלחנו לפתוח את דף התשלום', 'ההזמנה שמורה אצלנו. ניצור איתך קשר לתשלום בביט, בפייבוקס או באשראי בטלפון.', wa());
    }
    document.addEventListener('click', e => { const b = e.target.closest('#pay-retry'); if (b) retryPay(b); });

    E.boot('', async () => {
        if (!/^E\d{3,9}$/.test(order)) { show('לא מצאנו את ההזמנה', 'אם שילמת וקיבלת את הדף הזה, כתבו לנו ונבדוק.', wa()); return; }
        if (cancelled || !paymentId) {
            show('התשלום לא הושלם', `ההזמנה <b>${esc(order)}</b> שמורה אצלנו. אפשר לנסות שוב, או לשלם בביט / פייבוקס ואנחנו ניצור קשר.`, retry() + wa());
            return;
        }
        const r = await E.db.functions.invoke('pay', { body: { action: 'verify', order, payment_id: paymentId } });
        if (r.data && r.data.paid) {
            E.track('payment_confirmed', { transaction_id: order, currency: 'ILS', value: Number(r.data.total) });
            show('התשלום התקבל, תודה!', `הזמנה <b>${esc(order)}</b> שולמה (${esc(money(r.data.total))}). ${r.data.own_receipt ? (E.settings.receiptEmail ? 'הקבלה נשלחת למייל או נמסרת יחד עם ההזמנה' : 'הקבלה תימסר יחד עם ההזמנה') : 'הקבלה נשלחת אליך'}, ונעדכן כשההזמנה יוצאת.`,
                `<a class="btn btn-primary" href="./">חזרה לחנות</a><a class="btn btn-ghost" href="track?o=${encodeURIComponent(order)}">מעקב אחרי ההזמנה</a>`, true);
            return;
        }
        show('לא הצלחנו לאשר את התשלום', `אם החיוב עבר, אל דאגה: נבדוק את הזמנה <b>${esc(order)}</b> מול חברת הסליקה ונחזור אליך.`, retry() + wa());
    });
})();
