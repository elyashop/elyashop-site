// בונה עמוד סטטי לכל מוצר (/products/<id>/), מפת אתר ו-robots.txt.
// רץ אוטומטית ב-GitHub Actions. אפשר גם להריץ ידנית: node tools/seo/build.mjs [data.json]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const SITE = 'https://www.elyashop.net';
const CATS = { lighting: 'מתגי תאורה', shutters: 'תריסים', boiler: 'דוד ושקעים', shabbat: 'שבת וחיישנים' };
// מילות חיפוש לשם המוצר שנשלח לגוגל (רק בפיד, האתר לא משתנה). רק עובדות מתיאור המוצר.
const FEED_TITLE_EXTRA = {
    'switch-light-white-rect': 'מגע זכוכית, בלי קו אפס, Google ו-Alexa',
    'switch-light-black-rect': 'מגע זכוכית, בלי קו אפס, Google ו-Alexa',
    'switch-light-white-square': 'מגע זכוכית ריבועי, בלי קו אפס, RF 433',
    'switch-light-black-square': 'מגע זכוכית ריבועי, בלי קו אפס, RF 433',
    'rf-toggle': 'נדבק לקיר בלי חוטים, RF 433',
    'boiler': 'מגע, טיימר ותזמון לשבת',
    'boiler-standing': 'מגע זכוכית, טיימר ותזמון לשבת',
    'boiler-standing-black': 'מגע זכוכית, טיימר ותזמון לשבת',
    'boiler-black-horizontal': 'מגע, טיימר ותזמון לשבת',
    'module-16a': 'נכנס מאחורי מתג קיים, שליטה מהטלפון',
    'shutter-white-rect': 'לתריס חשמלי 220V, מגע, Google ו-Alexa',
    'shutter-black-rect': 'לתריס חשמלי 220V, מגע, Google ו-Alexa',
    'shutter-light-white-rect': 'לתריס חשמלי 220V ותאורה, Google ו-Alexa',
    'shutter-light-black-rect': 'לתריס חשמלי 220V ותאורה, Google ו-Alexa',
    'shutter-2light-white-rect': 'לתריס חשמלי 220V ושתי תאורות, Google ו-Alexa',
    'shutter-2light-black-rect': 'לתריס חשמלי 220V ושתי תאורות, Google ו-Alexa',
    'shutter-double': 'לשני תריסים חשמליים 220V, פתיחה לאחוז מדויק',
    'shutter-dongle': 'נכנס מאחורי מתג התריס הקיים, שלט רחוק כלול',
    'sensor-smoke': 'התראה לטלפון, צפצוף 85 דציבל, בלי חיווט',
    'sensor-temp-humidity': 'מעקב והתראות באפליקציה',
    'sensor-temp-no-display': 'מעקב והתראות באפליקציה',
    'sensor-door': 'התראה לטלפון כשנפתח, בלי חיווט',
    'ir-remote': 'שליטה במזגן מהטלפון, גם לטלוויזיה, תזמון לשבת',
    'smart-plug-shabbat': 'שקע חכם עם תקע ישראלי, 16A, לפלטה ולמיחם',
};
// קטגוריית המוצר של גוגל (Google product taxonomy, מספר אחד לכל מוצר)
const GPC = name => {
    const n = String(name || '');
    if (/גלאי עשן/.test(n)) return 1471;           // Smoke Detectors
    if (/שלט חכם למזגן/.test(n)) return 341;        // Remote Controls
    if (/שעון שבת/.test(n)) return 6833;            // Wall Socket Controls & Sensors
    if (/חיישן/.test(n)) return 2413;               // Home Automation Kits
    if (/תריס|דוד|מודול/.test(n)) return 499932;    // Specialty Electrical Switches & Relays
    if (/מתג/.test(n)) return 1935;                 // Light Switches
    return 2413;
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const abs = u => !u ? SITE + '/images/og-image.jpg' : /^https?:/.test(u) ? u : SITE + '/' + u.replace(/^\//, '');
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s; };

async function loadData() {
    if (process.argv[2]) return JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    const cfg = fs.readFileSync(path.join(ROOT, 'js/config.js'), 'utf8');
    const url = cfg.match(/SUPABASE_URL:\s*'([^']+)'/)[1];
    const key = cfg.match(/SUPABASE_KEY:\s*'([^']+)'/)[1];
    const headers = { apikey: key, Authorization: 'Bearer ' + key };
    const sel = 'id,name,description,color,image_url,images,category,features,specs,updated_at,product_variants(id,option,price,compare_at_price,sku,image_url,sort_order,active)';
    const r = await fetch(`${url}/rest/v1/products?select=${sel}&active=eq.true&order=sort_order`, { headers });
    if (!r.ok) throw new Error('products ' + r.status + ' ' + await r.text());
    const products = await r.json();
    const p = await fetch(`${url}/rest/v1/site_config?select=key,value&key=eq.policies`, { headers });
    const policies = p.ok ? ((await p.json())[0]?.value || []) : [];
    return { products, policies };
}

function productPage(tpl, p) {
    const vars = (p.product_variants || []).filter(v => v.active).sort((a, b) => a.sort_order - b.sort_order);
    const prices = vars.map(v => Number(v.price));
    const min = Math.min(...prices), max = Math.max(...prices);
    const img = abs(p.image_url || vars[0]?.image_url);
    const url = `${SITE}/products/${encodeURIComponent(p.id)}/`;
    const desc = clip(p.description, 155);
    const title = `${p.name} | Elyashop`;
    const cat = CATS[p.category];
    const features = Array.isArray(p.features) ? p.features : [];

    const ld = [{
        '@context': 'https://schema.org', '@type': 'Product',
        name: p.name, description: p.description, url,
        image: [img, ...(Array.isArray(p.images) ? p.images : []).map(abs)].slice(0, 5),
        sku: vars[0]?.sku || p.id, brand: { '@type': 'Brand', name: 'Elyashop' },
        offers: vars.length > 1 && min !== max
            ? { '@type': 'AggregateOffer', priceCurrency: 'ILS', lowPrice: min, highPrice: max, offerCount: vars.length, availability: 'https://schema.org/InStock', url }
            : { '@type': 'Offer', priceCurrency: 'ILS', price: min, availability: 'https://schema.org/InStock', url, itemCondition: 'https://schema.org/NewCondition' }
    }, {
        '@context': 'https://schema.org', '@type': 'BreadcrumbList',
        itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'דף הבית', item: SITE + '/' },
            ...(cat ? [{ '@type': 'ListItem', position: 2, name: cat, item: `${SITE}/shop?cat=${p.category}` }] : []),
            { '@type': 'ListItem', position: cat ? 3 : 2, name: p.name, item: url }
        ]
    }];

    const head = [
        `<base href="/">`,
        `<title>${esc(title)}</title>`,
        `<meta name="description" content="${esc(desc)}">`,
        `<link rel="canonical" href="${url}">`,
        `<meta property="og:title" content="${esc(title)}">`,
        `<meta property="og:description" content="${esc(desc)}">`,
        `<meta property="og:type" content="product">`,
        `<meta property="og:url" content="${url}">`,
        `<meta property="og:image" content="${esc(img)}">`,
        `<meta property="product:price:amount" content="${min}">`,
        `<meta property="product:price:currency" content="ILS">`,
        `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`
    ].join('\n    ');

    // תוכן סטטי שגוגל רואה מיד; הסקריפט של העמוד מחליף אותו בעמוד המלא
    const body = `<div class="pdp seo-static">
            <div class="pdp-media"><div class="card main"><img src="${esc(p.image_url || vars[0]?.image_url || 'images/placeholder.svg')}" alt="${esc(p.name)}" width="600" height="600"></div></div>
            <div class="pdp-info">
                <h1>${esc(p.name)}</h1>
                <p style="font-size:18px">${esc(p.description)}</p>
                <div class="pdp-price">${min !== max ? 'החל מ-' : ''}₪${min}</div>
                ${features.length ? `<ul class="checklist">${features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
            </div>
        </div>`;

    return tpl
        .replace(/\s*<title>[^<]*<\/title>/, '')
        .replace(/\s*<meta name="description"[^>]*>/, '')
        .replace(/\s*<meta property="og:(title|description|type|image)"[^>]*>/g, '')
        .replace(/<meta charset="UTF-8">/, m => `${m}\n    ${head}`)
        .replace('<span id="crumb-name"></span>', `<span id="crumb-name">${esc(p.name)}</span>`)
        .replace(/<div id="pdp">[\s\S]*?<\/div><\/div>/, `<div id="pdp">${body}</div>`);
}

const { products, policies } = await loadData();
const tpl = fs.readFileSync(path.join(ROOT, 'product.html'), 'utf8');
const outDir = path.join(ROOT, 'products');
fs.rmSync(outDir, { recursive: true, force: true });
for (const p of products) {
    if (!(p.product_variants || []).some(v => v.active)) continue;
    const dir = path.join(outDir, p.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), productPage(tpl, p));
}

const today = new Date().toISOString().slice(0, 10);
const urls = [
    { loc: SITE + '/', pri: '1.0', freq: 'weekly' },
    { loc: SITE + '/shop', pri: '0.9', freq: 'weekly' },
    ...Object.keys(CATS).map(c => ({ loc: `${SITE}/shop?cat=${c}`, pri: '0.8', freq: 'weekly' })),
    ...products.filter(p => (p.product_variants || []).some(v => v.active)).map(p => ({
        loc: `${SITE}/products/${encodeURIComponent(p.id)}/`, pri: '0.8', freq: 'weekly',
        lastmod: (p.updated_at || today).slice(0, 10), img: abs(p.image_url)
    })),
    ...(Array.isArray(policies) ? policies : []).map(x => ({ loc: `${SITE}/page?p=${x.slug}`, pri: '0.3', freq: 'monthly' })),
    { loc: SITE + '/match', pri: '0.7', freq: 'monthly' },
    { loc: SITE + '/track', pri: '0.2', freq: 'yearly' }
];
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.map(u => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}<changefreq>${u.freq}</changefreq><priority>${u.pri}</priority>${u.img ? `<image:image><image:loc>${esc(u.img)}</image:loc></image:image>` : ''}</url>`).join('\n')}
</urlset>
`;
fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), xml);
fs.writeFileSync(path.join(ROOT, 'robots.txt'), `User-agent: *
Allow: /
Disallow: /admin
Disallow: /slip
Disallow: /checkout
Disallow: /review
Disallow: /paid
Disallow: /tools/
Disallow: /supabase/

Sitemap: ${SITE}/sitemap.xml
`);
// פיד מוצרים ל-Google Merchant Center (מודעות שופינג חינמיות): /feed.xml, שורה לכל וריאנט
const xmlEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const feedItems = [];
for (const p of products) {
    const vars = (p.product_variants || []).filter(v => v.active).sort((a, b) => a.sort_order - b.sort_order);
    if (!vars.length) continue;
    // לגוגל רק תמונה נקייה של המוצר: בלי לוגו, כתובת או תווית (images/products/clean), ובלי כרטיסי המידע הנוספים
    const extra = [];
    const cleanImg = u => {
        const m = String(u || '').match(/images\/products\/brand2?\/([^/?#]+)$/);
        return m && fs.existsSync(path.join(ROOT, 'images/products/clean', m[1])) ? `images/products/clean/${m[1]}` : u;
    };
    for (const v of vars) {
        const multi = vars.length > 1;
        const extraWords = FEED_TITLE_EXTRA[p.id];
        const title = clip((multi ? `${p.name} · ${v.option}` : p.name) + (extraWords ? `, ${extraWords}` : ''), 150);
        const link = `${SITE}/products/${encodeURIComponent(p.id)}/` + (multi ? `?v=${encodeURIComponent(v.id)}` : '');
        const price = Number(v.price).toFixed(2) + ' ILS';
        const was = Number(v.compare_at_price) > Number(v.price) ? Number(v.compare_at_price).toFixed(2) + ' ILS' : '';
        feedItems.push(`  <item>
    <g:id>${xmlEsc(v.sku || v.id)}</g:id>
    ${multi ? `<g:item_group_id>${xmlEsc(p.id)}</g:item_group_id>` : ''}
    <title>${xmlEsc(title)}</title>
    <description>${xmlEsc(clip([p.description, ...(Array.isArray(p.features) && p.features.length ? ['מה כולל: ' + p.features.join('. ') + '.'] : [])].join(' '), 4900))}</description>
    <link>${xmlEsc(link)}</link>
    <g:image_link>${xmlEsc(abs(cleanImg(v.image_url || p.image_url)))}</g:image_link>
${extra.map(u => `    <g:additional_image_link>${xmlEsc(u)}</g:additional_image_link>`).join('\n')}
    <g:availability>in_stock</g:availability>
    <g:condition>new</g:condition>
    ${was ? `<g:price>${was}</g:price>\n    <g:sale_price>${price}</g:sale_price>` : `<g:price>${price}</g:price>`}
    <g:identifier_exists>no</g:identifier_exists>
    <g:google_product_category>${GPC(p.name)}</g:google_product_category>
    ${CATS[p.category] ? `<g:product_type>${xmlEsc('בית חכם > ' + CATS[p.category] + ' > ' + p.name)}</g:product_type>` : ''}
    ${p.color ? `<g:color>${xmlEsc(p.color)}</g:color>` : ''}
  </item>`);
    }
}
fs.writeFileSync(path.join(ROOT, 'feed.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
  <title>Elyashop</title>
  <link>${SITE}/</link>
  <description>מתגים חכמים ומוצרי בית חכם</description>
${feedItems.join('\n')}
</channel>
</rss>
`);
console.log(`feed: ${feedItems.length} items`);

console.log(`built ${fs.readdirSync(outDir).length} product pages, ${urls.length} sitemap urls`);
