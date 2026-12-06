/* מעקב הזמנה ללקוח */
(function () {
    const { $, esc, money } = E;
    const fmt = d => new Date(d).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

    function stepsFor(o) {
        const pickup = o.delivery === 'pickup';
        return [
            ['new', 'ההזמנה התקבלה'],
            ['confirmed', 'ההזמנה אושרה'],
            ['paid', 'התשלום התקבל'],
            ['shipped', pickup ? 'מוכנה לאיסוף' : 'יצאה למשלוח'],
            ['delivered', pickup ? 'נאספה' : 'נמסרה']
        ];
    }

    function render(o) {
        const log = {};
        (o.status_log || []).forEach(x => { log[x.status] = x.at; });
        const steps = stepsFor(o);
        const cur = steps.findIndex(s => s[0] === o.status);
        const cancelled = o.status === 'cancelled';
        const timeline = cancelled
            ? `<p class="stock-out" style="font-size:18px">ההזמנה בוטלה${log.cancelled ? ' · ' + esc(fmt(log.cancelled)) : ''}</p>`
            : `<ol class="timeline">${steps.map(([k, label], i) => `
                <li class="${i < cur ? 'done' : i === cur ? 'current' : ''}">
                    <span class="dot" aria-hidden="true"></span>
                    <div><b>${esc(label)}</b>${log[k] ? `<small>${esc(fmt(log[k]))}</small>` : ''}</div>
                </li>`).join('')}</ol>`;
        const tracking = o.tracking_number ? `
            <div class="card" style="padding:16px 18px;margin-top:16px">
                <b>מספר מעקב משלוח:</b> <span dir="ltr">${esc(o.tracking_number)}</span>
                ${o.tracking_url && /^https?:\/\//.test(o.tracking_url) ? `<br><a href="${esc(o.tracking_url)}" target="_blank" rel="noopener" style="font-weight:700">למעקב אצל חברת המשלוחים ←</a>` : ''}
            </div>` : '';
        $('#t-result').innerHTML = `
            <section class="card" style="padding:24px">
                <h2 style="font-size:24px;margin-bottom:4px">היי ${esc(o.first_name)}, הזמנה ${esc(o.order_number)}</h2>
                <p class="muted">הוזמנה ב-${esc(fmt(o.created_at))} · סה"כ ${money(o.total)}</p>
                ${timeline}
                ${tracking}
                <div style="margin-top:16px">${(o.items || []).map(i => `<div>${esc(i.name)} · ${esc(i.option)} ×${i.qty}</div>`).join('')}</div>
                <p style="margin-top:16px"><a href="${esc(E.waLink('היי, לגבי הזמנה ' + o.order_number))}" target="_blank" rel="noopener" style="font-weight:700">שאלה על ההזמנה? כתבו לנו בוואטסאפ</a></p>
            </section>`;
    }

    async function lookup(e) {
        if (e) e.preventDefault();
        const order = $('#t-order').value.trim(), phone = $('#t-phone').value.trim();
        const err = $('#t-error'); err.textContent = '';
        if (!/^[Ee]?\d{3,}$/.test(order)) { err.textContent = 'נא להזין מספר הזמנה, למשל E1001'; $('#t-order').focus(); return; }
        if (phone.replace(/\D/g, '').length < 9) { err.textContent = 'נא להזין את מספר הטלפון שהזנתם בהזמנה'; $('#t-phone').focus(); return; }
        const btn = $('#t-submit'); btn.disabled = true;
        const { data, error } = await E.db.rpc('track_order', { p_order_number: /^\d/.test(order) ? 'E' + order : order, p_phone: phone });
        btn.disabled = false;
        if (error) { err.textContent = 'משהו השתבש. נסו שוב בעוד רגע.'; return; }
        if (!data) { err.textContent = 'לא מצאנו הזמנה עם המספר והטלפון האלה. בדקו את הפרטים, או כתבו לנו בוואטסאפ.'; $('#t-result').innerHTML = ''; return; }
        render(data);
    }

    E.boot('track', async () => {
        const o = E.param('o');
        if (o) { $('#t-order').value = o; $('#t-phone').focus(); }
        $('#track-form').addEventListener('submit', lookup);
    });
})();
