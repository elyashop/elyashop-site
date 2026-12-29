/* Elyashop — קוד משותף לכל עמודי החנות */
(function () {
    'use strict';
    const cfg = window.ELYA_CONFIG || {};
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);

    const CATEGORIES = [
        { id: 'lighting', name: 'מתגי תאורה', img: 'images/categories/lighting.jpg' },
        { id: 'shutters', name: 'תריסים', img: 'images/categories/shutters.jpg' },
        { id: 'boiler', name: 'דוד ושקעים', img: 'images/categories/boiler.jpg' },
        { id: 'shabbat', name: 'שבת וחיישנים', img: 'images/categories/shabbat.jpg' }
    ];
    const COLOR_HEX = { 'לבן': '#FFFFFF', 'שחור': '#1E1E1E' };
    const NO_IMG = 'images/placeholder.svg';
    const IMG_ERR = `onerror="this.onerror=null;this.src='${NO_IMG}'"`;

    // מונה כניסות לפי פרסום לדשבורד בניהול, בנפרד מ-Google Analytics. רענון או כניסה חוזרת בתוך חצי שעה לא נספרים שוב.
    // נשלחים רק שם הפרסום והאם זו פעם ראשונה. תקלה כאן לא משפיעה על האתר
    function countVisit(src, medium) {
        try {
            if (navigator.webdriver || /bot|crawl|spider|facebookexternalhit|preview|lighthouse/i.test(navigator.userAgent)) return;
            const KEY = 'elyashop_visits_v1', now = Date.now();
            const seen = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
            if (seen[src] && now - seen[src] < 18e5) return;
            const first = !seen[src];
            seen[src] = now;
            localStorage.setItem(KEY, JSON.stringify(seen));
            fetch(cfg.SUPABASE_URL + '/rest/v1/rpc/track_visit', { method: 'POST', keepalive: true,
                body: JSON.stringify({ p_source: src, p_medium: medium, p_first: first }),
                headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_KEY } }).catch(() => {});
        } catch (e) { /* ignore */ }
    }

    // מקור הגעה: לחיצה על מודעת Meta מוסיפה fbclid לקישור. נשמר 30 יום ומצורף להזמנה (לא מוצג ללקוח)
    const SRC_KEY = 'elyashop_src_v1', SRC_DAYS = 30;
    try {
        const q = new URLSearchParams(location.search);
        const u = (q.get('utm_source') || '').toLowerCase();
        let src = null;
        const camp = (q.get('utm_campaign') || '').toLowerCase();
        if (q.get('fbclid') || /^(meta|facebook|fb|instagram|ig)$/.test(u)) src = 'meta';
        // מודעה שנבנתה בניהול: הקישור שלה נושא את מזהה המודעה, כדי לדעת כמה הזמנות הביאה
        // מודעה שהופעלה ישר במנהל המודעות: בפרמטרים של הקישור utm_content={{ad.id}} נותן את מספר המודעה במטא
        const content = (q.get('utm_content') || '').trim();
        // מספר המודעה במטא קודם: גם מודעה שנוצרה מהניהול נושאת אותו, וכך הלשונית "המודעות שלך במטא" רואה את ההזמנה
        if (src === 'meta' && /^\d{6,25}$/.test(content)) src = 'meta.' + content;
        else if (src === 'meta' && /^ad_[a-z0-9]{4,16}$/.test(camp)) src = 'meta.' + camp;
        else if (u) src = u.replace(/[^a-z0-9_.-]/g, '').slice(0, 40) || null;
        if (src) localStorage.setItem(SRC_KEY, JSON.stringify({ src, at: Date.now() }));
        if (src) countVisit(src, q.get('utm_medium') || (src.startsWith('meta') ? 'paid' : ''));
        // גיבוי לעוגיית _fbc של הפיקסל: מזהה הלחיצה על המודעה, לשליחת הרכישה מהשרת
        const fbclid = q.get('fbclid');
        if (fbclid && /^[A-Za-z0-9_-]{1,500}$/.test(fbclid)) localStorage.setItem('elyashop_fbclid_v1', JSON.stringify({ id: fbclid, at: Date.now() }));
    } catch (e) { /* ignore */ }

    const E = {
        db, CATEGORIES, COLOR_HEX, NO_IMG, IMG_ERR,
        settings: { storeName: 'Elyashop', whatsapp: '972796948073', whatsappDisplay: '079-694-8073',
                    shippingCost: 35, freeShippingFrom: 250, currency: '₪', email: '', hours: '' },
        content: {}, faq: [], testimonials: [], policies: [],
        products: [],

        $: (s, r = document) => r.querySelector(s),
        $$: (s, r = document) => Array.from(r.querySelectorAll(s)),
        esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
        money(n) { return '₪' + (Math.round(Number(n) * 100) / 100).toLocaleString('he-IL'); },
        param: k => new URLSearchParams(location.search).get(k),
        source() {
            try {
                const o = JSON.parse(localStorage.getItem(SRC_KEY) || 'null');
                if (o && o.src && Date.now() - o.at < SRC_DAYS * 864e5) return o.src;
            } catch (e) { /* ignore */ }
            return null;
        },
        // כתובת יפה לכל מוצר: /products/<id>/
        productUrl: (id, v) => 'products/' + encodeURIComponent(id) + '/' + (v ? '?v=' + encodeURIComponent(v) : ''),
        fill(tpl) { return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => E.settings[k] ?? m); },
        waLink(text) {
            return 'https://wa.me/' + String(E.settings.whatsapp).replace(/\D/g, '') + (text ? '?text=' + encodeURIComponent(text) : '');
        },
        track(ev, p) {
            try { if (window.gtag) window.gtag('event', ev, p); } catch (e) { /* ignore */ }
            // Meta Pixel: אותם אירועים בשמות של Meta
            try {
                const fb = { view_item: 'ViewContent', add_to_cart: 'AddToCart', begin_checkout: 'InitiateCheckout', purchase: 'Purchase' }[ev];
                if (!fb || !window.fbq || !p) return;
                const items = p.items || [];
                const d = { currency: p.currency || 'ILS', value: Number(p.value) || 0, content_type: 'product' };
                if (items.length) {
                    d.content_ids = items.map(i => String(i.item_id));
                    d.contents = items.map(i => ({ id: String(i.item_id), quantity: i.quantity || 1, item_price: i.price }));
                    d.num_items = items.reduce((n, i) => n + (i.quantity || 1), 0);
                }
                if (ev === 'purchase' && p.transaction_id) window.fbq('track', fb, d, { eventID: String(p.transaction_id) });
                else window.fbq('track', fb, d);
            } catch (e) { /* ignore */ }
        },
        // מזהי הפיקסל של Meta מהדפדפן (עוגיות _fbp/_fbc), נשלחים עם ההזמנה כדי שהשליחה מהשרת תתאים לאותו לקוח
        metaIds() {
            const c = k => (document.cookie.match(new RegExp('(?:^|; )' + k + '=([^;]*)')) || [])[1] || '';
            let fbc = c('_fbc');
            if (!fbc) { try { const o = JSON.parse(localStorage.getItem('elyashop_fbclid_v1') || 'null'); if (o && o.id) fbc = 'fb.1.' + o.at + '.' + o.id; } catch (e) { /* ignore */ } }
            return { fbp: c('_fbp'), fbc, url: location.origin + location.pathname };
        },
        // כתיבת HTML רק אם הוא שונה ממה שכבר מוצג (הדפים מגיעים מוכנים מראש), כדי שהעמוד לא יהבהב
        keep(el) { if (el) el._src = el.innerHTML; },
        html(el, html) {
            const t = document.createElement('template');
            t.innerHTML = html;
            if (el._src === t.innerHTML) return false;
            el._src = t.innerHTML;
            el.innerHTML = html;
            return true;
        },
        toast(html, ms = 2600) {
            let t = E.$('#toast');
            if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
            t.innerHTML = html;
            t.classList.add('show');
            clearTimeout(E._tt);
            E._tt = setTimeout(() => t.classList.remove('show'), ms);
        },

        // ---------- נתונים ----------
        async loadConfig() {
            const { data, error } = await db.from('site_config').select('key,value');
            if (error) throw error;
            for (const r of data) {
                if (r.key === 'settings') Object.assign(E.settings, r.value);
                else E[r.key] = r.value;
            }
        },
        async loadProducts() {
            const { data, error } = await db.from('products')
                .select('id,name,description,color,image_url,images,video_url,sort_order,category,group_id,featured,badge,features,specs,product_variants(id,option,price,compare_at_price,sku,image_url,sort_order,active)')
                .eq('active', true).order('sort_order');
            if (error) throw error;
            E.products = data.map(p => ({
                ...p,
                variants: (p.product_variants || []).filter(v => v.active).sort((a, b) => a.sort_order - b.sort_order)
                    .map(v => ({ ...v, price: Number(v.price), compare: v.compare_at_price && Number(v.compare_at_price) > Number(v.price) ? Number(v.compare_at_price) : null }))
            })).filter(p => p.variants.length);
            return E.products;
        },
        // כל מוצר עומד בפני עצמו: לבן ושחור הם מוצרים נפרדים, בלי מעבר צבע ביניהם
        siblings(p) { return [p]; },
        groups(list = E.products) {
            return list.map(p => {
                const prices = p.variants.map(v => v.price);
                const min = Math.min(...prices), max = Math.max(...prices);
                const cheapest = p.variants.find(v => v.price === min);
                const onSale = p.variants.some(v => v.compare);
                const others = E.siblings(p).filter(x => x !== p && COLOR_HEX[x.color]);
                return {
                    id: p.id, members: [p], first: p, name: p.name,
                    category: p.category, featured: p.featured, badge: p.badge || (onSale ? 'מבצע' : ''),
                    img: p.image_url || p.variants[0].image_url || (Array.isArray(p.images) && p.images[0]) || NO_IMG,
                    compare: cheapest && cheapest.compare, onSale,
                    minPrice: min, hasRange: min !== max,
                    colors: others.length && COLOR_HEX[p.color] ? [p.color, ...others.map(x => x.color)] : [],
                    optionsNote: p.variants.length > 1 ? p.variants[0].option + ' עד ' + p.variants[p.variants.length - 1].option : ''
                };
            });
        },
        findVariant(id) {
            for (const p of E.products) for (const v of p.variants) if (v.id === id) return { p, v };
            return null;
        },

        // ---------- סל ----------
        cart: [],
        loadCart() { try { E.cart = JSON.parse(localStorage.getItem('elyashop_cart_v3') || '[]'); } catch (e) { E.cart = []; } },
        saveCart() {
            try { localStorage.setItem('elyashop_cart_v3', JSON.stringify(E.cart)); } catch (e) { /* ignore */ }
            E.updateCartBadge();
            document.dispatchEvent(new CustomEvent('cart:change'));
            E.trackCart('cart');
        },
        // סופר סלים לדשבורד בניהול: מזהה אקראי, מוצרים וכמויות בלבד. תקלה כאן לא משפיעה על הקנייה
        trackCart(stage) {
            try {
                const KEY = 'elyashop_cart_id_v1';
                let id = localStorage.getItem(KEY);
                if (!id) {
                    if (!E.cart.length || !crypto.randomUUID) return;
                    localStorage.setItem(KEY, id = crypto.randomUUID());
                }
                const body = JSON.stringify({ p_id: id, p_items: E.cart.slice(0, 40).map(i => ({ variant_id: i.variant_id, qty: i.qty })), p_stage: stage });
                const go = () => {
                    clearTimeout(E._ct); E._cartSend = null;
                    fetch(cfg.SUPABASE_URL + '/rest/v1/rpc/track_cart', { method: 'POST', keepalive: true, body,
                        headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_KEY } }).catch(() => {});
                };
                clearTimeout(E._ct);
                if (stage === 'ordered') { localStorage.removeItem(KEY); go(); return; }
                E._cartSend = go;
                E._ct = setTimeout(go, 800);
            } catch (e) { /* ignore */ }
        },
        cartCount() { return E.cart.reduce((s, i) => s + i.qty, 0); },
        updateCartBadge() {
            const n = E.cartCount();
            E.$$('.cart-badge').forEach(b => { b.textContent = n; b.dataset.count = n; });
            E.$$('.cart-link').forEach(a => a.setAttribute('aria-label', `סל קניות, ${n} פריטים`));
        },
        addToCart(p, v, qty = 1) {
            const it = E.cart.find(i => i.variant_id === v.id);
            if (it) it.qty = Math.min(99, it.qty + qty);
            else E.cart.push({ variant_id: v.id, qty: Math.min(99, qty) });
            E.saveCart();
            E.toast(`✓ ${E.esc(p.name)} (${E.esc(v.option)}) נוסף לסל <a href="checkout">לסל ולתשלום</a>`, 3500);
            E.track('add_to_cart', { currency: 'ILS', value: v.price * qty, items: [{ item_id: v.sku || v.id, item_name: p.name, item_variant: v.option, price: v.price, quantity: qty }] });
        },
        // קישור עם סל מוכן (למשל מהבוט בוואטסאפ): ?add=<variant>:<qty>,<variant>:<qty>
        // הכמויות בקישור קובעות את הכמות בסל, כך שפתיחה חוזרת של אותו קישור לא מכפילה. שאר הסל נשאר.
        cartFromLink() {
            // קופון בקישור (?coupon=CODE): נשמר לעמוד התשלום, שמפעיל אותו לבד.
            const cp = (E.param('coupon') || '').trim();
            if (cp) {
                try { sessionStorage.setItem('ely_coupon', cp.slice(0, 40)); } catch (e) { /* ignore */ }
                try { const u = new URL(location.href); u.searchParams.delete('coupon'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch (e) { /* ignore */ }
            }
            const raw = E.param('add');
            if (!raw) return;
            // קישור קצר מהחנות (only=1): הסל הוא בדיוק מה שבקישור, בלי מה שהיה קודם.
            const only = E.param('only') === '1';
            const lk = (E.param('lk') || '').trim();
            if (only) E.cart = [];
            try { if (lk) sessionStorage.setItem('ely_cart_link', lk.slice(0, 12)); else sessionStorage.removeItem('ely_cart_link'); } catch (e) { /* ignore */ }
            let n = 0;
            for (const part of raw.split(',').slice(0, 20)) {
                const [id, q] = part.split(':');
                const f = E.findVariant(id);
                if (!f) continue;
                const qty = Math.max(1, Math.min(99, parseInt(q, 10) || 1));
                const it = E.cart.find(i => i.variant_id === f.v.id);
                if (it) it.qty = qty; else E.cart.push({ variant_id: f.v.id, qty });
                n++;
            }
            try {
                const u = new URL(location.href);
                u.searchParams.delete('add'); u.searchParams.delete('only'); u.searchParams.delete('lk');
                history.replaceState(null, '', u.pathname + u.search + u.hash);
            } catch (e) { /* ignore */ }
            if (!n) { E.toast('חלק מהמוצרים בקישור כבר לא זמינים'); return; }
            E.saveCart();
            E.track('cart_from_link', { items: n });
        },
        // מנקה מהסל פריטים שירדו מהמכירה (אחרי loadProducts)
        syncCart() {
            const before = E.cart.length;
            E.cart = E.cart.filter(i => E.findVariant(i.variant_id));
            if (E.cart.length !== before) { E.saveCart(); E.toast('חלק מהפריטים בסל כבר לא זמינים והוסרו'); }
        },

        // פס מבצע בצבע אחר מתחת לפס ההודעה. נעלם לבד אחרי היום שבשדה promoUntil (שעון ישראל).
        promoOn(c) {
            const t = String(c.promo || '').trim();
            if (!t) return false;
            const until = String(c.promoUntil || '').trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) return true;
            try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()) <= until; } catch (e) { return true; }
        },
        // הקוד שבפס המבצע הוא כפתור: לחיצה מעתיקה אותו וגם שומרת אותו לקופה, שמפעילה אותו לבד.
        promoHtml(c) {
            const text = String(c.promo || ''), code = String(c.promoCode || '').trim();
            const i = code ? text.indexOf(code) : -1;
            if (i < 0) return E.esc(text);
            const btn = `<button type="button" class="promo-code" data-promo-copy="${E.esc(code)}" aria-label="העתקת הקוד ${E.esc(code)}"><span dir="ltr">${E.esc(code)}</span><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg></button>`;
            return E.esc(text.slice(0, i)) + btn + E.esc(text.slice(i + code.length));
        },
        promoBind() {
            if (E._promoBound) return;
            E._promoBound = true;
            document.addEventListener('click', async ev => {
                const b = ev.target.closest && ev.target.closest('[data-promo-copy]');
                if (!b) return;
                const code = b.dataset.promoCopy;
                let ok = false;
                try { await navigator.clipboard.writeText(code); ok = true; } catch (e) {
                    try { const t = document.createElement('textarea'); t.value = code; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); ok = document.execCommand('copy'); t.remove(); } catch (e2) { /* ignore */ }
                }
                try { sessionStorage.setItem('ely_coupon', code); } catch (e) { /* ignore */ }
                E.toast(ok ? `הקוד ${E.esc(code)} הועתק, והוא ייכנס לבד בקופה` : `הקוד ${E.esc(code)} ייכנס לבד בקופה`);
            });
        },
        // ---------- כותרת ותחתית ----------
        renderChrome(active) {
            const c = E.content, s = E.settings;
            const nav = E.CATEGORIES.map(cat =>
                `<a href="shop?cat=${cat.id}"${active === cat.id ? ' aria-current="page"' : ''}>${cat.name}</a>`).join('');
            E.html(E.$('#site-header'), `
                <a class="skip-link" href="#main">דילוג לתוכן</a>
                ${c.announcement ? `<div class="announce">${E.esc(c.announcement)}</div>` : ''}
                <header class="site-header">
                    <div class="header-row">
                        <button type="button" class="icon-btn menu-btn" aria-label="תפריט" aria-expanded="false" aria-controls="main-nav">
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
                        </button>
                        <a class="brand" href="./"><img src="images/logo.jpg" alt=""><span>${E.esc(s.storeName)}</span></a>
                        <nav class="main-nav" id="main-nav" aria-label="קטגוריות">
                            ${nav}
                            <a href="match"${active === 'match' ? ' aria-current="page"' : ''}>איזה מתג מתאים לי?</a>
                            <a href="./#install"${active === 'install' ? ' aria-current="page"' : ''}>איך מתקינים</a>
                        </nav>
                        <div class="header-actions">
                            <a class="icon-btn bot-btn" href="${E.esc(E.waLink('היי, יש לי שאלה'))}" target="_blank" rel="noopener" data-open-chat aria-label="הסוכן החכם" title="הסוכן החכם">
                                <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="4"/><path d="M12 8V4M9 14h.01M15 14h.01M2 13v3M22 13v3"/><circle cx="12" cy="3.5" r="1"/></svg>
                            </a>
                            <a class="icon-btn solid cart-link" href="checkout" aria-label="סל קניות, 0 פריטים">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.5 11h11L21 7H6.5"/><circle cx="9.5" cy="19.5" r="1.5"/><circle cx="17.5" cy="19.5" r="1.5"/></svg>
                                <span class="cart-badge" data-count="0">0</span>
                            </a>
                        </div>
                    </div>
                </header>
                ${E.promoOn(c) ? `<div class="announce-promo">${E.promoHtml(c)}</div>` : ''}`);
            E.promoBind();
            const pol = (E.policies || []).map(p => `<li><a href="page?p=${E.esc(p.slug)}">${E.esc(p.title)}</a></li>`).join('');
            E.html(E.$('#site-footer'), `
                <footer class="site-footer">
                    <div class="footer-grid">
                        <div><b class="display" style="font-size:22px">${E.esc(s.storeName)}</b><p>${E.esc(c.footerAbout || '')}</p></div>
                        <div><b>קטגוריות</b><ul>${E.CATEGORIES.map(cat => `<li><a href="shop?cat=${cat.id}">${cat.name}</a></li>`).join('')}</ul></div>
                        <div><b>מידע</b><ul><li><a href="page?p=about">אודות</a></li><li><a href="page?p=contact">צור קשר</a></li>${pol}</ul></div>
                        <div><b>צרו קשר</b><ul>
                            <li><a class="foot-wa" href="${E.esc(E.waLink('היי, יש לי שאלה'))}" target="_blank" rel="noopener"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-3.3-.8-2.8-1.1-4.5-3.9-4.7-4.1-.1-.2-1.1-1.5-1.1-2.9s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l1.9.9c.3.1.5.2.5.3.1.2.1.7-.1 1.2z"/></svg>וואטסאפ</a></li>
                            ${s.email ? `<li><a href="mailto:${E.esc(s.email)}">${E.esc(s.email)}</a></li>` : ''}
                            ${s.hours ? `<li>${E.esc(s.hours)}</li>` : ''}
                            <li><a href="track">מעקב הזמנה</a></li>
                        </ul></div>
                    </div>
                    <div class="footer-bottom">
                        <p class="credit-main">© ${new Date().getFullYear()} ${E.esc(s.storeName)} · כל הזכויות שמורות</p>
                        <p class="credit-legal">כל התכנים באתר, לרבות הטקסטים, התמונות, הסרטונים, הלוגו והעיצוב, מוגנים בזכויות יוצרים. אין להעתיק, לשכפל או להשתמש בהם ללא אישור מראש ובכתב.</p>
                        <p class="credit-links"><a href="page?p=terms">תקנון</a> · <a href="page?p=privacy">פרטיות</a> · <a href="page?p=accessibility">נגישות</a></p>
                    </div>
                </footer>`);
            E.updateCartBadge();
        },

        productCard(g) {
            const swatches = g.colors.length > 1
                ? `<div class="swatches" aria-label="זמין בצבעים: ${E.esc(g.colors.join(', '))}">${g.colors.map(c => `<span class="swatch-dot" style="background:${COLOR_HEX[c]}"></span>`).join('')}</div>` : '';
            const single = g.members.length === 1 && g.first.variants.length === 1;
            return `
            <article class="card product-card" data-cat="${E.esc(g.category)}">
                <a class="img-link" href="${E.productUrl(g.id)}" tabindex="-1" aria-hidden="true">
                    <img src="${E.esc(g.img)}" alt="" loading="lazy" width="400" height="400" ${IMG_ERR}>
                    ${g.badge ? `<span class="badge${/מבצע/.test(g.badge) ? ' sale' : ''}">${E.esc(g.badge)}</span>` : ''}
                </a>
                <div class="body">
                    <a class="name" href="${E.productUrl(g.id)}">${E.esc(g.name)}</a>
                    ${g.optionsNote ? `<div class="note">${E.esc(g.optionsNote)}</div>` : ''}
                    ${swatches}
                    <div class="foot">
                        <div class="price">${g.hasRange ? '<small>החל מ-</small>' : ''}${E.money(g.minPrice)}${g.compare ? ` <s class="was">${E.money(g.compare)}</s>` : ''}</div>
                        ${single
                            ? `<button type="button" class="btn btn-primary" data-quick-add="${E.esc(g.first.variants[0].id)}">הוספה לסל</button>`
                            : `<a class="btn btn-primary" href="${E.productUrl(g.id)}">לבחירה</a>`}
                    </div>
                </div>
            </article>`;
        },

        async boot(active, pageInit) {
            E.loadCart();
            // מה שכבר מוכן בדף: זוכרים אותו, ומפעילים מיד את הסל והתפריט
            ['#site-header', '#site-footer', '#trust', '#cats', '#featured', '#faq', '#filters', '#list', '#pdp'].forEach(s => E.keep(E.$(s)));
            E.updateCartBadge();
            document.addEventListener('click', ev => {
                const btn = ev.target.closest('.menu-btn');
                if (btn) btn.setAttribute('aria-expanded', E.$('#main-nav').classList.toggle('open'));
            });
            // ההגדרות והמוצרים נטענים במקביל, לא אחד אחרי השני
            E.ready = E.loadProducts();
            E.ready.catch(() => {});
            document.addEventListener('click', ev => {
                const b = ev.target.closest('[data-quick-add]');
                if (!b) return;
                E.ready.then(() => {
                    const f = E.findVariant(b.dataset.quickAdd);
                    if (f) E.addToCart(f.p, f.v, 1);
                    else E.toast('המוצר הזה כבר לא זמין');
                }, () => E.toast('לא הצלחנו להוסיף לסל. נסו לרענן את הדף'));
            });
            try {
                await E.loadConfig();
            } catch (e) { console.error(e); }
            E.renderChrome(active);
            // צ'אט באתר (לא בעמודי תשלום/מעקב, כדי לא להפריע)
            if (!/checkout|paid|slip|track|review|\/u(\.html)?$/.test(location.pathname)) {
                const sc = document.createElement('script');
                sc.src = '/js/chat.js?v=202612291030'; sc.defer = true;
                document.body.appendChild(sc);
            }
            try {
                await E.ready;
                E.syncCart();
                E.cartFromLink();
                await pageInit();
            } catch (e) {
                console.error(e);
                const m = E.$('#main');
                if (m) m.insertAdjacentHTML('afterbegin', '<div class="wrap"><p class="card" style="padding:20px;margin-top:24px">לא הצלחנו לטעון את החנות. נסו לרענן את הדף, או כתבו לנו בוואטסאפ.</p></div>');
            }
        }
    };
    window.addEventListener('pagehide', () => { if (E._cartSend) E._cartSend(); });
    window.E = E;
})();
