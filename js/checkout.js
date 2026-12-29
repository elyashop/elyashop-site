/* סל וקופה */
(function () {
    const { $, $$, esc, money } = E;
    let coupon = null;   // { code, discount, subtotal }

    const delivery = () => ($('input[name="delivery"]:checked') || {}).value || 'delivery';
    const payMethod = () => ($('input[name="pay"]:checked') || {}).value || 'phone';
    function items() {
        return E.cart.map(i => { const f = E.findVariant(i.variant_id); return f ? { ...i, p: f.p, v: f.v } : null; }).filter(Boolean);
    }
    function totals() {
        const s = E.settings, list = items();
        const sub = list.reduce((a, i) => a + i.v.price * i.qty, 0);
        const disc = coupon ? Math.min(sub, coupon.discount) : 0;
        const ship = !list.length || delivery() === 'pickup' || sub - disc >= Number(s.freeShippingFrom) ? 0 : Number(s.shippingCost);
        return { sub, disc, ship, total: sub - disc + ship, list };
    }

    function renderEmpty() {
        $('#checkout-root').innerHTML = `
            <div class="card empty">
                <h1 style="font-size:28px">הסל ריק</h1>
                <p class="muted">עוד לא הוספתם מוצרים.</p>
                <a class="btn btn-primary" href="shop">לכל המוצרים</a>
            </div>`;
    }

    function render() {
        const t = totals(), s = E.settings;
        if (!t.list.length) { renderEmpty(); return; }
        if (coupon && coupon.subtotal !== t.sub) recheckCoupon();
        $('#lines').innerHTML = t.list.map(i => `
            <div class="line-item" data-id="${esc(i.v.id)}">
                <img src="${esc(i.v.image_url || i.p.image_url || E.NO_IMG)}" alt="" ${E.IMG_ERR}>
                <div class="li-body">
                    <b>${esc(i.p.name)}</b><small>${esc(i.v.option)}</small>
                    <div class="mini-qty">
                        <button type="button" data-q="-1" aria-label="הפחתת כמות של ${esc(i.p.name)}">−</button>
                        <span aria-live="polite">${i.qty}</span>
                        <button type="button" data-q="1" aria-label="הוספת כמות של ${esc(i.p.name)}">+</button>
                        <button type="button" class="trash-btn" data-remove aria-label="הסרת ${esc(i.p.name)} מהסל" title="הסרה מהסל"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg></button>
                    </div>
                </div>
                <b>${money(i.v.price * i.qty)}</b>
            </div>`).join('');
        $('#t-items').textContent = money(t.sub);
        $('#t-disc-row').hidden = !t.disc;
        $('#t-disc').textContent = '-' + money(t.disc);
        $('#t-ship').textContent = t.ship ? money(t.ship) : 'חינם';
        $('#t-total').textContent = money(t.total);
        $('#delivery-price').textContent = t.sub - t.disc >= Number(s.freeShippingFrom) ? 'חינם' : money(s.shippingCost);
        const left = Number(s.freeShippingFrom) - (t.sub - t.disc);
        $('#free-hint').textContent = delivery() === 'delivery' && left > 0 ? `עוד ${money(left)} ומשלוח חינם` : '';
        $('#submit').textContent = `${payMethod() === 'card' ? 'להמשך לתשלום' : 'שליחת ההזמנה'} · ${money(t.total)}`;
    }

    // ---------- קופון ----------
    async function applyCoupon(code, quiet) {
        const msg = $('#coupon-msg');
        if (!code) { coupon = null; msg.textContent = ''; render(); return; }
        const sub = totals().sub;
        const { data, error } = await E.db.rpc('check_coupon', { p_code: code, p_subtotal: sub });
        if (error) { msg.className = 'msg-err'; msg.textContent = 'שגיאה בבדיקת הקופון'; return; }
        if (data.valid) {
            coupon = { code: data.code, discount: Number(data.discount), subtotal: sub };
            msg.className = 'msg-ok'; msg.textContent = `✓ הקופון ${data.code} הופעל`;
        } else {
            coupon = null;
            msg.className = 'msg-err'; msg.textContent = data.message;
        }
        render();
    }
    function recheckCoupon() { const c = coupon.code; coupon.subtotal = totals().sub; applyCoupon(c, true); }

    // ---------- שליחה ----------
    async function submit(e) {
        e.preventDefault();
        const err = $('#form-error'); err.textContent = '';
        const d = delivery();
        const c = {
            name: $('#f-name').value.trim(), phone: $('#f-phone').value.trim(), email: $('#f-email').value.trim(),
            delivery: d, city: $('#f-city').value.trim(), street: $('#f-street').value.trim(), notes: $('#f-notes').value.trim(),
            source: E.source(),
            meta: E.metaIds()
        };
        const fail = (m, el) => { err.textContent = m; if (el) { el.focus(); el.setAttribute('aria-invalid', 'true'); } };
        $$('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
        if (c.name.length < 2) return fail('נא למלא שם מלא', $('#f-name'));
        if (!/^(0|972)\d{8,9}$/.test(c.phone.replace(/\D/g, ''))) return fail('נא למלא מספר טלפון תקין', $('#f-phone'));
        if (c.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) return fail('כתובת האימייל לא תקינה', $('#f-email'));
        if (!$('#receipt-consent').hidden && $('#f-receipt').checked && !c.email) return fail('כדי לקבל את הקבלה במייל צריך למלא כתובת אימייל', $('#f-email'));
        if (d === 'delivery' && c.city.length < 2) return fail('נא למלא עיר', $('#f-city'));
        if (d === 'delivery' && c.street.length < 2) return fail('נא למלא רחוב ומספר בית', $('#f-street'));
        if (!$('#f-terms').checked) return fail('יש לאשר את התקנון ומדיניות ההחזרות', $('#f-terms'));

        const btn = $('#submit'); btn.disabled = true; btn.textContent = 'שולח...';
        const { data, error } = await E.db.rpc('place_order', {
            p_items: E.cart.map(i => ({ variant_id: i.variant_id, qty: i.qty })),
            p_customer: c, p_coupon: coupon ? coupon.code : null
        });
        btn.disabled = false;
        if (error) {
            render();
            fail(error.message || 'משהו השתבש. נסו שוב או כתבו לנו בוואטסאפ.');
            if (/לא זמין|מלאי/.test(error.message || '')) { await E.loadProducts(); E.syncCart(); render(); }
            return;
        }
        E.trackCart('ordered');
        try {
            const lk = sessionStorage.getItem('ely_cart_link');
            if (lk) { await E.db.rpc('cart_link_order', { p_code: lk, p_order: data.order_number }); sessionStorage.removeItem('ely_cart_link'); }
        } catch (e) { /* not critical */ }
        if ($('#f-marketing') && $('#f-marketing').checked) {
            try { await E.db.rpc('marketing_optin', { p_order: data.order_number, p_phone: c.phone }); } catch (e) { /* not critical */ }
        }
        if ($('#f-receipt') && $('#f-receipt').checked && c.email) {
            try { await E.db.rpc('receipt_consent', { p_order: data.order_number, p_phone: c.phone }); } catch (e) { /* not critical */ }
        }
        E.track('purchase', { transaction_id: data.order_number, currency: 'ILS', value: Number(data.total), shipping: Number(data.shipping),
            coupon: data.coupon_code || undefined,
            items: data.items.map(i => ({ item_id: i.sku || i.variant_id, item_name: i.name, item_variant: i.option, price: Number(i.price), quantity: i.qty })) });

        let payError = '';
        if (payMethod() === 'card') {
            btn.disabled = true; btn.textContent = 'פותחים דף תשלום...';
            const r = await E.db.functions.invoke('pay', { body: { action: E.settings.cardPayments ? 'start' : 'link', order: data.order_number } });
            const url = r.data && r.data.url;
            if (url && /^https:\/\//.test(url)) { E.cart = []; E.saveCart(); location.href = url; return; }
            btn.disabled = false;
            payError = 'לא הצלחנו לפתוח את דף התשלום באשראי, אבל ההזמנה נשמרה. ניצור איתך קשר לתשלום.';
        }
        const waText = `היי, שלחתי הזמנה ${data.order_number} באתר (${money(data.total)}).`;
        const mailed = c.email && E.settings.customerEmails;
        E.cart = []; E.saveCart();
        $('#checkout-root').innerHTML = `
            <div class="card success">
                <div class="check"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg></div>
                <h1 style="font-size:30px" tabindex="-1" id="ok-title">תודה ${esc(c.name.split(' ')[0])}, ההזמנה התקבלה!</h1>
                <p style="font-size:19px">מספר הזמנה: <b>${esc(data.order_number)}</b> · סה"כ ${money(data.total)}</p>
                <div style="text-align:right;background:var(--bg);border-radius:14px;padding:16px 18px;margin:16px 0">
                    ${data.items.map(i => `<div style="display:flex;justify-content:space-between;gap:12px"><span>${esc(i.name)} · ${esc(i.option)} ×${i.qty}</span><b>${money(i.price * i.qty)}</b></div>`).join('')}
                    <div style="display:flex;justify-content:space-between;margin-top:8px;color:var(--muted)"><span>${d === 'pickup' ? 'איסוף עצמי' : 'משלוח'}</span><span>${Number(data.shipping) ? money(data.shipping) : 'חינם'}</span></div>
                </div>
                ${payError ? `<p class="msg-err">${esc(payError)}</p>` : ''}
                <p>ניצור איתך קשר בקרוב לתיאום התשלום בביט או בפייבוקס ${d === 'pickup' ? 'ומועד האיסוף' : 'והמשלוח'}.${mailed ? `<br>סיכום ההזמנה נשלח אל ${esc(c.email)}.` : ''}</p>
                <div class="actions" style="justify-content:center;margin-top:16px">
                    <a class="btn btn-primary" href="./">חזרה לחנות</a>
                    <a class="btn btn-ghost" href="track?o=${encodeURIComponent(data.order_number)}">מעקב אחרי ההזמנה</a>
                    <a class="btn btn-ghost" href="${esc(E.waLink(waText))}" target="_blank" rel="noopener">שאלה? כתבו לנו בוואטסאפ</a>
                </div>
            </div>`;
        $('#ok-title').focus();
        window.scrollTo(0, 0);
    }

    E.boot('checkout', async () => {
        const s = E.settings;
        document.title = `סל וקופה | ${s.storeName}`;
        if (!items().length) { renderEmpty(); return; }
        $('#delivery-note').textContent = s.deliveryTime && !/^\[/.test(s.deliveryTime) ? `${s.deliveryTime} ימי עסקים, בכפוף למלאי` : `חינם בהזמנה מעל ${money(s.freeShippingFrom)}`;
        if (s.cardPayments) { $('#pay-card-choice').hidden = false; $('input[name="pay"][value="card"]').checked = true; }
        else {
            // מנהל מחובר רואה את האשראי גם כשהוא כבוי ללקוחות, כדי לבדוק את התהליך
            try {
                const { data: ses } = await E.db.auth.getSession();
                if (ses && ses.session) {
                    const { data: adm } = await E.db.rpc('is_admin');
                    if (adm === true) {
                        $('#pay-card-choice').hidden = false;
                        $('#pay-card-choice small').textContent = 'מוצג רק לך כמנהל. לקוחות לא רואים את האפשרות הזו עד שתדליק אותה בהגדרות.';
                    }
                }
            } catch (_) { /* לא מנהל */ }
        }
        if (s.receiptEmail && window.ELYA_OWN_RECEIPTS && window.ELYA_OWN_RECEIPTS(s)) $('#receipt-consent').hidden = false;
        $$('input[name="pay"]').forEach(r => r.addEventListener('change', render));
        if (s.pickupEnabled) { $('#pickup-choice').hidden = false; $('#pickup-note').textContent = s.pickupAddress || ''; }
        $$('input[name="delivery"]').forEach(r => r.addEventListener('change', () => {
            $('#address-fields').hidden = delivery() === 'pickup'; render();
        }));
        $('#lines').addEventListener('click', ev => {
            const row = ev.target.closest('.line-item'); if (!row) return;
            const it = E.cart.find(i => i.variant_id === row.dataset.id); if (!it) return;
            const q = ev.target.closest('[data-q]');
            if (q) it.qty = Math.min(99, Math.max(1, it.qty + Number(q.dataset.q)));
            else if (ev.target.closest('[data-remove]')) {
                // אפשר להחזיר מוצר שהוסר בטעות, ל-5 שניות
                const at = E.cart.indexOf(it), was = { ...it };
                E.cart = E.cart.filter(i => i !== it);
                undo = () => { if (!E.cart.some(i => i.variant_id === was.variant_id)) { E.cart.splice(Math.min(at, E.cart.length), 0, was); E.saveCart(); render(); } };
                const name = (E.findVariant(was.variant_id) || {}).p?.name || 'המוצר';
                E.toast(`${esc(name)} הוסר מהסל <button type="button" class="toast-undo" data-undo>בטל</button>`, 5000);
            }
            else return;
            E.saveCart(); render();
        });
        let undo = null;
        document.addEventListener('click', ev => {
            if (!ev.target.closest('[data-undo]') || !undo) return;
            undo(); undo = null;
            const t = $('#toast'); if (t) t.classList.remove('show');
        });
        $('#apply-coupon').addEventListener('click', () => applyCoupon($('#f-coupon').value.trim()));
        $('#f-coupon').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); applyCoupon(ev.target.value.trim()); } });
        $('#order-form').addEventListener('submit', submit);
        render();
        // קופון שהגיע בקישור מהחנות: ממלאים ומפעילים לבד.
        let linkCoupon = '';
        try { linkCoupon = sessionStorage.getItem('ely_coupon') || ''; sessionStorage.removeItem('ely_coupon'); } catch (e) { /* ignore */ }
        if (linkCoupon && $('#f-coupon')) { $('#f-coupon').value = linkCoupon; applyCoupon(linkCoupon); }
        E.trackCart('checkout');
        const t = totals();
        E.track('begin_checkout', { currency: 'ILS', value: t.total,
            items: t.list.map(i => ({ item_id: i.v.sku || i.v.id, item_name: i.p.name, item_variant: i.v.option, price: i.v.price, quantity: i.qty })) });
    });
})();
