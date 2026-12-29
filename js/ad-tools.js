/* Elyashop — כלים משותפים למודעות (ניהול + אפליקציית הצ'אטים):
   ElyaAdFile: תמונה או סרטון מהמכשיר, מוכנים להעלאה. ElyaAudience: מי יראה את המודעה ועד מתי היא רצה. */
(function () {
    'use strict';
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const db = () => (window.ELYA_ADMIN || window.ElyaInbox).db;
    const MAX_VIDEO = 50 * 1024 * 1024;
    const blobOf = (cv, q) => new Promise(res => cv.toBlob(res, 'image/jpeg', q));

    // ---------- קובץ מהמכשיר ----------
    async function image(file) {
        const u = URL.createObjectURL(file);
        try {
            const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('לא הצלחתי לפתוח את התמונה. אפשר לנסות JPG או PNG')); i.src = u; });
            const w = im.naturalWidth, h = im.naturalHeight;
            if (Math.min(w, h) < 500) throw new Error('התמונה קטנה מדי למודעה. צריך לפחות 500 פיקסלים בכל צד');
            const k = Math.min(1, 1920 / Math.max(w, h)), cv = document.createElement('canvas');
            cv.width = Math.round(w * k); cv.height = Math.round(h * k);
            const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(im, 0, 0, cv.width, cv.height);
            const blob = await blobOf(cv, 0.92);
            if (!blob) throw new Error('הכנת התמונה נכשלה');
            return { blob, url: URL.createObjectURL(blob), type: 'image/jpeg', ext: 'jpg', own: true };
        } finally { URL.revokeObjectURL(u); }
    }
    async function video(file) {
        if (file.size > MAX_VIDEO) throw new Error(`הסרטון שוקל ${Math.round(file.size / 1048576)} מגה. אפשר עד 50, אז צריך לקצר אותו או לשמור באיכות נמוכה יותר`);
        const mov = file.type === 'video/quicktime' || /\.mov$/i.test(file.name);
        if (!mov && file.type !== 'video/mp4') throw new Error('סרטון צריך להיות MP4 או MOV');
        const url = URL.createObjectURL(file), v = document.createElement('video');
        v.muted = true; v.playsInline = true; v.preload = 'auto';
        const wait = ev => new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error('הדפדפן לא הצליח לפתוח את הסרטון')), 15000);
            v.addEventListener(ev, () => { clearTimeout(t); res(); }, { once: true });
            v.addEventListener('error', () => { clearTimeout(t); rej(new Error('הדפדפן הזה לא מצליח לפתוח את הסרטון. אפשר לשמור אותו כ-MP4 רגיל ולנסות שוב')); }, { once: true });
        });
        try {
            const loaded = wait('loadeddata'); v.src = url; v.load(); await loaded;
            const seek = wait('seeked'); v.currentTime = Math.min(1, (v.duration || 2) / 2); await seek;
            const k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight)), cv = document.createElement('canvas');
            cv.width = Math.round(v.videoWidth * k); cv.height = Math.round(v.videoHeight * k);
            cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
            const thumb = await blobOf(cv, 0.9);
            if (!thumb) throw new Error('לא הצלחתי להכין תמונה מהסרטון');
            return { blob: file, thumb, url, type: mov ? 'video/quicktime' : 'video/mp4', ext: mov ? 'mov' : 'mp4', own: true };
        } catch (e) { URL.revokeObjectURL(url); throw e; }
    }
    window.ElyaAdFile = {
        accept: 'image/*,video/mp4,video/quicktime',
        prepare: f => /^video\//.test(f.type) || /\.(mov|mp4)$/i.test(f.name) ? video(f) : image(f),
        async upload(blob, ext, type) {
            const path = `ads/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
            const st = db().storage.from('product-images');
            const { error } = await st.upload(path, blob, { contentType: type, cacheControl: '31536000' });
            if (error) throw new Error('העלאת הקובץ נכשלה');
            return st.getPublicUrl(path).data.publicUrl;
        },
    };

    // ---------- קהל ותאריך סיום ----------
    let N = null, timer = 0, seq = 0;
    const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const chips = kind => (N[kind] || []).map((x, i) => `<button type="button" data-aud-del="${kind}" data-i="${i}" aria-label="להסיר את ${esc(x.name)}">${esc(x.name)}${x.type === 'region' ? ' (מחוז)' : ''} ✕</button>`).join('')
        || `<span class="muted small">${kind === 'geo' ? 'כל ישראל' : 'כולם, מטא מחפשת לבד'}</span>`;
    const picker = (kind, label, ph) => `<div class="sa-lab">${label}<div class="chips aud-chips" data-aud-chips="${kind}">${chips(kind)}</div>
        <input type="search" data-aud-q="${kind}" placeholder="${ph}" autocomplete="off" aria-label="${ph}"><div class="aud-res" data-aud-res="${kind}"></div></div>`;
    window.ElyaAudience = {
        today,
        // n: האובייקט של הקמפיין החדש. הבחירות נשמרות ישר בתוכו
        html(n) {
            N = n;
            return `<label class="sa-lab">מי יראה?<select data-aud-f="gender"><option value="">נשים וגברים</option><option value="female" ${n.gender === 'female' ? 'selected' : ''}>נשים</option><option value="male" ${n.gender === 'male' ? 'selected' : ''}>גברים</option></select></label>
                ${picker('geo', 'איפה?', 'חיפוש עיר או מחוז')}
                ${picker('interests', 'תחומי עניין', 'חיפוש, למשל: בית חכם')}
                <label class="sa-lab">עד מתי לרוץ? <small>לא חובה. נעצר לבד בסוף היום הזה</small><input type="date" data-aud-f="end" min="${today()}" value="${esc(n.end || '')}"></label>`;
        },
        fields: n => ({ gender: n.gender || '', geo: (n.geo || []).map(g => ({ type: g.type, key: g.key })), interests: n.interests || [], end: n.end || '' }),
        summary: n => [(n.geo || []).length ? n.geo.map(g => g.name).join(', ') : 'כל ישראל', n.gender === 'female' ? 'נשים' : n.gender === 'male' ? 'גברים' : '',
            (n.interests || []).length ? 'מתעניינים ב' + n.interests.map(i => i.name).join(', ') : '', n.end ? 'עד ' + n.end.split('-').reverse().join('.') : ''].filter(Boolean).join(' · '),
    };
    const redraw = kind => { const c = document.querySelector(`[data-aud-chips="${kind}"]`); if (c) c.innerHTML = chips(kind); };
    let found = [];
    async function look(kind, q) {
        const me = ++seq, box = document.querySelector(`[data-aud-res="${kind}"]`);
        if (!box) return;
        if (q.length < 2) { box.innerHTML = ''; return; }
        box.innerHTML = '<span class="muted small">מחפש…</span>';
        let html;
        try {
            const { data, error } = await db().functions.invoke('meta-ads', { body: { action: 'search', type: kind === 'geo' ? 'geo' : 'interest', q } });
            if (error || data?.error) throw new Error();
            if (me !== seq) return;
            found = data.items || [];
            html = found.map((x, i) => `<button type="button" data-aud-add="${kind}" data-i="${i}">${esc(x.name)} <small>${esc(x.sub)}</small></button>`).join('') || '<span class="muted small">לא נמצא</span>';
        } catch { if (me !== seq) return; html = '<span class="muted small">החיפוש נכשל, אפשר לנסות שוב</span>'; }
        const now = document.querySelector(`[data-aud-res="${kind}"]`); if (now) now.innerHTML = html;
    }
    document.addEventListener('input', e => {
        const kind = e.target.dataset?.audQ; if (!kind || !N) return;
        clearTimeout(timer); const q = e.target.value.trim(); timer = setTimeout(() => look(kind, q), 350);
    });
    document.addEventListener('change', e => { const f = e.target.dataset?.audF; if (f && N) N[f] = e.target.value; });
    document.addEventListener('click', e => {
        const b = e.target.closest?.('[data-aud-add],[data-aud-del]'); if (!b || !N) return;
        const kind = b.dataset.audAdd || b.dataset.audDel, i = Number(b.dataset.i), list = N[kind] || (N[kind] = []);
        if (b.dataset.audDel) list.splice(i, 1);
        else {
            const x = found[i]; if (!x) return;
            const same = y => kind === 'geo' ? y.key === x.key && y.type === x.type : y.id === x.id;
            if (!list.some(same)) list.push(x);
            document.querySelector(`[data-aud-res="${kind}"]`).innerHTML = '';
            const q = document.querySelector(`[data-aud-q="${kind}"]`); if (q) q.value = '';
        }
        redraw(kind);
    });
})();
