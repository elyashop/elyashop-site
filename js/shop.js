/* עמוד קטגוריה / כל המוצרים */
(function () {
    const { $, esc } = E;
    const catId = E.param('cat');
    const cat = E.CATEGORIES.find(c => c.id === catId);
    E.boot(cat ? cat.id : 'shop', async () => {
        const title = cat ? cat.name : 'כל המוצרים';
        document.title = `${title} · ${E.settings.storeName}`;
        $('#shop-title').textContent = title;
        $('#crumb').textContent = title;
        $('#filters').innerHTML = `<a href="shop.html"${!cat ? ' aria-current="page"' : ''}>הכול</a>` +
            E.CATEGORIES.map(c => `<a href="shop.html?cat=${c.id}"${cat && cat.id === c.id ? ' aria-current="page"' : ''}>${esc(c.name)}</a>`).join('');
        const groups = E.groups().filter(g => !cat || g.category === cat.id);
        $('#list').innerHTML = groups.length ? groups.map(E.productCard).join('') : '<p class="muted">אין מוצרים בקטגוריה הזו כרגע.</p>';
    });
})();
