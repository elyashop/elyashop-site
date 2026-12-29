// חיבור ל-Supabase. שני הערכים נמצאים ב-Supabase תחת:
// Project Settings > API (Project URL ו-Publishable key / anon key)
// אלה מפתחות ציבוריים ומותר שיופיעו באתר. לעולם אל תשים כאן service_role / secret key.
window.ELYA_CONFIG = {
    SUPABASE_URL: 'https://quxtwbyniozpnfvfqywg.supabase.co',
    SUPABASE_KEY: 'sb_publishable_xXwCj3_EHpTWKbfex6kc4w_JVqF3I1o'
};

// מערכת הקבלות של החנות פעילה? (דלוקה בהגדרות, והגיע התאריך לפי שעון ישראל)
window.ELYA_OWN_RECEIPTS = s => !!(s && s.ownReceipts) && new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }) >= (s.ownReceiptsFrom || '2027-01-01');
