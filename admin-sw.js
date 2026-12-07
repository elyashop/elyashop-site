/* הוחלף ב-inbox-sw.js. נשאר רק כדי להסיר את עצמו ממכשירים שרשמו אותו. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.registration.unregister()));
