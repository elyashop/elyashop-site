// Elyashop – קישורי וואטסאפ באפליקציות הניהול נפתחים ב-WhatsApp Business.
// באנדרואיד: כל קישור https://wa.me/... נפתח ישירות באפליקציית WhatsApp Business (com.whatsapp.w4b).
// אם היא לא מותקנת, הדפדפן ממשיך לקישור הרגיל. באייפון ובמחשב אי אפשר לבחור אפליקציה מקישור, אז הקישור נשאר כמו שהוא.
(function () {
    'use strict';
    const android = /Android/i.test(navigator.userAgent);
    function bizUrl(href) {
        const u = new URL(href);
        const phone = u.pathname.replace(/\D/g, '');
        const text = u.searchParams.get('text') || '';
        const q = 'send?phone=' + phone + (text ? '&text=' + encodeURIComponent(text) : '');
        return 'intent://' + q + '#Intent;scheme=whatsapp;package=com.whatsapp.w4b;S.browser_fallback_url=' + encodeURIComponent(href) + ';end';
    }
    window.ElyaWaBiz = { android, bizUrl };
    if (!android) return;
    document.addEventListener('click', e => {
        const a = e.target.closest && e.target.closest('a[href^="https://wa.me/"]');
        if (!a || e.defaultPrevented && !a.dataset.send) return;
        e.preventDefault();
        location.href = bizUrl(a.href);
    });
})();
