// חישוב גודל החבילה והמשקל לפי הקופסאות שבהזמנה.
// מסדר את הקופסאות בשכבות, בודק הרבה גדלים של תחתית, ובוחר את החבילה הקטנה ביותר שהכול נכנס בה.
(function (g) {
    'use strict';
    // שכבה אחת: שורות של קופסאות על תחתית W×L. מחזיר null אם קופסה לא נכנסת.
    function layers(boxes, W, L) {
        const out = [];
        for (const b of boxes) { // ממוין מהגבוה לנמוך, אז הראשונה בשכבה קובעת את הגובה
            const turns = [[b.a, b.b], [b.b, b.a]].filter(([x, y]) => x <= W + 1e-9 && y <= L + 1e-9);
            if (!turns.length) return null;
            let done = false;
            for (const ly of out) {
                for (const [x, y] of turns) {
                    const row = ly.rows.find(r => r.used + x <= W + 1e-9 && y <= r.depth + 1e-9);
                    if (row) { row.used += x; done = true; break; }
                }
                if (done) break;
                const t = turns.filter(([, y]) => ly.used + y <= L + 1e-9).sort((p, q) => p[1] - q[1])[0];
                if (t) { ly.rows.push({ used: t[0], depth: t[1] }); ly.used += t[1]; done = true; break; }
            }
            if (!done) { const t = turns.sort((p, q) => p[1] - q[1])[0]; out.push({ h: b.c, used: t[1], rows: [{ used: t[0], depth: t[1] }] }); }
        }
        return out.reduce((s, l) => s + l.h, 0);
    }
    // units: [{l,w,h,g,qty}] בס"מ ובגרם. opts: pad ס"מ לכל מידה, tare ק"ג לחומרי אריזה.
    function pack(units, opts) {
        const pad = Number(opts?.pad ?? 2), tare = Number(opts?.tare ?? 0.1);
        const list = [];
        let grams = 0;
        for (const u of units) {
            const q = Math.max(1, Math.round(Number(u.qty) || 1)), d = [u.l, u.w, u.h].map(Number);
            if (d.some(x => !(x > 0)) || !(Number(u.g) > 0)) return null;
            grams += Number(u.g) * q;
            for (let i = 0; i < q; i++) list.push(d);
        }
        if (!list.length || list.length > 200) return null;
        let best = null;
        // הקופסאות שוכבות, או עומדות על הצד (לפעמים זה יוצא קומפקטי יותר)
        for (const up of [0, 1, 2]) {
            const bx = list.map(d => { const s = [...d].sort((x, y) => x - y), c = s[up]; s.splice(up, 1); return { a: s[1], b: s[0], c }; }).sort((x, y) => y.c - x.c || y.a * y.b - x.a * x.b);
            const sides = new Set();
            const uniq = [...new Set(bx.flatMap(b => [b.a, b.b]))].slice(0, 12), max = Math.min(bx.length, 8);
            for (const x of uniq) for (let n = 1; n <= max; n++) { sides.add(+(x * n).toFixed(1)); for (const y of uniq) sides.add(+(x * n + y).toFixed(1)); }
            const cand = [...sides].sort((x, y) => x - y).slice(0, 90);
            for (const W of cand) for (const L of cand) {
                if (L < W) continue;
                const H = layers(bx, W, L);
                if (H == null) continue;
                const vol = (W + pad) * (L + pad) * (H + pad), e = W + L + H;
                // נפח קטן, עם קנס קטן לחבילה ארוכה ודקה
                const v = vol * (1 + 0.15 * (Math.max(W, L, H) / Math.cbrt(vol) - 1));
                if (!best || v < best.v - 1e-6 || (v < best.v + 1e-6 && e < best.e)) best = { v, e, d: [W, L, H] };
            }
        }
        const d = best.d.map(x => Math.ceil(+(x + pad).toFixed(2))).sort((x, y) => y - x);
        return { length: d[0], width: d[1], height: d[2], weight: Math.ceil(+((grams / 1000 + tare) * 10).toFixed(4)) / 10 };
    }
    g.ElyaPack = { pack };
})(typeof window !== 'undefined' ? window : globalThis);
