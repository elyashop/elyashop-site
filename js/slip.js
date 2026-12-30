/* תעודות משלוח להדפסה, עם QR לביקורת וקופון (רק למנהל) */
(function () {
    'use strict';
    const cfg = window.ELYA_CONFIG || {};
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
    const $ = s => document.querySelector(s);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = n => '₪' + (Math.round(Number(n) * 100) / 100).toLocaleString('he-IL');
    const msg = t => { $('#slips').innerHTML = `<div class="msg">${t}</div>`; $('.bar').style.display = 'none'; };

    function qrSvg(text) {
        const qr = qrcode(0, 'M');
        qr.addData(text);
        qr.make();
        return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    }

    function slip(o, s) {
        const site = String(s.siteUrl || 'https://www.elyashop.net').replace(/\/$/, '');
        const reviewUrl = `${site}/review?o=${encodeURIComponent(o.order_number)}&k=${encodeURIComponent(o.review_token || '')}`;
        const pct = s.reviewCouponPercent || 10;
        return `
        <section class="slip">
            <div class="head">
                <div class="brand"><img src="images/logo.jpg" alt=""><b>${esc(s.storeName || 'Elyashop')}</b></div>
                <div class="num">הזמנה<b>${esc(o.order_number)}</b>${esc(new Date(o.created_at).toLocaleDateString('he-IL'))}</div>
            </div>
            <div class="to">
                <div class="box">
                    <div class="big">${esc(o.customer_name)}</div>
                    <div>${esc(o.phone)}</div>
                    <div>${o.delivery === 'pickup' ? '<b>איסוף עצמי</b>' : esc(o.address)}</div>
                </div>
                <div>
                    ${o.notes ? `<div class="notes"><b>הערות הלקוח:</b> ${esc(o.notes)}</div>` : ''}
                    ${o.tracking_number ? `<div style="margin-top:3mm">מספר מעקב: <b dir="ltr">${esc(o.tracking_number)}</b></div>` : ''}
                </div>
            </div>
            <table>
                <thead><tr><th></th><th>מוצר</th><th>דגם</th><th>מק"ט</th><th>כמות</th></tr></thead>
                <tbody>${o.items.map(i => `<tr><td class="chk"><span></span></td><td>${esc(i.name)}</td><td>${esc(i.option)}</td><td dir="ltr" style="text-align:right">${esc(i.sku || '')}</td><td class="q">${i.qty}</td></tr>`).join('')}</tbody>
            </table>
            <div class="foot">
                <div class="thanks">
                    <b>תודה שקניתם אצלנו! 💚</b>
                    <p>סרקו את הקוד, ספרו לנו איך היה, וקבלו <b>${esc(pct)}% הנחה</b> להזמנה הבאה.</p>
                    <p>עזרה בהתקנה? וואטסאפ ${esc(s.whatsappDisplay || '')}</p>
                </div>
                <div class="qr">${o.review_token ? qrSvg(reviewUrl) : ''}סריקה לביקורת</div>
            </div>
        </section>`;
    }

    (async () => {
        const { data: { session } } = await db.auth.getSession();
        if (!session) return msg('צריך להתחבר לפאנל הניהול קודם. <a href="admin">לכניסה</a>');
        const ids = (new URLSearchParams(location.search).get('ids') || '').split(',').map(Number).filter(Boolean);
        if (!ids.length) return msg('לא נבחרו הזמנות');
        const [{ data: orders, error }, { data: cfgRows }] = await Promise.all([
            db.from('orders').select('*').in('id', ids),
            db.from('site_config').select('key,value').eq('key', 'settings')
        ]);
        if (error) return msg('לא הצלחנו לטעון את ההזמנות: ' + esc(error.message));
        const s = (cfgRows && cfgRows[0] && cfgRows[0].value) || {};
        const sorted = ids.map(id => orders.find(o => o.id === id)).filter(Boolean);
        $('#count').textContent = `${sorted.length} תעודות משלוח`;
        $('#slips').innerHTML = sorted.map(o => slip(o, s)).join('');
        // שם הקובץ בשמירה כ-PDF נלקח מכותרת הדף: מוסיפים את שם הלקוח
        const clean = t => String(t || '').replace(/[\\/:*?"<>|#&'·]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (sorted.length === 1) document.title = clean(`תעודת משלוח ${sorted[0].order_number} ${sorted[0].customer_name}`);
        else {
            const names = sorted.map(o => clean(o.customer_name)).filter(Boolean);
            document.title = clean(`תעודות משלוח ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` ועוד ${names.length - 3}` : ''}`);
        }
    })();
})();
