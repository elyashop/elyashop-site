// Elyashop – קישורי וואטסאפ באפליקציות הניהול נפתחים בחשבון העסקי, לא בוואטסאפ הרגיל.
// אנדרואיד: נפתח ישירות באפליקציית WhatsApp Business (com.whatsapp.w4b). אם היא לא מותקנת, ממשיכים לקישור הרגיל.
// מחשב: נפתח ב-WhatsApp Web (web.whatsapp.com), שמחובר לחשבון העסקי.
// אייפון: אין דרך לבחור אפליקציה מקישור, אז הקישור נשאר כמו שהוא.
// תופס גם קישורים (<a href="https://wa.me/...">) וגם window.open(...) של wa.me.
(function () {
    'use strict';
    const ua = navigator.userAgent;
    const android = /Android/i.test(ua);
    const ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const desktop = !android && !ios && !/Mobi/i.test(ua);
    const isWa = href => /^https?:\/\/(wa\.me|api\.whatsapp\.com)\//i.test(String(href || ''));
    function parts(href) {
        const u = new URL(href);
        const phone = (u.searchParams.get('phone') || u.pathname).replace(/\D/g, '');
        return { phone, text: u.searchParams.get('text') || '' };
    }
    function bizUrl(href) {
        const { phone, text } = parts(href);
        const q = 'send?phone=' + phone + (text ? '&text=' + encodeURIComponent(text) : '');
        if (android) return 'intent://' + q + '#Intent;scheme=whatsapp;package=com.whatsapp.w4b;S.browser_fallback_url=' + encodeURIComponent(href) + ';end';
        if (desktop) return 'https://web.whatsapp.com/' + q;
        return href;
    }
    const nativeOpen = window.open.bind(window);
    function open(href) {
        const url = bizUrl(href);
        if (android) { location.href = url; return null; }
        if (desktop) return nativeOpen(url, 'elyashop-wa'); // אותה לשונית של WhatsApp Web בכל פעם
        return nativeOpen(url, '_blank');
    }
    window.ElyaWaBiz = { android, ios, desktop, bizUrl, open };
    if (ios) return;
    window.open = function (url, target, features) {
        if (isWa(url)) return open(url);
        return nativeOpen(url, target, features);
    };
    // שלב הלכידה: רץ לפני כל קוד אחר, אז שום מאזין לא יכול לעקוף אותו
    document.addEventListener('click', e => {
        const a = e.target.closest && e.target.closest('a[href]');
        if (!a || !isWa(a.href) || e.button !== 0 || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        open(a.href);
    }, true);
})();
