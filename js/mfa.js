// אימות דו-שלבי (TOTP) לפאנל הניהול ולאפליקציית הצ'אטים
(() => {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    async function factors(db) {
        const { data, error } = await db.auth.mfa.listFactors();
        if (error) throw error;
        return data?.all || [];
    }

    const M = {
        // האם המשתמש צריך להקליד קוד עכשיו
        async needed(db) {
            const { data, error } = await db.auth.mfa.getAuthenticatorAssuranceLevel();
            if (error) return false;
            return data.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
        },
        async active(db) {
            return (await factors(db)).filter(f => f.factor_type === 'totp' && f.status === 'verified');
        },
        // חלון לקוד בן 6 ספרות. מחזיר true אם אומת, false אם המשתמש יצא
        ask(db) {
            return new Promise(resolve => {
                const box = document.createElement('div');
                box.setAttribute('role', 'dialog');
                box.setAttribute('aria-modal', 'true');
                box.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,30,.55);display:flex;align-items:center;justify-content:center;padding:16px';
                box.innerHTML = `
                    <form style="background:#fff;color:#1c2830;border-radius:16px;padding:24px;max-width:340px;width:100%;display:grid;gap:12px;text-align:center;font-family:inherit">
                        <div style="font-size:36px">🔐</div>
                        <h2 style="margin:0;font-size:20px">אימות דו-שלבי</h2>
                        <p style="margin:0;color:#5b6b75;font-size:14px">הקלידו את הקוד בן 6 הספרות מאפליקציית האימות</p>
                        <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required dir="ltr"
                            aria-label="קוד אימות" style="font-size:28px;letter-spacing:8px;text-align:center;padding:10px;border:1px solid #ccd5da;border-radius:10px">
                        <p data-err style="margin:0;color:#c0392b;font-size:14px;min-height:1em"></p>
                        <button type="submit" style="padding:12px;border:0;border-radius:10px;background:#1f6f8b;color:#fff;font-size:16px;cursor:pointer">אישור</button>
                        <button type="button" data-out style="padding:8px;border:0;background:none;color:#5b6b75;cursor:pointer">יציאה</button>
                    </form>`;
                document.body.appendChild(box);
                const form = box.querySelector('form'), input = form.code, err = box.querySelector('[data-err]');
                setTimeout(() => input.focus(), 50);
                box.querySelector('[data-out]').addEventListener('click', async () => {
                    await db.auth.signOut(); box.remove(); resolve(false);
                });
                form.addEventListener('submit', async e => {
                    e.preventDefault();
                    const btn = e.submitter; btn.disabled = true; err.textContent = '';
                    try {
                        const f = (await M.active(db))[0];
                        if (!f) throw new Error('לא נמצא אמצעי אימות');
                        const { error } = await db.auth.mfa.challengeAndVerify({ factorId: f.id, code: input.value.trim() });
                        if (error) throw error;
                        box.remove(); resolve(true);
                    } catch (e2) {
                        err.textContent = 'הקוד שגוי או שפג תוקפו. נסו שוב.';
                        input.select();
                    } finally { btn.disabled = false; }
                });
            });
        },
        // הפעלה: מחזיר { id, qr, secret }
        async enroll(db) {
            for (const f of await factors(db)) if (f.status !== 'verified') await db.auth.mfa.unenroll({ factorId: f.id });
            const { data, error } = await db.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Elyashop ' + new Date().toISOString().slice(0, 16), issuer: 'Elyashop' });
            if (error) throw error;
            return { id: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
        },
        async confirm(db, factorId, code) {
            const { error } = await db.auth.mfa.challengeAndVerify({ factorId, code });
            if (error) throw error;
        },
        async disable(db) {
            for (const f of await factors(db)) {
                const { error } = await db.auth.mfa.unenroll({ factorId: f.id });
                if (error) throw error;
            }
            await db.auth.refreshSession();
        },
        esc
    };
    window.ElyaMFA = M;
})();
