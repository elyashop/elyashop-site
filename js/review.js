/* ביקורת מה-QR שבחבילה: דירוג, מילים, וקופון להזמנה הבאה */
(function () {
    const { $, $$, esc } = E;
    const order = E.param('o') || '', token = E.param('k') || '';
    let rating = 0;

    function couponBox(code, percent, days) {
        return `
            <div class="card success" style="margin:0">
                <div class="check"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg></div>
                <h1 style="font-size:28px" tabindex="-1" id="rv-title">תודה רבה! 🙏</h1>
                <p>הקופון שלך להזמנה הבאה${percent ? ` · ${esc(percent)}% הנחה` : ''}:</p>
                <div class="coupon-code" dir="ltr">${esc(code)}</div>
                <button type="button" class="btn btn-ghost" id="copy-code">העתקת הקוד</button>
                <p class="muted" style="margin-top:12px">${days ? `בתוקף ל-${esc(days)} ימים, ` : ''}לשימוש אחד. מזינים אותו בקופה.</p>
                <a class="btn btn-primary" href="shop" style="margin-top:8px">לחנות</a>
            </div>`;
    }
    function bindCopy(code) {
        const b = $('#copy-code');
        if (b) b.addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(code); b.textContent = '✓ הועתק'; } catch (e) { b.textContent = code; }
        });
        const t = $('#rv-title'); if (t) t.focus();
    }

    function renderForm(info) {
        $('#rv').innerHTML = `
            <div class="card" style="padding:24px">
                <h1 style="font-size:clamp(26px,4vw,32px)">היי${info.first_name ? ' ' + esc(info.first_name) : ''}, ${info.editing ? 'תודה שחזרת!' : 'איך היה?'}</h1>
                ${info.editing
                    ? `<p style="font-size:18px">נשמח לעוד משפט או שניים על ${esc((info.items || []).join(', ') || 'המוצרים')}: איך המוצר עובד, מה אהבת. הקופון שכבר קיבלת נשאר בתוקף.</p>`
                    : `<p style="font-size:18px">כתבו לנו כמה מילים על ${esc((info.items || []).join(', ') || 'המוצרים')}, וקבלו <b>${esc(info.percent)}% הנחה</b> להזמנה הבאה.</p>`}
                <form id="rv-form" novalidate>
                    <fieldset style="border:0;padding:0;margin:16px 0">
                        <legend style="font-weight:700;margin-bottom:6px">דירוג</legend>
                        <div class="star-pick" role="radiogroup" aria-label="דירוג מ-1 עד 5">
                            ${[1, 2, 3, 4, 5].map(n => `<button type="button" role="radio" aria-checked="false" aria-label="${n} כוכבים" data-star="${n}">★</button>`).join('')}
                        </div>
                    </fieldset>
                    <label class="field">מה דעתכם?<textarea id="rv-text" rows="4" maxlength="1500" placeholder="איך הייתה ההתקנה? איך המוצר עובד?">${esc(info.prev_text || '')}</textarea></label>
                    <label class="field" style="margin-top:12px">השם שיופיע באתר<input id="rv-name" maxlength="60" value="${esc(info.prev_name || info.first_name)}"></label>
                    <p class="muted" style="font-size:15px;margin-top:8px">הביקורת עשויה להופיע באתר עם השם והעיר, אחרי אישור.</p>
                    <div class="form-error" id="rv-error" role="alert"></div>
                    <button class="btn btn-primary btn-block" type="submit" id="rv-submit">${info.editing ? 'עדכון הביקורת' : 'שליחה וקבלת הקופון'}</button>
                </form>
            </div>`;
        const paint = () => $$('[data-star]').forEach(x => {
            const on = Number(x.dataset.star) <= rating;
            x.classList.toggle('on', on);
            x.setAttribute('aria-checked', String(Number(x.dataset.star) === rating));
        });
        $$('[data-star]').forEach(b => b.addEventListener('click', () => { rating = Number(b.dataset.star); paint(); }));
        if (info.prev_rating) { rating = Number(info.prev_rating); paint(); }
        $('#rv-form').addEventListener('submit', async e => {
            e.preventDefault();
            const err = $('#rv-error'); err.textContent = '';
            const text = $('#rv-text').value.trim();
            if (!rating) { err.textContent = 'נא לבחור דירוג'; return; }
            if (text.length < 2) { err.textContent = 'נא לכתוב כמה מילים'; $('#rv-text').focus(); return; }
            const btn = $('#rv-submit'); btn.disabled = true;
            const { data, error } = await E.db.rpc('submit_review', { p_order_number: order, p_token: token, p_rating: rating, p_text: text, p_name: $('#rv-name').value.trim() });
            btn.disabled = false;
            if (error) { err.textContent = error.message || 'משהו השתבש, נסו שוב'; return; }
            E.track('review_submitted', { rating, updated: !!data.updated });
            if (data.updated) {
                $('#rv').innerHTML = `
                    <div class="card success" style="margin:0">
                        <h1 style="font-size:28px" tabindex="-1" id="rv-title">הביקורת עודכנה, תודה רבה! 🙏</h1>
                        ${data.coupon_code ? `<p>הקופון שקיבלת נשאר בתוקף:</p><div class="coupon-code" dir="ltr">${esc(data.coupon_code)}</div>` : ''}
                        <a class="btn btn-primary" href="shop" style="margin-top:8px">לחנות</a>
                    </div>`;
                const t = $('#rv-title'); if (t) t.focus();
                return;
            }
            $('#rv').innerHTML = couponBox(data.coupon_code, data.percent || info.percent, data.days || info.days);
            bindCopy(data.coupon_code);
        });
    }

    // ביקורת מהכרטיס שבחבילה: מזהים את הלקוח לפי הטלפון שאיתו הזמין, ונותנים קופון כמו בביקורת מתעודת המשלוח
    function renderCard() {
        const pct = Number(E.settings.reviewCouponPercent) || 10;
        $('#rv').innerHTML = `
            <div class="card" style="padding:24px">
                <h1 style="font-size:clamp(26px,4vw,32px)">תודה שקניתם ב-${esc(E.settings.storeName)}! איך היה?</h1>
                <p style="font-size:18px">כתבו לנו כמה מילים על המוצר, ההתקנה והשירות, וקבלו <b>${esc(pct)}% הנחה</b> להזמנה הבאה.</p>
                <form id="rv-form" novalidate>
                    <fieldset style="border:0;padding:0;margin:16px 0">
                        <legend style="font-weight:700;margin-bottom:6px">דירוג</legend>
                        <div class="star-pick" role="radiogroup" aria-label="דירוג מ-1 עד 5">
                            ${[1, 2, 3, 4, 5].map(n => `<button type="button" role="radio" aria-checked="false" aria-label="${n} כוכבים" data-star="${n}">★</button>`).join('')}
                        </div>
                    </fieldset>
                    <label class="field">מה דעתכם?<textarea id="rv-text" rows="4" maxlength="1500" placeholder="איך הייתה ההתקנה? איך המוצר עובד?">${esc(info.prev_text || '')}</textarea></label>
                    <label class="field" style="margin-top:12px">השם שיופיע באתר<input id="rv-name" maxlength="60" autocomplete="given-name"></label>
                    <label class="field" style="margin-top:12px">עיר (לא חובה)<input id="rv-city" maxlength="40" autocomplete="address-level2"></label>
                    <label class="field" style="margin-top:12px">הטלפון שאיתו הזמנתם<input id="rv-phone" type="tel" inputmode="tel" autocomplete="tel" dir="ltr" placeholder="050-0000000"></label>
                    <p class="muted" style="font-size:15px;margin-top:8px">הטלפון משמש רק כדי למצוא את ההזמנה ולא יופיע באתר. הביקורת עשויה להופיע באתר עם השם והעיר, אחרי אישור.</p>
                    <div class="form-error" id="rv-error" role="alert"></div>
                    <button class="btn btn-primary btn-block" type="submit" id="rv-submit">שליחה וקבלת הקופון</button>
                </form>
            </div>`;
        $$('[data-star]').forEach(b => b.addEventListener('click', () => {
            rating = Number(b.dataset.star);
            $$('[data-star]').forEach(x => {
                x.classList.toggle('on', Number(x.dataset.star) <= rating);
                x.setAttribute('aria-checked', String(Number(x.dataset.star) === rating));
            });
        }));
        $('#rv-form').addEventListener('submit', async e => {
            e.preventDefault();
            const err = $('#rv-error'); err.textContent = '';
            const text = $('#rv-text').value.trim(), name = $('#rv-name').value.trim(), phone = $('#rv-phone').value.trim();
            if (!rating) { err.textContent = 'נא לבחור דירוג'; return; }
            if (text.length < 2) { err.textContent = 'נא לכתוב כמה מילים'; $('#rv-text').focus(); return; }
            if (!name) { err.textContent = 'נא לכתוב שם'; $('#rv-name').focus(); return; }
            if (phone.replace(/\D/g, '').length < 9) { err.textContent = 'נא להזין את הטלפון שאיתו הזמנתם'; $('#rv-phone').focus(); return; }
            const btn = $('#rv-submit'); btn.disabled = true;
            const { data, error } = await E.db.rpc('submit_card_review', { p_phone: phone, p_rating: rating, p_text: text, p_name: name, p_city: $('#rv-city').value.trim() });
            btn.disabled = false;
            if (error) { err.textContent = error.message || 'משהו השתבש, נסו שוב'; return; }
            E.track('review_submitted', { rating, source: 'card' });
            $('#rv').innerHTML = couponBox(data.coupon_code, data.percent || pct, data.days || E.settings.reviewCouponDays);
            bindCopy(data.coupon_code);
        });
    }

    E.boot('review', async () => {
        document.title = `ביקורת | ${E.settings.storeName}`;
        const bad = '<div class="card empty"><h1 style="font-size:26px">הקישור לא תקין</h1><p>נסו לסרוק שוב את הקוד מהחבילה, או כתבו לנו בוואטסאפ.</p></div>';
        if (!order && !token) { renderCard(); return; }
        if (!order || !token) { $('#rv').innerHTML = bad; return; }
        const { data, error } = await E.db.rpc('review_info', { p_order_number: order, p_token: token });
        if (error || !data) { $('#rv').innerHTML = bad; return; }
        if (data.reviewed) { $('#rv').innerHTML = couponBox(data.coupon_code, data.percent, data.days); bindCopy(data.coupon_code); return; }
        renderForm(data);
    });
})();
