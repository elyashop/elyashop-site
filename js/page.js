/* עמודי מידע ומדיניות */
(function () {
    const { $, esc } = E;
    E.boot('page', async () => {
        const slug = E.param('p');
        const pol = (E.policies || []).find(x => x.slug === slug);
        if (!pol) { $('#doc').innerHTML = '<h1 style="font-size:28px">העמוד לא נמצא</h1><a href="index.html">חזרה לדף הבית</a>'; return; }
        document.title = `${pol.title} · ${E.settings.storeName}`;
        $('#crumb').textContent = pol.title;
        const paras = E.fill(pol.body).split(/\n{2,}/).map(p => `<p>${esc(p)}</p>`).join('');
        $('#doc').innerHTML = `<h1 style="font-size:clamp(28px,4vw,36px)">${esc(pol.title)}</h1>${paras}`;
    });
})();
