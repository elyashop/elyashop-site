/* Elyashop — shows bot messages in the admin the way the customer sees them:
   WhatsApp buttons, lists, link buttons and product pictures, and the product cards / cart of the site chat. */
(function () {
    'use strict';
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const img = p => !p ? '' : /^https?:\/\//.test(p) ? p : '/' + String(p).replace(/^\//, '');
    let products = null, loading = null;
    const variants = new Map();

    function load(db) {
        if (products) return Promise.resolve(true);
        if (!loading) loading = db.from('products')
            .select('id,name,image_url,images,product_variants(id,option,price,image_url,active,sort_order)')
            .then(({ data }) => {
                products = new Map((data || []).map(p => [String(p.id), p]));
                for (const p of data || []) for (const v of p.product_variants || []) variants.set(String(v.id), { ...v, product: p });
                return true;
            }, () => { loading = null; return false; });
        return loading;
    }
    const ready = () => !!products;

    function productCard(p) {
        const vs = (p.product_variants || []).filter(v => v.active !== false).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
        const price = vs.length ? Math.min(...vs.map(v => Number(v.price) || 0)) : null;
        const pic = img(p.image_url || (vs[0] && vs[0].image_url) || (Array.isArray(p.images) ? p.images[0] : ''));
        return `<a class="wr-card" href="/products/${encodeURIComponent(p.id)}/" target="_blank" rel="noopener">
            ${pic ? `<img src="${esc(pic)}" alt="" loading="lazy">` : ''}
            <span><b>${esc(p.name)}</b>${price != null ? `<small>${vs.length > 1 ? 'מ-' : ''}₪${esc(price)}</small>` : ''}</span></a>`;
    }

    // WhatsApp interactive message (saved in meta.wa).
    function interactive(w, lk) {
        const txt = t => lk(esc(t)).replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
        let h = '';
        const head = w.header || {};
        if (head.type === 'image' && head.image && head.image.link) h += `<img class="wr-head" src="${esc(head.image.link)}" alt="" loading="lazy">`;
        else if (head.type === 'text' && head.text) h += `<b class="wr-title">${esc(head.text)}</b>`;
        h += `<div class="wr-text">${txt(w.body && w.body.text)}</div>`;
        if (w.footer && w.footer.text) h += `<small class="wr-foot">${esc(w.footer.text)}</small>`;
        const a = w.action || {};
        if (Array.isArray(a.buttons) && a.buttons.length)
            h += `<div class="wr-btns">${a.buttons.map(b => `<span class="wr-btn">${esc(b.reply && b.reply.title)}</span>`).join('')}</div>`;
        if (Array.isArray(a.sections) && a.sections.length) {
            h += `<div class="wr-btns"><span class="wr-btn">☰ ${esc(a.button || 'אפשרויות')}</span></div><div class="wr-list">`;
            for (const s of a.sections) {
                if (s.title) h += `<div class="wr-sec">${esc(s.title)}</div>`;
                for (const r of s.rows || []) h += `<div class="wr-row"><b>${esc(r.title)}</b>${r.description ? `<small>${esc(r.description)}</small>` : ''}</div>`;
            }
            h += '</div>';
        }
        if (a.name === 'cta_url' && a.parameters) {
            const u = String(a.parameters.url || '');
            h += `<div class="wr-btns"><a class="wr-btn" href="${/^https:\/\//.test(u) ? esc(u) : '#'}" target="_blank" rel="noopener">🔗 ${esc(a.parameters.display_text)}</a></div>`;
        }
        return h;
    }

    const wrap = h => `<div class="wr">${h.replace(/>\s+</g, '><')}</div>`;

    // Returns the inner html for a message body, or null to keep the plain text.
    function body(m, linkify) {
        const meta = m.meta || {};
        const lk = linkify || (s => s);
        if (meta.wa && typeof meta.wa === 'object') return wrap(interactive(meta.wa, lk));
        let text = String(m.body || ''), extra = '';
        // Older WhatsApp bot messages kept the buttons only as a "[כפתורים: …]" line.
        const mm = text.match(/\n?\[כפתורים: ([^\]]*)\]\s*$/);
        if (mm) {
            text = text.slice(0, mm.index);
            extra += `<div class="wr-btns">${mm[1].split(' | ').map(t => `<span class="wr-btn">${esc(t)}</span>`).join('')}</div>`;
        }
        if (products) {
            const show = (Array.isArray(meta.show) ? meta.show : []).map(id => products.get(String(id))).filter(Boolean);
            if (show.length) extra += `<div class="wr-cards">${show.map(productCard).join('')}</div>`;
            const cart = Array.isArray(meta.cart) ? meta.cart : [];
            if (cart.length) extra += `<div class="wr-cart">🛒 נוסף לסל: ${cart.map(c => {
                const v = variants.get(String(c.variant_id));
                return v ? `${esc(v.product.name)} · ${esc(v.option)}${c.qty > 1 ? ` ×${esc(c.qty)}` : ''}` : '';
            }).filter(Boolean).join(', ')}</div>`;
        }
        if (!extra) return null;
        return wrap(`<div class="wr-text">${lk(esc(text))}</div>${extra}`);
    }

    const css = `
.wr{white-space:normal}.wr .wr-text{white-space:pre-wrap}
.wr-head{display:block;width:100%;max-width:260px;border-radius:8px;margin:.1rem 0 .35rem;background:#fff}
.wr-title{display:block;margin-bottom:.2rem}
.wr-foot{display:block;color:#667;margin-top:.2rem}
.wr-btns{display:flex;flex-direction:column;gap:.25rem;margin-top:.4rem}
.wr-btn{display:block;text-align:center;background:#fff;border-radius:8px;padding:.3rem .5rem;color:#1D6FA5;font-weight:600;font-size:.88rem;text-decoration:none;box-shadow:0 1px 1px rgba(0,0,0,.08)}
.wr-list{margin-top:.3rem;background:#fff;border-radius:8px;padding:.2rem .5rem;font-size:.85rem}
.wr-sec{color:#1E8E5A;font-weight:700;font-size:.78rem;margin-top:.25rem}
.wr-row{padding:.25rem 0;border-bottom:1px solid #eee}.wr-row:last-child{border-bottom:0}
.wr-row small{display:block;color:#667}
.wr-cards{display:flex;gap:.4rem;overflow-x:auto;margin-top:.4rem;padding-bottom:.2rem}
.wr-card{flex:0 0 120px;background:#fff;border-radius:8px;overflow:hidden;color:inherit;text-decoration:none;box-shadow:0 1px 2px rgba(0,0,0,.1);font-size:.8rem}
.wr-card img{display:block;width:100%;height:90px;object-fit:cover;background:#f4f4f4}
.wr-card span{display:block;padding:.3rem .4rem;white-space:normal}
.wr-card small{display:block;color:#1E8E5A;font-weight:700}
.wr-cart{margin-top:.35rem;font-size:.85rem;background:#fff;border-radius:8px;padding:.3rem .5rem}`;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

    window.ElyaWaRich = { load, ready, body };
})();
