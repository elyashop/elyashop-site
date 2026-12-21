// ממלא מראש את התוכן בתוך הדפים (תפריט, מוצרים, מחירים), כדי שיופיעו מיד בלי "טעינה".
// מריץ את אותו קוד של האתר (js/common.js וקוד העמוד) בדפדפן מדומה, כך שאין תבניות כפולות לתחזק.
// בדפדפן של הלקוח הקוד בודק מול מסד הנתונים ומעדכן רק מה שהשתנה.
// רץ אחרי build.mjs. ידנית: npm i --no-save jsdom@26 && node tools/seo/prerender.mjs [data.json]
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const SITE = 'https://www.elyashop.net';
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

async function loadData() {
    if (process.argv[2]) return JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    const cfg = read('js/config.js');
    const url = cfg.match(/SUPABASE_URL:\s*'([^']+)'/)[1];
    const key = cfg.match(/SUPABASE_KEY:\s*'([^']+)'/)[1];
    const get = async q => {
        const r = await fetch(`${url}/rest/v1/${q}`, { headers: { apikey: key, Authorization: 'Bearer ' + key } });
        if (!r.ok) throw new Error(q.split('?')[0] + ' ' + r.status + ' ' + await r.text());
        return r.json();
    };
    // אותם שדות בדיוק שהאתר מבקש
    const sel = read('js/common.js').match(/from\('products'\)\s*\.select\('([^']+)'\)/)[1];
    return {
        site_config: await get('site_config?select=key,value'),
        products: await get(`products?select=${sel}&active=eq.true&order=sort_order`),
        reviews: await get('reviews?select=display_name,rating,text,city&approved=eq.true&order=created_at.desc&limit=6').catch(() => [])
    };
}

const data = await loadData();
if (!data.products?.length || !data.site_config?.length) throw new Error('no data, pages left as they are');

// תחליף ל-supabase-js שמחזיר את הנתונים שכבר הבאנו
const fakeDb = { from(table) {
    if (!(table in data)) throw new Error('unexpected table ' + table);
    const q = { then: (ok, bad) => Promise.resolve({ data: structuredClone(data[table]), error: null }).then(ok, bad) };
    for (const m of ['select', 'eq', 'order', 'limit']) q[m] = () => q;
    return q;
} };

// החלק שבין הכותרת לתחתית, עד תגית הסקריפט הראשונה
const REGION = /<div id="site-header">[\s\S]*?(?=\n<script src="https:\/\/cdn\.jsdelivr\.net)/;

async function render(file, url, script, withMain) {
    const src = read(file);
    if (!REGION.test(src)) throw new Error(file + ': page structure not recognised');
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('error', e => errors.push(e)); vc.on('jsdomError', e => errors.push(e));
    const dom = new JSDOM(src, { url: SITE + url, runScripts: 'outside-only', virtualConsole: vc });
    const w = dom.window;
    w.supabase = { createClient: () => fakeDb };
    w.eval(read('js/config.js'));
    w.eval(read('js/common.js'));
    let done;
    const finished = new Promise(r => { done = r; });
    const boot = w.E.boot;
    w.E.boot = (active, init) => { boot(active, withMain ? init : async () => {}).then(done); };
    w.eval(read(script));
    await finished;
    if (errors.length) throw new Error(file + ': ' + errors[0]);
    const out = id => w.document.getElementById(id).outerHTML;
    const main = withMain ? out('main') : src.match(/<main[\s\S]*<\/main>/)[0];
    const html = src.replace(REGION, () => [out('site-header'), main, out('site-footer')].join('\n'));
    w.close();
    return html;
}

// קודם מכינים הכול בזיכרון, וכותבים רק אם כל הדפים הצליחו
const result = {};
result['index.html'] = await render('index.html', '/', 'js/home.js', true);
result['shop.html'] = await render('shop.html', '/shop', 'js/shop.js', true);
for (const [f, js] of [['page.html', 'js/page.js'], ['match.html', 'js/match.js'], ['track.html', 'js/track.js']])
    result[f] = await render(f, '/' + f.replace('.html', ''), js, false);
for (const id of fs.readdirSync(path.join(ROOT, 'products')))
    result[`products/${id}/index.html`] = await render(`products/${id}/index.html`, `/products/${encodeURIComponent(id)}/`, 'js/product.js', true);

const n = (result['shop.html'].match(/<article class="card product-card"/g) || []).length;
if (!n) throw new Error('shop has no products');
for (const [f, html] of Object.entries(result)) fs.writeFileSync(path.join(ROOT, f), html);
console.log(`prerendered ${Object.keys(result).length} pages, ${n} products in shop`);
