/* עמוד מוצר */
(function () {
    const { $, esc, money } = E;
    const st = { members: [], pi: 0, vi: 0, qty: 1, img: 0 };

    function render(focusKey) {
        const p = st.members[st.pi], v = p.variants[st.vi], s = E.settings;
        const features = Array.isArray(p.features) ? p.features : [];
        const specs = (Array.isArray(p.specs) ? p.specs : []).filter(x => Array.isArray(x) && x[1] && !/^\[/.test(x[1]));
        const cat = E.CATEGORIES.find(c => c.id === p.category);
        document.title = `${p.name} | ${s.storeName}`;
        $('#crumb-name').textContent = p.name;
        if (cat) { $('#crumb-cat').textContent = cat.name; $('#crumb-cat').href = 'shop?cat=' + cat.id; }

        // גלריה: תמונת הדגם שנבחר, התמונה הראשית ותמונות נוספות של המוצר
        const gallery = [...new Set([v.image_url || p.image_url, ...(Array.isArray(p.images) ? p.images : [])].filter(Boolean))];
        if (!gallery.length) gallery.push(E.NO_IMG);
        // סרטון המוצר מופיע כפריט אחרון בגלריה
        const video = p.video_url || '';
        const items = video ? [...gallery, video] : gallery;
        if (st.img >= items.length) st.img = 0;
        const isVid = st.img === gallery.length && !!video;
        const thumbs = items.length > 1 ? items.map((src, i) => i === gallery.length ? `
            <button type="button" class="thumb-video" data-key="img-${i}" data-img="${i}" aria-pressed="${i === st.img}" aria-label="סרטון המוצר">
                <img src="${esc(gallery[0])}" alt="" ${E.IMG_ERR}><span aria-hidden="true">▶</span>
            </button>` : `
            <button type="button" data-key="img-${i}" data-img="${i}" aria-pressed="${i === st.img}" aria-label="תמונה ${i + 1} מתוך ${gallery.length}">
                <img src="${esc(src)}" alt="" ${E.IMG_ERR}>
            </button>`).join('') : '';
        const main = isVid
            ? `<video src="${esc(video)}" poster="${esc(gallery[0])}" controls playsinline autoplay muted preload="metadata" aria-label="סרטון ${esc(p.name)}"></video>`
            : `<img src="${esc(gallery[st.img])}" alt="${esc(p.name + ' — ' + v.option)}" width="600" height="600" ${E.IMG_ERR}>`;

        const colors = st.members.length > 1 ? `
            <div class="opt-label">צבע: ${esc(p.color || '')}</div>
            <div class="opt-group" role="group" aria-label="צבע">
                ${st.members.map((m, i) => `<button type="button" class="opt" data-key="color-${i}" data-color="${i}" aria-pressed="${i === st.pi}">${esc(m.color || m.name)}</button>`).join('')}
            </div>` : '';

        const options = p.variants.length > 1 ? `
            <div class="opt-label">${esc(p.variants.some(x => /לחצ/.test(x.option)) ? 'מספר לחצנים' : 'דגם')}</div>
            <div class="opt-group" role="group" aria-label="דגם">
                ${p.variants.map((x, i) => {
                    return `<button type="button" class="opt" data-key="opt-${i}" data-opt="${i}" aria-pressed="${i === st.vi}">${esc(x.option)}<small>${money(x.price)}${x.compare ? ' · מבצע' : ''}</small></button>`;
                }).join('')}
            </div>` : '';

        E.html($('#pdp'), `
        <div class="pdp">
            <div class="pdp-media">
                <div class="card main">${main}</div>
                ${thumbs ? `<div class="thumbs">${thumbs}</div>` : ''}
            </div>
            <div class="pdp-info">
                ${specs.some(([k, val]) => /בלי קו אפס/.test(val)) ? '<p class="pill pill-green" style="margin-bottom:8px">בלי קו אפס · התקנה פשוטה</p>' : ''}
                <h1>${esc(p.name)}</h1>
                <p style="font-size:18px;color:var(--muted-2)">${esc(p.description)}</p>
                <div class="pdp-price" aria-live="polite">${money(v.price)}${v.compare ? ` <s class="was" aria-label="במקום ${money(v.compare)}">${money(v.compare)}</s><span class="save-tag">חוסכים ${money(v.compare - v.price)}</span>` : ''}</div>
                ${colors}
                ${options}
                ${`
                <div class="buy-row">
                    <div class="qty" role="group" aria-label="כמות">
                        <button type="button" data-key="dec" data-qty="-1" aria-label="הפחתת כמות">−</button>
                        <output aria-live="polite">${st.qty}</output>
                        <button type="button" data-key="inc" data-qty="1" aria-label="הוספת כמות">+</button>
                    </div>
                    <button type="button" class="btn btn-primary" data-key="add" data-add>הוספה לסל · ${money(v.price * st.qty)}</button>
                </div>
                <button type="button" class="btn btn-dark btn-block" data-key="buy" data-buy>קנייה מהירה</button>`}
                <div class="card assure">
                    <div>✓ משלוח חינם בהזמנה מעל ${money(s.freeShippingFrom)} (אחרת ${money(s.shippingCost)})</div>
                    <div>✓ אחריות מלאה${s.warranty && !/^\[/.test(s.warranty) ? ' · ' + esc(s.warranty) : ''}</div>
                    <div>✓ ביטול עסקה תוך ${esc(s.returnDays || 14)} יום, לפי <a href="page?p=returns">מדיניות ההחזרות</a></div>
                    <div>✓ לא בטוחים שזה הדגם הנכון? <a href="match">בדקו בשאלון הקצר</a></div>
                    <div>✓ שאלה לפני הקנייה? <a href="${esc(E.waLink('היי, יש לי שאלה על ' + p.name))}" target="_blank" rel="noopener" data-open-chat data-chat-text="${esc('יש לי שאלה על ' + p.name + ': ')}">שאלו את הסוכן החכם</a></div>
                </div>
            </div>
        </div>
        <div class="info-grid">
            ${features.length ? `<section class="card"><h2 style="font-size:22px;margin-bottom:10px">למה ${esc(p.category === 'shabbat' ? 'המוצר' : 'המתג')} הזה</h2><ul class="checklist" style="font-size:17px;margin:0">${features.map(f => `<li>${esc(f)}</li>`).join('')}</ul></section>` : ''}
            <section class="card"><h2 style="font-size:22px;margin-bottom:10px">התקנה</h2>
                <p>${esc(installText(p))}</p>
                <a style="font-weight:700" href="${esc(E.waLink('היי, אני צריך עזרה בהתקנה של ' + p.name))}" target="_blank" rel="noopener" data-open-chat data-chat-text="${esc('אני צריך עזרה בהתקנה של ' + p.name + ': ')}">נתקעתם? שאלו את הסוכן החכם ←</a></section>
            <section class="card"><h2 style="font-size:22px;margin-bottom:10px">מפרט</h2>
                <dl class="specs">${specs.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`).join('')}${v.sku ? `<dt>מק"ט</dt><dd>${esc(v.sku)}</dd>` : ''}</dl></section>
        </div>
        <h2 style="margin:56px 0 20px;font-size:28px">משלימים את הבית</h2>
        <div class="grid">${related(p).map(E.productCard).join('')}</div>`);
        document.documentElement.classList.remove('pdp-wait');

        if (focusKey) { const el = $(`[data-key="${focusKey}"]`); if (el) el.focus(); }
    }

    // טקסט ההתקנה לפי סוג המוצר. לא כל מוצר מחליף מתג בקיר.
    const INSTALL = [
        ['ir-remote', 'בלי חשמלאי ובלי חוטים: מחברים את הכבל למטען טלפון רגיל (5V, לפחות 1A) ישר לשקע בקיר, ומניחים בחדר במקום שרואה את המזגן. מוסיפים באפליקציה ובוחרים את דגם המזגן. אם משהו לא ברור, אנחנו עוזרים בוואטסאפ.'],
        ['smart-plug', 'בלי חשמלאי: מכניסים לשקע, מחברים אליו את המכשיר ומוסיפים באפליקציה. אם משהו לא ברור, אנחנו עוזרים בוואטסאפ.'],
        ['rf-toggle', 'בלי חוטים: עובד על סוללה ומודבק לקיר במדבקה דו-צדדית. מצמידים אותו למתג החכם בכמה שניות. אם משהו לא ברור, אנחנו עוזרים בוואטסאפ.'],
        ['sensor-smoke', 'בלי חוטים: מכניסים סוללה, מוסיפים באפליקציה ומתקינים בתקרה. אם משהו לא ברור, אנחנו עוזרים בוואטסאפ.'],
        ['sensor', 'בלי חוטים: מכניסים סוללה, מוסיפים באפליקציה ומדביקים או מניחים במקום. אם משהו לא ברור, אנחנו עוזרים בוואטסאפ.'],
        ['shutter-dongle', 'נכנס לקופסה מאחורי המתג הקיים, והמתג נשאר כמו שהוא. מנתקים את החשמל בלוח לפני ההתקנה. מומלץ שחשמלאי יתקין. אם משהו לא ברור, אנחנו עוזרים בוואטסאפ.'],
        ['module', 'נכנס לקופסה מאחורי המתג הקיים, והמתג נשאר כמו שהוא. מנתקים את החשמל בלוח לפני ההתקנה. מומלץ שחשמלאי יתקין. אם משהו לא ברור, אנחנו עוזרים בוואטסאפ.']
    ];
    function installText(p) { return (INSTALL.find(([k]) => p.id.startsWith(k)) || [, 'מנתקים את החשמל בלוח, מחליפים את המתג ומחברים את אותם חוטים. מומלץ שחשמלאי יתקין. אם משהו לא ברור, אנחנו עוזרים בוואטסאפ.'])[1]; }

    // מוצרים קשורים: קודם השלמות שמתאימות למוצר הזה, אחר כך מאותה קטגוריה ובאותו צבע.
    // המפתח הוא תחילית של מזהה המוצר (הארוכה ביותר שמתאימה קובעת).
    const COMPLEMENTS = {
        'switch-light': ['rf-toggle', 'shutter-light', 'switch-light', 'smart-plug-shabbat'],
        'rf-toggle': ['switch-light', 'shutter-light'],
        'shutter-dongle': ['shutter-white-rect', 'shutter-black-rect', 'shutter-double', 'shutter-light'],
        'shutter-double': ['shutter-dongle', 'shutter-light', 'shutter-white-rect', 'switch-light'],
        'shutter-2light': ['shutter-light', 'shutter-dongle', 'switch-light'],
        'shutter-light': ['shutter-2light', 'shutter-dongle', 'switch-light', 'shutter-double'],
        'shutter': ['shutter-light', 'shutter-dongle', 'shutter-double', 'switch-light'],
        'boiler': ['module-16a', 'boiler', 'smart-plug-shabbat', 'sensor-temp'],
        'module-16a': ['boiler', 'smart-plug-shabbat'],
        'smart-plug-shabbat': ['boiler', 'ir-remote', 'switch-light', 'sensor-temp'],
        'ir-remote': ['sensor-temp', 'smart-plug-shabbat', 'sensor-door'],
        'sensor': ['sensor', 'ir-remote', 'smart-plug-shabbat']
    };
    function related(p) {
        const key = Object.keys(COMPLEMENTS).filter(k => p.id.startsWith(k)).sort((a, b) => b.length - a.length)[0];
        const wants = COMPLEMENTS[key] || [];
        const family = new Set(E.siblings(p).map(x => x.id).concat(p.id));
        const scored = E.groups().filter(g => !family.has(g.id) && !(p.group_id && g.first.group_id === p.group_id)).map(g => {
            let score = 0;
            const i = wants.findIndex(w => g.id.startsWith(w));
            if (i >= 0) score += 20 - i * 3;
            if (g.category === p.category) score += 4;
            if (p.color && g.first.color === p.color) score += 2;
            else if (p.color && g.first.color && g.first.color !== p.color) score -= 3;
            if (g.featured) score += 0.5;
            return { g, score };
        }).sort((a, b) => b.score - a.score);
        // לא להציע את אותו דגם פעמיים בשני צבעים
        const modelOf = id => id.replace(/-(white|black)(-|$)/, '$2');
        const out = [], seen = new Set([modelOf(p.id)]);
        for (const { g } of scored) {
            const model = modelOf(g.id);
            if (seen.has(model)) continue;
            seen.add(model); out.push(g);
            if (out.length === 4) break;
        }
        return out;
    }

    document.addEventListener('click', e => {
        const b = e.target.closest('#pdp [data-color],#pdp [data-opt],#pdp [data-qty],#pdp [data-add],#pdp [data-buy],#pdp [data-img]');
        if (!b) return;
        const key = b.dataset.key;
        // לחיצה לפני שהמוצרים נטענו: מבצעים אותה ברגע שהם מגיעים
        if (!st.members.length) { E.ready.then(() => setTimeout(() => { const el = $(`[data-key="${key}"]`); if (el && st.members.length) el.click(); }), () => {}); return; }
        if (b.dataset.img !== undefined) { st.img = Number(b.dataset.img); render(key); return; }
        if (b.dataset.color !== undefined) {
            st.img = 0;
            const old = st.members[st.pi].variants[st.vi].option;
            st.pi = Number(b.dataset.color);
            const nv = st.members[st.pi].variants.findIndex(x => x.option === old);
            st.vi = nv >= 0 ? nv : 0;
            try { history.replaceState(null, '', E.productUrl(st.members[st.pi].id)); } catch (err) { /* ignore */ }
        } else if (b.dataset.opt !== undefined) { st.vi = Number(b.dataset.opt); st.img = 0; }
        else if (b.dataset.qty !== undefined) st.qty = Math.min(99, Math.max(1, st.qty + Number(b.dataset.qty)));
        else {
            const p = st.members[st.pi], v = p.variants[st.vi];
            E.addToCart(p, v, st.qty);
            if (b.dataset.buy !== undefined) { location.href = 'checkout'; return; }
            st.qty = 1;
        }
        render(key);
    });

    E.boot('product', async () => {
        const id = E.param('id') || decodeURIComponent((location.pathname.match(/\/products\/([^/]+)/) || [])[1] || '');
        const p = E.products.find(x => x.id === id);
        if (!p) {
            document.documentElement.classList.remove('pdp-wait');
            $('#pdp').innerHTML = '<div class="card empty"><h1 style="font-size:28px">המוצר לא נמצא</h1><p>ייתכן שהוא כבר לא נמכר.</p><a class="btn btn-primary" href="shop">לכל המוצרים</a></div>';
            return;
        }
        st.members = E.siblings(p);
        st.pi = st.members.indexOf(p);
        const want = E.param('v');
        const vi = want ? p.variants.findIndex(x => x.id === want) : -1;
        st.vi = vi >= 0 ? vi : 0;
        render();
        const v = p.variants[st.vi];
        E.track('view_item', { currency: 'ILS', value: v.price, items: [{ item_id: v.sku || v.id, item_name: p.name, price: v.price }] });
    });
})();
