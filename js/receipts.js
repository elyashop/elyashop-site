/* Elyashop — קבלות של החנות: הגדרות, רשימה, ביטול וייצוא. ההפקה עצמה נעשית בשרת (pay > issue_receipt) */
(function () {
    'use strict';
    const A = window.ELYA_ADMIN;
    if (!A) return;
    const { db, $, esc, toast, fail, busy } = A;
    const VIA = { sumit: 'אשראי באתר', max: 'אשראי באתר (MAX)', card_phone: 'אשראי בטלפון', bit: 'ביט', paybox: 'פייבוקס', transfer: 'העברה בנקאית', cash: 'מזומן' };
    const money = n => '₪' + (Math.round(Number(n || 0) * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 });
    const day = d => new Date(d).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' });
    let list = [], priv = {}, set = {};

    async function load() {
        const [r, c] = await Promise.all([
            db.from('receipts').select('*').order('number', { ascending: false }).limit(5000),
            db.from('site_config').select('key,value').in('key', ['settings', 'receipts_private'])
        ]);
        if (r.error) return fail(r.error, 'טעינת הקבלות');
        if (c.error) return fail(c.error, 'טעינת הגדרות הקבלות');
        list = r.data || [];
        for (const x of c.data || []) { if (x.key === 'settings') set = x.value || {}; else priv = x.value || {}; }
        render();
    }
    const call = async (fn, body) => {
        const { data, error } = await db.functions.invoke(fn, { body });
        if (!error && data && !data.error) return data;
        let m = data && data.error;
        if (!m && error && error.context && error.context.json) { try { m = (await error.context.json()).error; } catch (_) { /* ignore */ } }
        toast(m || 'הפעולה נכשלה', true);
        return null;
    };
    const emailOk = () => !!(set.receiptEmail && window.ELYA_OWN_RECEIPTS(set));
    const letter = () => `לכבוד\nפקיד השומה\n\nהנדון: הודעה על משלוח מסמכים ממוחשבים\n\nשם: ${priv.issuerName || '________'}\nמספר עוסק: ${priv.businessId || '________'}\nכתובת: ${priv.address || '________'}\n\nבהתאם לסעיף 18ב להוראות מס הכנסה (ניהול פנקסי חשבונות), התשל"ג-1973, אני מודיע כי בכוונתי לשלוח ללקוחותיי קבלות כמסמכים ממוחשבים, חתומים בחתימה אלקטרונית.\n\nתאריך: ________\nחתימה: ________`;
    function render() {
        const active = window.ELYA_OWN_RECEIPTS(set);
        $('#rc-state').textContent = active ? '✅ פעיל. הקבלות יוצאות מכאן' : set.ownReceipts ? `🕒 יתחיל לבד ב-${day(set.ownReceiptsFrom)}` : '⏸ כבוי. הקבלות יוצאות מ-SUMIT';
        const sum = list.filter(x => !x.cancelled_at).reduce((a, x) => a + Number(x.amount), 0);
        const chk = (id, on, t) => `<label class="wide" style="flex-direction:row;align-items:center;gap:.5rem"><input id="${id}" type="checkbox" style="width:auto;flex:none" ${on ? 'checked' : ''}> ${t}</label>`;
        $('#rc-body').innerHTML = `
            <form id="rc-form" class="grid-form">
                <h3 class="wide form-sec">1. פרטי העוסק</h3>
                <label>שם העוסק (כמו במע"מ)<input id="rc-name" maxlength="100" value="${esc(priv.issuerName || '')}"></label>
                <label>מספר עוסק<input id="rc-id" dir="ltr" maxlength="12" value="${esc(priv.businessId || '')}"></label>
                <label>כתובת העסק<input id="rc-addr" maxlength="150" value="${esc(priv.address || '')}"></label>
                <label>מספר הקבלה הראשונה<input id="rc-start" type="number" min="1" step="1" value="${esc(priv.startNumber || 41207)}" ${list.length ? 'disabled title="כבר יצאו קבלות, אי אפשר לשנות"' : ''}></label>
                <p class="wide muted small">הפרטים מופיעים רק על הקבלה, לא באתר.</p>
                <h3 class="wide form-sec">2. הפעלה</h3>
                ${chk('rc-cpa', priv.cpaApproved, 'בדקתי מול רשות המסים או יועץ מס שמותר לי להשתמש במערכת הזו')}
                <label>מתחיל בתאריך<input id="rc-from" type="date" value="${esc(set.ownReceiptsFrom || '2027-01-01')}"></label>
                ${chk('rc-on', set.ownReceipts, '<b>להפיק קבלות מהמערכת של החנות</b>')}
                <p class="wide muted small">ביום המעבר צריך גם לסמן ב-SUMIT, בהגדרות מודול סליקת אשראי, "הפקת מסמכי טיוטה בלבד". אחרת על תשלום באשראי ייצאו שתי קבלות.</p>
                <h3 class="wide form-sec">3. שליחה במייל (לא חובה)</h3>
                <p class="wide muted small">בלי זה הקבלה מודפסת ונכנסת לחבילה. במייל היא יוצאת רק ללקוח שאישר בקופה, על תשלום באשראי או בהעברה.</p>
                <div class="wide order-actions">
                    ${priv.signCreatedAt ? `<span>✅ חתימה דיגיטלית נוצרה ב-${day(priv.signCreatedAt)}</span><button type="button" class="btn small" id="rc-preview">קבלה לדוגמה</button>` : '<button type="button" class="btn small" id="rc-key">יצירת חתימה דיגיטלית</button>'}
                    <button type="button" class="btn small" id="rc-letter">העתקת מכתב לפקיד השומה</button>
                </div>
                <label>תאריך שליחת המכתב בדואר רשום<input id="rc-letterdate" type="date" value="${esc(priv.letterDate || '')}"></label>
                ${chk('rc-bit', priv.emailBit, 'בדקתי מול רשות המסים או יועץ מס שמותר לשלוח במייל גם על ביט ופייבוקס')}
                ${chk('rc-mail', set.receiptEmail, '<b>לשלוח קבלות חתומות במייל</b>')}
                <button class="btn primary" type="submit" id="rc-save">שמירה</button>
            </form>
            <div class="card-head" style="margin-top:1rem"><h3 style="margin:0">${list.length ? `${list.length} קבלות · ${money(sum)}` : 'עוד לא יצאו קבלות'}</h3>${list.length ? '<button type="button" class="btn small" id="rc-csv">ייצוא לאקסל</button>' : ''}</div>
            ${list.map(x => `<div class="small" style="padding:.5rem 0;border-top:1px solid #eee${x.cancelled_at ? ';opacity:.6' : ''}">
                <b>${x.number}</b> · ${esc(day(x.issued_at))} · ${esc(x.customer_name)} · ${esc(x.order_number)} · <b>${money(x.amount)}</b> · ${esc(VIA[x.via] || x.via)}
                ${x.cancelled_at ? ` · <b style="color:#c53030">בוטלה</b> (${esc(x.cancel_reason)})` : ''}${x.emailed_at ? ` · ✉️ נשלחה ${esc(day(x.emailed_at))}` : ''}
                · <a href="receipt?n=${x.number}" target="_blank" rel="noopener">${x.printed_at || x.emailed_at ? 'צפייה' : 'הדפסה'}</a>
                ${!x.cancelled_at && !x.emailed_at && emailOk() ? ` · <button type="button" class="link" data-rc-mail="${x.number}">שליחה במייל</button>` : ''}
                ${x.cancelled_at ? '' : ` · <button type="button" class="link" data-rc-cancel="${x.number}">ביטול</button>`}</div>`).join('')}`;
    }
    async function save(btn) {
        const p = { ...priv, issuerName: $('#rc-name').value.trim(), businessId: $('#rc-id').value.replace(/\D/g, ''), address: $('#rc-addr').value.trim(),
            cpaApproved: $('#rc-cpa').checked, letterDate: $('#rc-letterdate').value, emailBit: $('#rc-bit').checked };
        if (!list.length) p.startNumber = Math.max(1, parseInt($('#rc-start').value, 10) || 41207);
        const on = $('#rc-on').checked, mail = $('#rc-mail').checked, from = $('#rc-from').value || '2027-01-01';
        if (on && (!p.issuerName || !p.businessId)) return toast('כדי להדליק צריך שם ומספר עוסק', true);
        if (on && !p.cpaApproved) return toast('כדי להדליק צריך לסמן שבדקת מול רשות המסים או יועץ מס', true);
        if (mail && !on) return toast('קודם מדליקים את הקבלות של החנות', true);
        if (mail && !p.signCreatedAt) return toast('כדי לשלוח במייל צריך קודם ליצור חתימה דיגיטלית', true);
        if (mail && (!p.letterDate || p.letterDate > new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }))) return toast('כדי לשלוח במייל צריך למלא מתי נשלח המכתב לפקיד השומה', true);
        if (on && !set.ownReceipts && !confirm(`מ-${day(from)} הקבלות ייצאו מהמערכת של החנות ולא מ-SUMIT. להמשיך?`)) return;
        await busy(btn, async () => {
            const a = await db.from('site_config').update({ value: p, updated_at: new Date().toISOString() }).eq('key', 'receipts_private');
            if (a.error) return fail(a.error, 'שמירת פרטי הקבלות');
            // קוראים שוב כדי לא לדרוס הגדרות אחרות
            const { data, error } = await db.from('site_config').select('value').eq('key', 'settings').single();
            if (error) return fail(error, 'שמירת ההגדרות');
            const ch = { ownReceipts: on, ownReceiptsFrom: from, receiptEmail: mail };
            const b = await db.from('site_config').update({ value: { ...data.value, ...ch }, updated_at: new Date().toISOString() }).eq('key', 'settings');
            if (b.error) return fail(b.error, 'שמירת ההגדרות');
            const st = A.state();
            if (st.settings) Object.assign(st.settings, ch);
            toast('נשמר');
            await load();
        });
    }
    async function loadMax() {
        const d = await call('pay-max', { action: 'status' });
        if (!d) return;
        $('#mx-state').textContent = d.configured ? '🔑 המפתחות הוזנו. לא מחובר לקופה' : '⏸ מוכן, מחכה לחשבון MAX';
        $('#mx-body').innerHTML = `
            <p class="muted small">החיבור מוכן בצד ולא נוגע בקופה. לקוחות ממשיכים לשלם דרך SUMIT ו-Upay.</p>
            <ol class="small" style="padding-inline-start:1.2rem;line-height:1.7">
                <li>נרשמים ל-MAX ומקבלים מסוף ב-Hyp.</li>
                <li>ב-Hyp, בהגדרות "דף תשלום ו-API": מדביקים את הכתובת הזו גם בדף הצלחה וגם בדף שגיאה, ומדליקים "אימות על ידי חתימה בעמודי התשלום".<br><code dir="ltr" style="word-break:break-all">${esc(d.returnUrl)}</code> <button type="button" class="btn small" id="mx-copy">העתקה</button></li>
                <li>ב-Supabase, תחת Edge Functions ואז Secrets, מוסיפים <code>MAX_MASOF</code> (מספר מסוף), <code>MAX_KEY</code> (מפתח API) ו-<code>MAX_PASSP</code> (סיסמת API).</li>
                <li>עושים תשלום ניסיון של 1 ₪.</li>
            </ol>
            <button type="button" class="btn" id="mx-test" ${d.configured ? '' : 'disabled'}>תשלום ניסיון של 1 ₪</button>`;
        $('#mx-copy').onclick = async () => { await navigator.clipboard.writeText(d.returnUrl); toast('הועתק'); };
        $('#mx-test').onclick = e => busy(e.currentTarget, async () => { const r = await call('pay-max', { action: 'test' }); if (r) location.href = r.url; });
    }
    function csv() {
        const q = v => `"${String(v ?? '').replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
        const rows = [['מספר', 'תאריך', 'לקוח', 'הזמנה', 'סכום', 'אמצעי תשלום', 'בוטלה', 'סיבת ביטול'],
            ...[...list].reverse().map(x => [x.number, day(x.issued_at), x.customer_name, x.order_number, x.amount, VIA[x.via] || x.via, x.cancelled_at ? day(x.cancelled_at) : '', x.cancel_reason])];
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
        a.download = 'receipts.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    document.addEventListener('submit', e => { if (e.target.id === 'rc-form') { e.preventDefault(); save($('#rc-save')); } });
    document.addEventListener('click', async e => {
        if (e.target.closest('#rc-csv')) return csv();
        if (e.target.closest('#rc-letter')) { await navigator.clipboard.writeText(letter()); toast('המכתב הועתק. מדפיסים, חותמים ושולחים בדואר רשום'); return; }
        const kb = e.target.closest('#rc-key');
        if (kb) return busy(kb, async () => { if (await call('receipt-mail', { action: 'create_key' })) { toast('החתימה נוצרה'); await load(); } });
        const pb = e.target.closest('#rc-preview');
        if (pb) return busy(pb, async () => {
            const d = await call('receipt-mail', { action: 'preview' });
            if (!d) return;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(d.pdf), c => c.charCodeAt(0))], { type: 'application/pdf' }));
            a.download = 'receipt-sample.pdf'; a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        });
        const mb = e.target.closest('[data-rc-mail]');
        if (mb) {
            if (!confirm('הלקוח אישר בכתב (וואטסאפ או מייל) לקבל את הקבלה במייל?')) return;
            return busy(mb, async () => { const d = await call('receipt-mail', { action: 'send', number: Number(mb.dataset.rcMail), consent: true }); if (d) { toast('נשלחה אל ' + d.email); await load(); } });
        }
        const b = e.target.closest('[data-rc-cancel]');
        if (!b) return;
        const x = list.find(r => String(r.number) === b.dataset.rcCancel);
        const note = ['sumit', 'max'].includes(x.via) ? 'ההזמנה תישאר משולמת, ותוכל להפיק לה קבלה חדשה.' : 'ההזמנה תחזור ל"לא שולם".';
        const why = prompt((x.emailed_at ? 'הקבלה כבר נשלחה ללקוח במייל, צריך להודיע לו על הביטול.\n' : '') + `ביטול קבלה ${x.number} (${money(x.amount)}).\nהמספר נשאר ברשימה כמבוטל. ${note}\nמה הסיבה?`);
        if (!why || !why.trim()) return;
        const { error } = await db.rpc('receipt_cancel', { p_number: x.number, p_reason: why.trim() });
        if (error) return fail(error, 'ביטול הקבלה');
        toast('הקבלה בוטלה');
        load();
    });
    document.addEventListener('elya:tab', e => { if (e.detail === 'settings') { load(); if (!$('#mx-body').innerHTML) loadMax(); } });
    const back = new URLSearchParams(location.search).get('max');
    if (back) document.addEventListener('elya:ready', () => toast(back === 'ok' ? '✅ תשלום הניסיון ב-MAX עבר ואומת' : 'תשלום הניסיון ב-MAX לא אושר', back !== 'ok'));
})();
