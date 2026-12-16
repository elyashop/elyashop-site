/* Elyashop ניהול — סטודיו למודעות: מכין פלייר (תמונה) או סרטון קצר מהמוצר, בסגנון הבהיר של "מודעות Elyashop".
   הכול נוצר בדפדפן מתמונות המוצר מהאתר, בלי כלים חיצוניים. ריבוע 1080×1080, מתאים לפיד בפייסבוק ובאינסטגרם. */
(function () {
    'use strict';
    const W = 1080, H = 1080;
    const C = { bg: '#FBF7F0', sand: '#F3E9D8', line: '#EDE4D6', ink: '#24323A', dark: '#1F2B31', muted: '#4A5A62', green: '#2E6B4A', greenD: '#1F4D35', greenS: '#E6F0E9', honey: '#E8A33D', white: '#FFFFFF' };
    const HEAD = "'Rubik', 'Assistant', sans-serif", BODY = "'Assistant', 'Rubik', sans-serif";
    const src = p => !p ? '' : /^https?:\/\//.test(p) ? p : '/' + String(p).replace(/^\//, '');
    const money = v => '₪' + (Math.round(Number(v) * 100) / 100).toLocaleString('he-IL');

    function loadImg(u) {
        return new Promise(res => {
            if (!u) return res(null);
            const im = new Image();
            im.crossOrigin = 'anonymous';
            im.onload = () => res(im); im.onerror = () => res(null);
            im.src = src(u);
        });
    }
    async function fonts() {
        try { await Promise.all(['800 60px Rubik', '700 60px Rubik', '600 40px Assistant', '700 40px Assistant'].map(f => document.fonts.load(f))); } catch (e) { /* ignore */ }
    }
    function rr(x, c, y, w, h, r) {
        x.beginPath(); x.moveTo(c + r, y); x.arcTo(c + w, y, c + w, y + h, r); x.arcTo(c + w, y + h, c, y + h, r);
        x.arcTo(c, y + h, c, y, r); x.arcTo(c, y, c + w, y, r); x.closePath();
    }
    // תמונת המוצר בתוך כרטיס לבן מעוגל. zoom קטן חותך את הלוגו והכתובת שבפינות של תמונות -main
    function photo(x, im, bx, by, bw, bh, zoom) {
        x.save(); rr(x, bx, by, bw, bh, 36); x.fillStyle = C.white; x.fill(); x.clip();
        if (im) {
            const s = Math.max(bw / im.width, bh / im.height) * zoom;
            const w = im.width * s, h = im.height * s;
            x.drawImage(im, bx + (bw - w) / 2, by + (bh - h) / 2, w, h);
        }
        x.restore();
        x.save(); rr(x, bx, by, bw, bh, 36); x.strokeStyle = C.line; x.lineWidth = 3; x.stroke(); x.restore();
    }
    function fit(x, text, font, size, max, weight) {
        let s = size;
        do { x.font = `${weight} ${s}px ${font}`; s -= 2; } while (x.measureText(text).width > max && s > 20);
        return s + 2;
    }
    const pillW = (x, text, size = 34) => { x.font = `700 ${size}px ${BODY}`; return x.measureText(text).width + size * 1.4; };
    function pill(x, text, right, y, bg, fg, size = 34) {
        const w = pillW(x, text, size);
        rr(x, right - w, y, w, 58, 29); x.fillStyle = bg; x.fill();
        x.fillStyle = fg; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, right - w / 2, y + 30);
        return w;
    }
    function band(x, o) {
        x.fillStyle = C.dark; x.fillRect(0, H - 120, W, 120);
        x.direction = 'rtl'; x.textBaseline = 'middle';
        // כפתור "להזמנה באתר"
        x.font = `700 36px ${HEAD}`;
        const bw = x.measureText('להזמנה באתר').width + 60;
        rr(x, 60, H - 92, bw, 64, 32); x.fillStyle = C.honey; x.fill();
        x.fillStyle = C.dark; x.textAlign = 'center'; x.fillText('להזמנה באתר', 60 + bw / 2, H - 59);
        x.textAlign = 'right'; x.fillStyle = C.white; x.font = `700 38px ${HEAD}`; x.fillText('elyashop.net', W - 60, H - 78);
        x.font = `600 28px ${BODY}`; x.fillStyle = '#C9D3D6'; x.fillText(o.shipLine || '', W - 60, H - 38);
    }
    // מה כתוב על המודעה: כותרת בשתי שורות, מחיר, תגיות, ומבצע אם יש
    function parts(o) {
        const p = o.product;
        const price = Number(p.price) || 0;
        const disc = o.discount && o.discount.percent > 0 ? o.discount : null;
        const after = disc ? Math.round(price * (100 - disc.percent)) / 100 : price;
        return { p, price, disc, after, l1: o.line1 || p.name, l2: o.line2 || '', tags: (o.tags || []).slice(0, 3) };
    }

    // ---------- פלייר ----------
    function drawFlyer(x, im, o) {
        const t = parts(o);
        x.fillStyle = C.bg; x.fillRect(0, 0, W, H);
        x.direction = 'rtl'; x.textAlign = 'right'; x.textBaseline = 'alphabetic';
        // כותרת
        x.fillStyle = C.ink; fit(x, t.l1, HEAD, 78, W - 120, 800); x.fillText(t.l1, W - 60, 130);
        if (t.l2) { x.fillStyle = t.disc ? C.honey : C.green; fit(x, t.l2, HEAD, 78, W - 120, 800); x.fillText(t.l2, W - 60, 222); }
        // תמונה
        photo(x, im, 60, 262, 600, 640, 1.32);
        // מחיר ותגיות בצד
        const rx = W - 60;
        let y = 300;
        x.textAlign = 'right';
        if (t.disc) {
            x.fillStyle = C.muted; x.font = `600 34px ${BODY}`; x.fillText(t.p.from ? 'החל מ-' : 'רק', rx, y + 10);
            y += 96; x.fillStyle = C.green; fit(x, money(t.after), HEAD, 92, rx - 700, 800); x.fillText(money(t.after), rx, y);
            y += 52; x.fillStyle = C.muted; x.font = `600 34px ${BODY}`; const was = `במקום ${money(t.price)}`; x.fillText(was, rx, y);
            x.save(); x.strokeStyle = C.muted; x.lineWidth = 3; const mw = x.measureText(was).width;
            x.beginPath(); x.moveTo(rx - mw, y - 11); x.lineTo(rx - x.measureText('במקום ').width, y - 11); x.stroke(); x.restore();
            y -= 10;
        } else {
            x.fillStyle = C.muted; x.font = `600 34px ${BODY}`; x.fillText(t.p.from ? 'החל מ-' : 'רק', rx, y + 10);
            y += 96; x.fillStyle = C.green; x.font = `800 92px ${HEAD}`; x.fillText(money(t.price), rx, y);
        }
        y += 40;
        for (const tag of t.tags) { if (pillW(x, tag, 30) > rx - 690) continue; pill(x, tag, rx, y, C.greenS, C.greenD, 30); x.textAlign = 'right'; x.textBaseline = 'alphabetic'; y += 72; }
        if (t.disc) {
            y += 10;
            rr(x, 700, y, rx - 700, 150, 28); x.fillStyle = C.honey; x.fill();
            x.fillStyle = C.dark; x.textAlign = 'center';
            x.font = `800 52px ${HEAD}`; x.fillText(`${t.disc.percent}% הנחה`, (700 + rx) / 2, y + 62);
            fit(x, `עם הקוד ${t.disc.code}`, BODY, 32, rx - 740, 700); x.fillText(`עם הקוד ${t.disc.code}`, (700 + rx) / 2, y + 116);
        }
        band(x, o);
    }

    // ---------- פלייר לכל האתר: עד 3 מוצרים, כותרת, וקוד ההנחה בגדול ----------
    function drawStoreFlyer(x, ims, o) {
        const t = parts(o);
        x.fillStyle = C.bg; x.fillRect(0, 0, W, H);
        x.direction = 'rtl'; x.textAlign = 'right'; x.textBaseline = 'alphabetic';
        x.fillStyle = C.ink; fit(x, t.l1, HEAD, 82, W - 120, 800); x.fillText(t.l1, W - 60, 130);
        if (t.l2) { x.fillStyle = t.disc ? C.honey : C.green; fit(x, t.l2, HEAD, 82, W - 120, 800); x.fillText(t.l2, W - 60, 226); }
        const ps = o.products.slice(0, 3), n = ps.length || 1, gap = 30, cw = (W - 120 - gap * (n - 1)) / n;
        ps.forEach((p, i) => {
            const bx = W - 60 - cw - i * (cw + gap);
            photo(x, ims[i], bx, 270, cw, n === 1 ? 400 : 330, 1.32);
            x.fillStyle = C.ink; x.textAlign = 'center'; fit(x, p.name, BODY, 34, cw - 10, 700); x.fillText(p.name, bx + cw / 2, (n === 1 ? 670 : 645));
        });
        x.textAlign = 'center';
        if (t.disc) {
            rr(x, 60, 690, W - 120, 160, 32); x.fillStyle = C.honey; x.fill();
            x.fillStyle = C.dark; fit(x, `${t.disc.percent}% הנחה על כל ההזמנה`, HEAD, 64, W - 200, 800); x.fillText(`${t.disc.percent}% הנחה על כל ההזמנה`, W / 2, 762);
            x.font = `700 40px ${BODY}`; x.fillText(`עם הקוד ${t.disc.code}`, W / 2, 822);
        } else {
            x.fillStyle = C.green; x.font = `800 56px ${HEAD}`; x.fillText('תאורה · תריסים · דוד · שבת', W / 2, 790);
        }
        band(x, o);
    }

    async function flyer(o) {
        await fonts();
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        if (o.products) drawStoreFlyer(cv.getContext('2d'), await Promise.all(o.products.map(p => loadImg(p.pic))), o);
        else drawFlyer(cv.getContext('2d'), await loadImg(o.product.pics[0]), o);
        return new Promise(res => cv.toBlob(b => res({ blob: b, url: URL.createObjectURL(b), type: 'image/jpeg', ext: 'jpg' }), 'image/jpeg', 0.92));
    }

    // ---------- סרטון ----------
    // 3 קטעים: המוצר בזום איטי עם השורה הראשונה, תמונה נוספת עם השורה השנייה והתגיות, וסיום עם המחיר וההזמנה. 9 שניות.
    function drawStoreVideoFrame(x, ims, o, t) {
        const p = parts(o), ps = o.products;
        const ease = v => v < 0 ? 0 : v > 1 ? 1 : 1 - Math.pow(1 - v, 3);
        x.fillStyle = C.bg; x.fillRect(0, 0, W, H);
        x.direction = 'rtl'; x.textBaseline = 'alphabetic';
        if (t < 6) {
            const seg = 6 / ps.length, i = Math.min(ps.length - 1, Math.floor(t / seg)), local = t - i * seg;
            photo(x, ims[i], 90, 250, W - 180, 640, 1.3 + local * 0.04);
            const k = ease(local / 0.5); x.globalAlpha = k; x.textAlign = 'right';
            const head = i === 0 ? p.l1 : ps[i].name;
            x.fillStyle = i === 0 ? C.ink : C.green; fit(x, head, HEAD, 84, W - 180, 800); x.fillText(head, W - 90, 120 + (1 - k) * 30);
            if (i === 0 && ps.length) { x.fillStyle = C.muted; fit(x, ps[0].name, BODY, 44, W - 180, 700); x.fillText(ps[0].name, W - 90, 200); }
            x.globalAlpha = 1;
        } else {
            const k = ease((t - 6) / 0.7); x.globalAlpha = k; x.textAlign = 'center';
            x.fillStyle = C.ink; fit(x, p.l1, HEAD, 84, W - 160, 800); x.fillText(p.l1, W / 2, 260);
            if (p.l2) { x.fillStyle = p.disc ? C.honey : C.green; fit(x, p.l2, HEAD, 76, W - 160, 800); x.fillText(p.l2, W / 2, 370); }
            if (p.disc) {
                rr(x, 120, 480, W - 240, 220, 40); x.fillStyle = C.honey; x.fill();
                x.fillStyle = C.dark; fit(x, `${p.disc.percent}% הנחה על כל ההזמנה`, HEAD, 64, W - 300, 800); x.fillText(`${p.disc.percent}% הנחה על כל ההזמנה`, W / 2, 575);
                x.font = `700 46px ${BODY}`; x.fillText(`עם הקוד ${p.disc.code}`, W / 2, 650);
            } else { x.fillStyle = C.green; x.font = `800 60px ${HEAD}`; x.fillText('תאורה · תריסים · דוד · שבת', W / 2, 600); }
            x.globalAlpha = 1;
        }
        band(x, o);
    }
    function drawVideoFrame(x, ims, o, t) {
        if (o.products) return drawStoreVideoFrame(x, ims, o, t);
        const p = parts(o);
        const ease = v => v < 0 ? 0 : v > 1 ? 1 : 1 - Math.pow(1 - v, 3);
        x.fillStyle = C.bg; x.fillRect(0, 0, W, H);
        x.direction = 'rtl'; x.textBaseline = 'alphabetic';
        if (t < 6) {
            const a = t < 3 ? 0 : 1, local = t < 3 ? t : t - 3, im = ims[a] || ims[0];
            const zoom = 1.3 + local * 0.035;
            photo(x, im, 90, 250, W - 180, 640, zoom);
            const k = ease(local / 0.6);
            x.globalAlpha = k; x.textAlign = 'right';
            if (a === 0) { x.fillStyle = C.ink; fit(x, p.l1, HEAD, 84, W - 180, 800); x.fillText(p.l1, W - 90, 120 + (1 - k) * 30); }
            else {
                x.fillStyle = p.disc ? C.honey : C.green; const l = p.l2 || p.p.name; fit(x, l, HEAD, 84, W - 180, 800); x.fillText(l, W - 90, 120 + (1 - k) * 30);
                let right = W - 90;
                const fits = []; let room = W - 180;
                for (const tag of p.tags) { const w = pillW(x, tag) + 16; if (w <= room) { fits.push(tag); room -= w; } }
                fits.forEach((tag, i) => { const kk = ease((local - 0.4 - i * 0.35) / 0.5); if (kk <= 0) return; x.globalAlpha = kk; right -= pill(x, tag, right, 165, C.greenS, C.greenD) + 16; });
            }
            x.globalAlpha = 1;
        } else {
            const local = t - 6, k = ease(local / 0.7);
            x.globalAlpha = k;
            photo(x, ims[0], 340, 140, 400, 400, 1.32);
            x.textAlign = 'center'; x.fillStyle = C.ink; fit(x, p.p.name, HEAD, 64, W - 160, 800); x.fillText(p.p.name, W / 2, 630);
            if (p.disc) {
                x.fillStyle = C.muted; x.font = `600 36px ${BODY}`; x.fillText(`במקום ${money(p.price)}`, W / 2, 690);
                x.fillStyle = C.green; x.font = `800 104px ${HEAD}`; x.fillText(money(p.after), W / 2, 800);
                rr(x, W / 2 - 300, 830, 600, 84, 42); x.fillStyle = C.honey; x.fill();
                x.fillStyle = C.dark; x.font = `800 40px ${HEAD}`; x.fillText(`${p.disc.percent}% הנחה עם הקוד ${p.disc.code}`, W / 2, 886);
            } else {
                x.fillStyle = C.muted; x.font = `600 36px ${BODY}`; x.fillText(p.p.from ? 'החל מ-' : 'רק', W / 2, 690);
                x.fillStyle = C.green; x.font = `800 112px ${HEAD}`; x.fillText(money(p.price), W / 2, 810);
            }
            x.globalAlpha = 1;
        }
        band(x, o);
    }

    function videoType() {
        const ok = t => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t);
        for (const t of ['video/mp4;codecs=avc1.42E01F', 'video/mp4;codecs=avc1', 'video/mp4']) if (ok(t)) return { mime: t, type: 'video/mp4', ext: 'mp4' };
        for (const t of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) if (ok(t)) return { mime: t, type: 'video/webm', ext: 'webm' };
        return null;
    }
    const VIDEO_SECONDS = 9;
    async function video(o, onProgress) {
        const vt = videoType();
        if (!vt) throw new Error('הדפדפן הזה לא יודע להכין סרטון. נסה בכרום במחשב.');
        await fonts();
        const ims = o.products ? await Promise.all(o.products.map(p => loadImg(p.pic))) : (await Promise.all(o.product.pics.slice(0, 2).map(loadImg))).filter(Boolean);
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const x = cv.getContext('2d');
        drawVideoFrame(x, ims, o, 0);
        const stream = cv.captureStream(30);
        const rec = new MediaRecorder(stream, { mimeType: vt.mime, videoBitsPerSecond: 6_000_000 });
        const chunks = [];
        rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
        const done = new Promise(res => { rec.onstop = res; });
        rec.start(250);
        const t0 = performance.now();
        // ציור לפי שעון ולא לפי requestAnimationFrame, כדי שלא ייעצר אם עוברים ללשונית אחרת לרגע
        await new Promise(res => {
            const iv = setInterval(() => {
                const t = (performance.now() - t0) / 1000;
                drawVideoFrame(x, ims, o, Math.min(t, VIDEO_SECONDS));
                if (onProgress) onProgress(Math.min(1, t / VIDEO_SECONDS));
                if (t >= VIDEO_SECONDS) { clearInterval(iv); res(); }
            }, 1000 / 30);
        });
        rec.stop(); stream.getTracks().forEach(tr => tr.stop());
        await done;
        const blob = new Blob(chunks, { type: vt.type });
        // תמונת כיסוי לסרטון: הפריים של הסיום
        drawVideoFrame(x, ims, o, VIDEO_SECONDS);
        const thumb = await new Promise(res => cv.toBlob(res, 'image/jpeg', 0.9));
        return { blob, url: URL.createObjectURL(blob), type: vt.type, ext: vt.ext, thumb };
    }

    window.ElyaAdStudio = { flyer, video, W, H, VIDEO_SECONDS };
})();
