/* עמודי מידע ומדיניות */
(function () {
    const { $, esc } = E;
    // עמודים קבועים (לא חלק מהמדיניות): אודות וצור קשר
    const STATIC = {
        about: {
            title: 'אודות',
            html: s => `
                <p>${esc(s.storeName)} היא חנות אונליין למתגים חכמים ולמוצרי בית חכם: מתגי תאורה, מתגים לתריסים ולדוד, שעוני שבת חכמים, שלטים למזגן וחיישנים לבית.</p>
                <p>המוצרים עובדים עם האפליקציות Tuya ו-Smart Life ועם העוזרות הקוליות של גוגל ואמזון. אפשר להדליק אור, להוריד תריס או להפעיל את הדוד מהטלפון, לקבוע תזמונים ולהגדיר מצב שבת.</p>
                <h2 style="font-size:22px;margin-top:1.4em">מה מקבלים אצלנו</h2>
                <ul class="doc-list">
                    <li>משלוחים לכל הארץ, ואיסוף עצמי בתיאום מראש</li>
                    <li>${esc(s.warranty || 'שנה')} אחריות על המוצרים</li>
                    <li>שירות בעברית בוואטסאפ, לפני הקנייה ואחריה</li>
                    <li>עזרה בבחירה: השאלון <a href="match">איזה מתג מתאים לי?</a> והסוכן החכם באתר</li>
                </ul>
                <p style="margin-top:1.4em"><a class="btn btn-primary" href="shop">למוצרים</a></p>`
        },
        contact: {
            title: 'צור קשר',
            html: s => `
                <p>נשמח לעזור, לפני הקנייה ואחריה.</p>
                <p><a class="btn btn-primary" href="${esc(E.waLink('היי, יש לי שאלה'))}" target="_blank" rel="noopener">כתבו לנו בוואטסאפ</a></p>
                <ul class="doc-list">
                    ${s.email ? `<li><b>מייל:</b> <a href="mailto:${esc(s.email)}">${esc(s.email)}</a></li>` : ''}
                    <li><b>הסוכן החכם באתר:</b> <a href="#" data-open-chat>לפתיחת הצ'אט</a>, זמין 24/7</li>
                    ${s.hours ? `<li><b>שעות מענה:</b> ${esc(s.hours)}</li>` : ''}
                    <li><b>מעקב אחרי הזמנה:</b> <a href="track">בעמוד מעקב הזמנה</a></li>
                </ul>
                <p>בפנייה על הזמנה קיימת, כדאי לציין את מספר ההזמנה.</p>`
        }
    };
    E.boot(STATIC[E.param('p')] ? E.param('p') : 'page', async () => {
        const slug = E.param('p');
        const st = STATIC[slug];
        if (st) {
            document.title = `${st.title} | ${E.settings.storeName}`;
            $('#crumb').textContent = st.title;
            $('#doc').innerHTML = `<h1 style="font-size:clamp(28px,4vw,36px)">${esc(st.title)}</h1>${st.html(E.settings)}`;
            return;
        }
        const pol = (E.policies || []).find(x => x.slug === slug);
        if (!pol) { $('#doc').innerHTML = '<h1 style="font-size:28px">העמוד לא נמצא</h1><a href="./">חזרה לדף הבית</a>'; return; }
        document.title = `${pol.title} | ${E.settings.storeName}`;
        $('#crumb').textContent = pol.title;
        const paras = E.fill(pol.body).split(/\n{2,}/).map(p => `<p>${esc(p)}</p>`).join('');
        $('#doc').innerHTML = `<h1 style="font-size:clamp(28px,4vw,36px)">${esc(pol.title)}</h1>${paras}`;
    });
})();
