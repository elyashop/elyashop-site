/* עמוד הבית */
(function () {
    const { $, esc, money } = E;
    const CHECK = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg>';

    E.boot('home', async () => {
        const s = E.settings, c = E.content;
        document.querySelectorAll('[data-c]').forEach(el => { if (c[el.dataset.c]) el.textContent = c[el.dataset.c]; });

        const trust = [
            ['אחריות מלאה', s.warranty && !/^\[/.test(s.warranty) ? s.warranty : 'על כל המוצרים'],
            ['משלוח עד הבית', `חינם בהזמנה מעל ${money(s.freeShippingFrom)}`],
            ['מתגי תאורה בלי קו אפס', 'עובדים על החיווט הקיים'],
            ['תמיכה בעברית', 'בוואטסאפ, גם אחרי הקנייה']
        ];
        E.html($('#trust'), trust.map(([t, x]) => `<div class="card trust-item"><div class="trust-icon">${CHECK}</div><div><b>${esc(t)}</b><span>${esc(x)}</span></div></div>`).join(''));

        const groups = E.groups();
        E.html($('#cats'), E.CATEGORIES.map(cat => {
            const inCat = groups.filter(g => g.category === cat.id);
            if (!inCat.length) return '';
            const min = Math.min(...inCat.map(g => g.minPrice));
            return `<a class="card cat-card" href="shop?cat=${cat.id}"><img src="${esc(cat.img)}" alt="" loading="lazy" width="400" height="300"><div><b>${esc(cat.name)}</b><span>${inCat.length === 1 ? 'מוצר אחד' : inCat.length + ' מוצרים'} · החל מ-${money(min)}</span></div></a>`;
        }).join(''));

        // המסומנים "בנמכרים ביותר" קודם, ומשלימים לשורות מלאות של 4
        const featured = [...groups.filter(g => g.featured), ...groups.filter(g => !g.featured)];
        const count = Math.min(8, Math.max(4, Math.ceil(groups.filter(g => g.featured).length / 4) * 4));
        E.html($('#featured'), featured.slice(0, count).map(E.productCard).join(''));

        // הגיבור: המחיר האמיתי של המתג הלבן בלחצן אחד, אם קיים
        const hv = E.products.flatMap(p => p.variants.map(v => ({ p, v }))).find(x => x.v.sku === 'SW-W-RECT-1');
        if (hv) {
            $('#hero-price').textContent = money(hv.v.price);
            $('#hero-tag').href = E.productUrl(hv.p.id, hv.v.id);
            $('#hero-tag').hidden = false;
        } else $('#hero-tag').hidden = true;

        const plug = E.products.find(p => p.category === 'shabbat' && /שבת/.test(p.name));
        if (plug) {
            $('#shabbat-cta').textContent = `ל${plug.name} · ${money(plug.variants[0].price)}`;
            $('#shabbat-cta').href = E.productUrl(plug.id);
            if (plug.image_url && $('#shabbat-img').getAttribute('src') !== plug.image_url) $('#shabbat-img').src = plug.image_url;
        }

        // רק ביקורות אמיתיות שאישרת בפאנל
        let real = [];
        const showReviews = !!(E.settings && E.settings.showReviews);
        if (showReviews) try {
            const { data } = await E.db.from('reviews').select('display_name,rating,text,city').eq('approved', true).order('created_at', { ascending: false }).limit(6);
            real = (data || []).map(r => ({ text: r.text, author: r.display_name, location: r.city || '', rating: r.rating }));
        } catch (e) { /* בלי ביקורות */ }
        const t = showReviews ? real.slice(0, 6) : [];
        $('#reviews').innerHTML = t.map(r => {
            const n = r.rating || 5;
            return `
            <figure class="card review">
                <div class="stars" aria-label="${n} מתוך 5 כוכבים">${'★'.repeat(n)}<span style="color:var(--line-strong)">${'★'.repeat(5 - n)}</span></div>
                <blockquote>${esc(r.text)}</blockquote>
                <figcaption>${esc(r.author)}${r.location ? ` <span>· ${esc(r.location)}</span>` : ''}</figcaption>
            </figure>`;
        }).join('');
        $('#reviews-section').hidden = !t.length;

        const f = Array.isArray(E.faq) ? E.faq : [];
        E.html($('#faq'), f.map(x => `<details class="card"><summary>${esc(x.q)}</summary><p>${esc(x.a)}</p></details>`).join(''));
        $('#faq-section').hidden = !f.length;
        $('#faq-wa').href = E.waLink('היי, יש לי שאלה');
    });
})();
