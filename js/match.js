// איזה מתג מתאים לי? — שאלון קצר שממליץ על הדגם המדויק לפני הקנייה
(() => {
    const { $, $$, esc } = E;
    const S = { goal: '', shape: '', buttons: 0, color: '', twoWay: '' };

    const STEPS = [
        {
            key: 'goal', title: 'מה תרצו לשלוט מהטלפון?',
            opts: [['light', 'תאורה', 'מנורות ונורות בבית'], ['shutter', 'תריס חשמלי', 'פתיחה וסגירה של תריס'], ['shutter-light', 'תריס + תאורה', 'מתג אחד לשניהם'], ['boiler', 'דוד שמש / חשמל', 'הדלקה וטיימר לדוד'], ['ac', 'מזגן', 'שליטה במזגן הקיים']]
        },
        {
            key: 'shape', title: 'איך נראה המתג שיש לכם היום?', when: s => ['light', 'shutter', 'shutter-light'].includes(s.goal),
            help: 'מרובע: בערך 8×8 ס"מ, ומאחוריו קופסה עגולה. מלבני: בערך 12×7.2 ס"מ, קופסת 3 מקום (ניסקו/גוויס). לא בטוחים? מדדו את המסגרת של המתג.',
            opts: [['square', 'מרובע', 'כ-8×8 ס"מ'], ['rect', 'מלבני', 'כ-12×7.2 ס"מ'], ['unknown', 'לא בטוח', 'נעזור לכם לבדוק']]
        },
        {
            key: 'buttons', title: 'כמה לחצנים יש במתג?', when: s => s.goal === 'light' && s.shape !== 'unknown',
            help: 'כל לחצן מדליק מנורה או קבוצת מנורות אחרת.',
            opts: [[1, '1'], [2, '2'], [3, '3'], [4, '4']]
        },
        {
            key: 'buttons', title: 'כמה מנורות מופעלות מאותו מתג, חוץ מהתריס?', when: s => s.goal === 'shutter-light' && s.shape === 'rect',
            opts: [[1, 'מנורה אחת'], [2, 'שתי מנורות']]
        },
        {
            key: 'buttons', title: 'כמה תריסים המתג מפעיל?', when: s => s.goal === 'shutter' && s.shape === 'rect',
            opts: [[1, 'תריס אחד'], [2, 'שני תריסים']]
        },
        {
            key: 'twoWay', title: 'יש עוד מתג במקום אחר שמדליק את אותה מנורה?', when: s => s.goal === 'light' && s.shape !== 'unknown',
            help: 'למשל מתג בכניסה לחדר ועוד אחד ליד המיטה.',
            opts: [['no', 'לא, רק מתג אחד'], ['yes', 'כן, יש שני מתגים']]
        },
        {
            key: 'color', title: 'איזה צבע?', when: s => (['light', 'shutter', 'shutter-light'].includes(s.goal) && s.shape !== 'unknown' && !(s.goal === 'shutter' && (s.shape === 'square' || s.buttons === 2))),
            opts: [['לבן', 'לבן'], ['שחור', 'שחור']]
        }
    ];

    const byId = id => E.products.find(p => p.id === id);
    const pick = (id, sku) => {
        const p = byId(id); if (!p) return null;
        const v = (sku && p.variants.find(x => x.sku === sku)) || p.variants[0];
        return { p, v };
    };

    function recommend(s) {
        const c = s.color === 'שחור' ? 'black' : 'white', C = s.color === 'שחור' ? 'B' : 'W';
        const out = [], notes = [];
        if (s.goal === 'ac') out.push(pick('ir-remote'));
        else if (s.goal === 'boiler') {
            ['boiler', 'boiler-black-horizontal', 'boiler-standing', 'boiler-standing-black'].forEach(id => out.push(pick(id)));
            notes.push('לכל הדגמים יש אותן יכולות. ההבדל הוא רק בצורה ובצבע: בחרו את הדגם שדומה למפסק הדוד שיש לכם היום.');
        } else if (s.goal === 'light') {
            const sq = s.shape === 'square';
            out.push(pick(`switch-light-${c}-${sq ? 'square' : 'rect'}`, `SW-${C}-${sq ? 'SQ' : 'RECT'}-${s.buttons}`));
            if (s.twoWay === 'yes' && sq) {
                out.push(pick('rf-toggle'));
                notes.push('במקום אחד שמים את המתג החכם, ובמקום השני את המתג האלחוטי. הוא עובד על סוללה, נדבק לקיר ומדליק ומכבה את אותה מנורה.');
            } else if (s.twoWay === 'yes') {
                notes.push('כשיש שני מתגים לאותה מנורה, הפתרון תלוי בחיווט אצלכם. שלחו לנו תמונה של שני המתגים בוואטסאפ ונגיד לכם בדיוק מה להזמין.');
            }
        } else if (s.goal === 'shutter') {
            if (s.shape === 'square') {
                out.push(pick('shutter-dongle'));
                notes.push('למתג מרובע אין לנו מתג תריס חכם, אבל הדונגל נכנס מאחורי המתג הקיים והופך את התריס לחכם, כולל שלט.');
            } else if (s.buttons === 2) out.push(pick('shutter-double'));
            else out.push(pick(`shutter-${c}-rect`));
        } else if (s.goal === 'shutter-light') {
            if (s.shape === 'square') {
                out.push(pick('shutter-dongle'));
                notes.push('למתג מרובע אין דגם משולב תריס ותאורה. אפשר להשאיר את המתג הקיים ולהוסיף מאחוריו דונגל לתריס. לתאורה בחרו מתג תאורה מרובע.');
            } else out.push(pick(s.buttons === 2 ? `shutter-2light-${c}-rect` : `shutter-light-${c}-rect`));
        }
        return { items: out.filter(Boolean), notes };
    }

    function stepsFor(s) { return STEPS.filter(st => !st.when || st.when(s)); }

    function render() {
        const steps = stepsFor(S);
        const cur = steps.find(st => S[st.key] === '' || S[st.key] === 0);
        const done = steps.indexOf(cur) === -1 ? steps.length : steps.indexOf(cur);
        const progress = `<div class="mt-progress" aria-hidden="true"><span style="width:${Math.round(done / (steps.length || 1) * 100)}%"></span></div>`;
        const back = done > 0 ? '<button type="button" class="link" data-back>→ חזרה</button>' : '';

        if (S.shape === 'unknown') {
            $('#mt').innerHTML = `${progress}<div class="card mt-card">
                <h2>בואו נבדוק יחד</h2>
                <p>צלמו את המתג שיש לכם היום (מקרוב, עם המסגרת) ושלחו לנו בוואטסאפ. נגיד לכם בדיוק איזה דגם מתאים.</p>
                <a class="btn btn-primary btn-block" href="${esc(E.waLink('היי, אני רוצה לבדוק איזה מתג חכם מתאים לי. מצרף תמונה של המתג הקיים:'))}" target="_blank" rel="noopener">שליחת תמונה בוואטסאפ</a>
                <p class="muted" style="margin-top:12px">טיפ: מתג מרובע הוא בערך 8×8 ס"מ. מתג מלבני הוא בערך 12×7.2 ס"מ.</p>
                ${back}</div>`;
            return;
        }

        if (cur) {
            $('#mt').innerHTML = `${progress}<div class="card mt-card">
                <h2 id="mt-q" tabindex="-1">${esc(cur.title)}</h2>
                ${cur.help ? `<p class="muted">${esc(cur.help)}</p>` : ''}
                <div class="mt-opts" role="group" aria-labelledby="mt-q">
                    ${cur.opts.map(([v, label, sub]) => `<button type="button" class="mt-opt" data-k="${esc(cur.key)}" data-v="${esc(v)}"><b>${esc(label)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</button>`).join('')}
                </div>
                ${back}</div>`;
            $('#mt-q').focus({ preventScroll: true });
            return;
        }

        const { items, notes } = recommend(S);
        E.track && E.track('match_result', { goal: S.goal, shape: S.shape, items: items.map(x => x.v.sku).join(',') });
        $('#mt').innerHTML = `${progress}<div class="card mt-card">
            <h2 id="mt-q" tabindex="-1">${items.length > 1 && S.goal !== 'boiler' ? 'זה מה שמתאים לכם:' : items.length > 1 ? 'הדגמים שמתאימים לכם:' : 'זה המתג שמתאים לכם:'}</h2>
            <div class="mt-res">${items.map(({ p, v }) => `
                <div class="mt-item">
                    <img src="${esc(v.image_url || p.image_url || (p.images || [])[0] || '')}" alt="" loading="lazy">
                    <div>
                        <b>${esc(p.name)}</b>
                        <div class="muted">${esc(v.option)} · ${esc(E.money ? E.money(v.price) : '₪' + v.price)}</div>
                        <div class="mt-actions">
                            <button type="button" class="btn btn-primary" data-quick-add="${esc(v.id)}">הוספה לסל</button>
                            <a class="btn" href="${esc(E.productUrl(p.id, v.id))}">לפרטים</a>
                        </div>
                    </div>
                </div>`).join('')}</div>
            ${notes.map(n => `<p class="mt-note">${esc(n)}</p>`).join('')}
            <p class="muted" style="margin-top:14px">רוצים לוודא לפני שמזמינים? <a href="${esc(E.waLink('היי, השאלון המליץ לי על ' + items.map(x => x.p.name + ' (' + x.v.option + ')').join(', ') + '. אפשר לוודא שזה מתאים? מצרף תמונה של המתג הקיים:'))}" target="_blank" rel="noopener">שלחו לנו תמונה של המתג בוואטסאפ</a></p>
            <button type="button" class="link" data-restart>התחלה מחדש</button>
        </div>`;
        $('#mt-q').focus({ preventScroll: true });
    }

    document.addEventListener('click', e => {
        const o = e.target.closest('.mt-opt');
        if (o) {
            const k = o.dataset.k, v = o.dataset.v;
            S[k] = k === 'buttons' ? Number(v) : v;
            render(); window.scrollTo({ top: 0, behavior: 'smooth' });
            return;
        }
        if (e.target.closest('[data-restart]')) { Object.assign(S, { goal: '', shape: '', buttons: 0, color: '', twoWay: '' }); render(); return; }
        if (e.target.closest('[data-back]')) {
            const answered = stepsFor(S).filter(st => S[st.key] !== '' && S[st.key] !== 0);
            const last = answered[answered.length - 1];
            if (S.shape === 'unknown') S.shape = '';
            else if (last) S[last.key] = last.key === 'buttons' ? 0 : '';
            render();
        }
    });

    E.boot('match', async () => {
        document.title = `איזה מתג מתאים לי? | ${E.settings.storeName}`;
        render();
    });
})();
