/* Elyashop — חנות (צד לקוח). כל הנתונים מגיעים מ-Supabase. */
(function () {
    'use strict';

    const cfg = window.ELYA_CONFIG || {};
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);

    const state = {
        products: [],
        settings: { storeName: 'Elyashop', whatsapp: '972796948073', whatsappDisplay: '079-694-8073',
                    shippingCost: 35, freeShippingFrom: 250, currency: '₪' },
        content: {},
        cart: loadCart(),
        coupon: null          // { code, discount }
    };

    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = n => state.settings.currency + (Math.round(Number(n) * 100) / 100).toLocaleString('he-IL');
    const NO_IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#f7fafc"/><text x="150" y="105" font-size="14" fill="#718096" text-anchor="middle" font-family="sans-serif">תמונה לא זמינה</text></svg>');

    function loadCart() {
        try { return JSON.parse(localStorage.getItem('elyashop_cart_v2') || '[]'); } catch (e) { return []; }
    }
    function saveCart() {
        try { localStorage.setItem('elyashop_cart_v2', JSON.stringify(state.cart)); } catch (e) { /* ignore */ }
    }
    function toast(msg) {
        const t = $('#toast');
        t.textContent = msg;
        t.classList.add('show');
        clearTimeout(toast._t);
        toast._t = setTimeout(() => t.classList.remove('show'), 2200);
    }
    function track(event, params) {
        try { if (window.gtag) window.gtag('event', event, params); } catch (e) { /* ignore */ }
    }

    // ---------- טעינת נתונים ----------
    async function loadAll() {
        const [prodRes, cfgRes] = await Promise.all([
            db.from('products')
              .select('id,name,description,image_url,sort_order,product_variants(id,option,price,sku,image_url,stock,sort_order,active)')
              .eq('active', true).order('sort_order'),
            db.from('site_config').select('key,value')
        ]);
        if (cfgRes.data) {
            for (const row of cfgRes.data) {
                if (row.key === 'settings') Object.assign(state.settings, row.value);
                else state[row.key] = row.value;
            }
        }
        applyContent();
        if (prodRes.error) {
            $('#products-grid').innerHTML = '<p class="loading-products">לא הצלחנו לטעון את המוצרים. נסו לרענן את הדף.</p>';
            console.error(prodRes.error);
            return;
        }
        state.products = (prodRes.data || []).map(p => ({
            ...p,
            variants: (p.product_variants || []).filter(v => v.active).sort((a, b) => a.sort_order - b.sort_order)
        })).filter(p => p.variants.length);
        renderProducts();
        syncCartWithProducts();
        renderCart();
    }

    // ---------- תוכן ----------
    function applyContent() {
        const c = state.content || {}, s = state.settings;
        $$('[data-content]').forEach(el => { const v = c[el.dataset.content]; if (v) el.textContent = v; });
        $$('[data-setting]').forEach(el => { const v = s[el.dataset.setting]; if (v) el.textContent = v; });
        const wa = 'https://wa.me/' + String(s.whatsapp).replace(/\D/g, '') + '?text=' + encodeURIComponent('היי, יש לי שאלה');
        $$('[data-wa-link]').forEach(a => a.href = wa);
        $('#shipping-note').textContent = `💡 משלוח חינם בהזמנות מעל ${money(s.freeShippingFrom)}`;
        $('#footer-shipping').innerHTML = `משלוח חינם מעל ${esc(money(s.freeShippingFrom))}<br>משלוח רגיל: ${esc(money(s.shippingCost))}`;

        const t = Array.isArray(state.testimonials) ? state.testimonials : [];
        $('#testimonials-grid').innerHTML = t.map(x => `
            <div class="testimonial-card">
                <div class="stars">${'<span class="star">⭐</span>'.repeat(5)}</div>
                <p class="testimonial-text">"${esc(x.text)}"</p>
                <div class="testimonial-author"><strong>${esc(x.author)}</strong> <span class="author-location">${esc(x.location)}</span></div>
            </div>`).join('');
        $('.testimonials-section').style.display = t.length ? '' : 'none';

        const f = Array.isArray(state.faq) ? state.faq : [];
        $('#faq-grid').innerHTML = f.map(x => `
            <div class="faq-item">
                <div class="faq-question"><span class="faq-icon">❓</span><h3>${esc(x.q)}</h3></div>
                <div class="faq-answer"><span class="answer-icon">✅</span><p>${esc(x.a)}</p></div>
            </div>`).join('');
        $('.faq-section').style.display = f.length ? '' : 'none';
    }

    // ---------- מוצרים ----------
    function renderProducts() {
        const grid = $('#products-grid');
        if (!state.products.length) {
            grid.innerHTML = '<p class="loading-products">אין מוצרים להצגה כרגע</p>';
            return;
        }
        const addText = esc(state.content.addToCartText || 'הוסף לסל');
        grid.innerHTML = state.products.map(p => {
            const v0 = p.variants[0];
            const multi = p.variants.length > 1;
            return `
            <div class="product-card" data-product-id="${esc(p.id)}">
                <div class="product-image-container">
                    <img src="${esc(v0.image_url || p.image_url || NO_IMG)}" alt="${esc(p.name)}" class="product-image" loading="lazy">
                </div>
                <div class="product-content">
                    <h3 class="product-name">${esc(p.name)}</h3>
                    <p class="product-desc">${esc(p.description)}</p>
                    ${multi ? `
                    <div class="product-options">
                        <label class="options-label" for="variant-${esc(p.id)}">בחר אפשרות:</label>
                        <select class="variant-select" id="variant-${esc(p.id)}">
                            ${p.variants.map(v => `<option value="${esc(v.id)}">${esc(v.option)} - ${esc(money(v.price))}</option>`).join('')}
                        </select>
                    </div>` : ''}
                    <div class="quantity-section">
                        <label class="options-label">כמות:</label>
                        <div class="quantity-selector">
                            <button type="button" class="qty-btn" data-qty="-1" aria-label="הפחת">−</button>
                            <input type="number" class="quantity-input" value="1" min="1" max="99" readonly aria-label="כמות">
                            <button type="button" class="qty-btn" data-qty="1" aria-label="הוסף">+</button>
                        </div>
                    </div>
                    <div class="product-footer">
                        <div class="price-display">${esc(money(v0.price))}</div>
                        <button type="button" class="add-to-cart">${addText}</button>
                    </div>
                    <div class="stock-note"></div>
                </div>
            </div>`;
        }).join('');

        $$('.product-card', grid).forEach(card => {
            const img = $('.product-image', card);
            img.addEventListener('error', () => { img.src = NO_IMG; }, { once: true });
            updateCard(card);
        });
    }

    function cardVariant(card) {
        const p = state.products.find(x => x.id === card.dataset.productId);
        const sel = $('.variant-select', card);
        const v = sel ? p.variants.find(x => x.id === sel.value) : p.variants[0];
        return { p, v };
    }

    function updateCard(card) {
        const { p, v } = cardVariant(card);
        $('.price-display', card).textContent = money(v.price);
        const img = $('.product-image', card);
        const src = v.image_url || p.image_url;
        if (src && img.getAttribute('src') !== src) img.src = src;
        const soldOut = v.stock !== null && v.stock <= 0;
        $('.add-to-cart', card).disabled = soldOut;
        $('.stock-note', card).innerHTML = soldOut ? '<span class="out-of-stock">אזל מהמלאי</span>' : '';
    }

    document.addEventListener('change', e => {
        if (e.target.matches('.variant-select')) updateCard(e.target.closest('.product-card'));
    });

    document.addEventListener('click', e => {
        const qtyBtn = e.target.closest('.qty-btn');
        if (qtyBtn) {
            const input = $('.quantity-input', qtyBtn.closest('.quantity-selector'));
            input.value = Math.min(99, Math.max(1, (parseInt(input.value, 10) || 1) + Number(qtyBtn.dataset.qty)));
            return;
        }
        const addBtn = e.target.closest('.add-to-cart');
        if (addBtn) {
            const card = addBtn.closest('.product-card');
            const { p, v } = cardVariant(card);
            const qtyInput = $('.quantity-input', card);
            addToCart(p, v, parseInt(qtyInput.value, 10) || 1);
            qtyInput.value = 1;
            return;
        }
        if (e.target.closest('[data-action="view-cart"]')) {
            $('#summary').scrollIntoView({ behavior: 'smooth' });
            return;
        }
        const cartBtn = e.target.closest('[data-cart]');
        if (cartBtn) {
            const id = cartBtn.closest('.cart-item').dataset.variantId;
            const item = state.cart.find(i => i.variant_id === id);
            if (!item) return;
            const act = cartBtn.dataset.cart;
            if (act === 'remove') state.cart = state.cart.filter(i => i !== item);
            else item.qty = Math.min(99, Math.max(1, item.qty + (act === 'plus' ? 1 : -1)));
            saveCart();
            renderCart();
        }
    });

    // ---------- סל ----------
    function addToCart(p, v, qty) {
        const existing = state.cart.find(i => i.variant_id === v.id);
        if (existing) existing.qty = Math.min(99, existing.qty + qty);
        else state.cart.push({ variant_id: v.id, name: p.name, option: v.option, price: Number(v.price), qty });
        saveCart();
        renderCart();
        toast(`✓ ${p.name} נוסף לסל`);
        track('add_to_cart', { currency: 'ILS', value: v.price * qty, items: [{ item_id: v.sku || v.id, item_name: p.name, item_variant: v.option, price: Number(v.price), quantity: qty }] });
    }

    // מחירים ושמות בסל תמיד לפי המחיר העדכני; פריט שירד מהמכירה יוסר
    function syncCartWithProducts() {
        const all = new Map();
        state.products.forEach(p => p.variants.forEach(v => all.set(v.id, { p, v })));
        const before = state.cart.length;
        state.cart = state.cart.filter(i => all.has(i.variant_id)).map(i => {
            const { p, v } = all.get(i.variant_id);
            return { ...i, name: p.name, option: v.option, price: Number(v.price) };
        });
        if (state.cart.length !== before) toast('חלק מהפריטים בסל כבר לא זמינים והוסרו');
        saveCart();
    }

    function totals() {
        const s = state.settings;
        const items = state.cart.reduce((sum, i) => sum + i.price * i.qty, 0);
        const discount = state.coupon ? Math.min(items, state.coupon.discount) : 0;
        const shipping = state.cart.length === 0 ? 0 : (items - discount >= Number(s.freeShippingFrom) ? 0 : Number(s.shippingCost));
        const qty = state.cart.reduce((sum, i) => sum + i.qty, 0);
        return { items, discount, shipping, total: items - discount + shipping, qty };
    }

    function renderCart() {
        // קופון חושב לפי סכום קודם: אם הסכום השתנה, בודקים מחדש
        if (state.coupon && state.coupon.subtotal !== totals().items) revalidateCoupon();
        const t = totals();
        $('#cart-count').textContent = t.qty;
        $('#items-total').textContent = money(t.items);
        $('#shipping-cost').textContent = t.shipping === 0 && t.items > 0 ? 'חינם' : money(t.shipping);
        $('#grand-total').textContent = money(t.total);
        $('#discount-row').style.display = t.discount > 0 ? 'flex' : 'none';
        $('#discount-amount').textContent = '-' + money(t.discount);
        $('#cart-items').innerHTML = state.cart.length === 0
            ? '<p class="empty-cart">הסל ריק כרגע</p>'
            : state.cart.map(i => `
                <div class="cart-item" data-variant-id="${esc(i.variant_id)}">
                    <div class="item-details">
                        <div class="item-name">${esc(i.name)}</div>
                        <div class="item-variant">${esc(i.option)}</div>
                    </div>
                    <div class="item-qty-ctrl">
                        <button type="button" data-cart="minus" aria-label="הפחת">−</button>
                        <span>${i.qty}</span>
                        <button type="button" data-cart="plus" aria-label="הוסף">+</button>
                    </div>
                    <div class="item-price">${esc(money(i.price * i.qty))}</div>
                    <button type="button" class="item-remove" data-cart="remove" aria-label="הסר מהסל">✕</button>
                </div>`).join('');
    }

    // ---------- קופון ----------
    async function applyCoupon(code, quiet) {
        const msg = $('#coupon-message');
        if (!code) { state.coupon = null; msg.textContent = ''; renderCart(); return; }
        const subtotal = totals().items;
        const { data, error } = await db.rpc('check_coupon', { p_code: code, p_subtotal: subtotal });
        if (error) { msg.textContent = 'שגיאה בבדיקת הקופון'; return; }
        if (data.valid) {
            state.coupon = { code: data.code, discount: Number(data.discount), subtotal };
            msg.textContent = `✓ ${data.message}: הנחה של ${money(data.discount)}`;
            msg.style.color = '#2f855a';
        } else {
            state.coupon = null;
            if (!quiet || code) { msg.textContent = data.message; msg.style.color = '#e53e3e'; }
        }
        renderCart();
    }
    function revalidateCoupon() {
        const code = state.coupon.code;
        state.coupon.subtotal = totals().items;   // מונע לולאה
        applyCoupon(code, true);
    }
    $('#apply-coupon').addEventListener('click', () => applyCoupon($('#coupon-code').value.trim()));
    $('#coupon-code').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyCoupon(e.target.value.trim()); } });

    // ---------- שליחת הזמנה ----------
    $('#order-form').addEventListener('submit', async e => {
        e.preventDefault();
        const err = $('#form-error');
        err.textContent = '';
        if (!state.cart.length) { err.textContent = 'הסל ריק. הוסיפו מוצרים לפני ההזמנה.'; return; }
        const customer = {
            name: $('#customer-name').value.trim(),
            phone: $('#customer-phone').value.trim(),
            address: $('#customer-address').value.trim(),
            notes: $('#customer-notes').value.trim()
        };
        if (customer.name.length < 2) { err.textContent = 'נא למלא שם מלא'; $('#customer-name').focus(); return; }
        if (!/^(0|972)\d{8,9}$/.test(customer.phone.replace(/\D/g, ''))) { err.textContent = 'נא למלא מספר טלפון תקין'; $('#customer-phone').focus(); return; }
        if (customer.address.length < 3) { err.textContent = 'נא למלא כתובת למשלוח'; $('#customer-address').focus(); return; }

        const btn = $('#submit-order');
        btn.disabled = true;
        const oldText = btn.textContent;
        btn.textContent = 'שולח הזמנה...';
        const { data, error } = await db.rpc('place_order', {
            p_items: state.cart.map(i => ({ variant_id: i.variant_id, qty: i.qty })),
            p_customer: customer,
            p_coupon: state.coupon ? state.coupon.code : null
        });
        btn.disabled = false;
        btn.textContent = oldText;
        if (error) {
            err.textContent = error.message || 'משהו השתבש. נסו שוב או פנו אלינו בוואטסאפ.';
            if (/לא זמין|מלאי/.test(error.message || '')) loadAll();
            return;
        }

        track('purchase', { transaction_id: data.order_number, currency: 'ILS', value: Number(data.total),
            shipping: Number(data.shipping), coupon: data.coupon_code || undefined,
            items: data.items.map(i => ({ item_id: i.sku || i.variant_id, item_name: i.name, item_variant: i.option, price: Number(i.price), quantity: i.qty })) });

        const lines = [
            `🛒 הזמנה חדשה ${data.order_number}`,
            '',
            ...data.items.map(i => `• ${i.name} (${i.option}) ×${i.qty} = ${money(i.price * i.qty)}`),
            '',
            `סכום פריטים: ${money(data.items_total)}`,
            ...(Number(data.discount) > 0 ? [`הנחה (${data.coupon_code}): -${money(data.discount)}`] : []),
            `משלוח: ${Number(data.shipping) === 0 ? 'חינם' : money(data.shipping)}`,
            `סה"כ לתשלום: ${money(data.total)}`,
            '',
            `שם: ${customer.name}`,
            `טלפון: ${customer.phone}`,
            `כתובת: ${customer.address}`,
            ...(customer.notes ? [`הערות: ${customer.notes}`] : [])
        ];
        const waUrl = 'https://wa.me/' + String(state.settings.whatsapp).replace(/\D/g, '') + '?text=' + encodeURIComponent(lines.join('\n'));

        state.cart = [];
        state.coupon = null;
        saveCart();
        renderCart();
        $('#coupon-code').value = '';
        $('#coupon-message').textContent = '';
        e.target.reset();
        $('#order-success').innerHTML = `
            <div class="order-success">
                <h3>✓ ההזמנה התקבלה!</h3>
                <p>מספר הזמנה: <strong>${esc(data.order_number)}</strong><br>סה"כ: ${esc(money(data.total))}</p>
                <p>שלחו לנו את פרטי ההזמנה בוואטסאפ ונחזור אליכם לתיאום תשלום ומשלוח.</p>
                <a class="btn-primary" href="${esc(waUrl)}" target="_blank" rel="noopener">📱 שליחת ההזמנה בוואטסאפ</a>
            </div>`;
        $('#order-success').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    // ---------- כניסה לניהול: 7 לחיצות על זכויות היוצרים ----------
    let clicks = 0, clickTimer;
    $('#copyright').addEventListener('click', () => {
        clicks++;
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => { clicks = 0; }, 2000);
        if (clicks >= 7) location.href = 'admin.html';
    });

    renderCart();
    loadAll().catch(err => {
        console.error(err);
        $('#products-grid').innerHTML = '<p class="loading-products">לא הצלחנו לטעון את המוצרים. נסו לרענן את הדף.</p>';
    });
})();
