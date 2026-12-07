-- התראות לטלפון (Web Push) לאפליקציית הניהול. הוחל ישירות על הפרויקט ב-7.12.2026.
-- טבלה: push_subscriptions (מכשיר לכל שורה, prefs לכל סוג התראה).
-- סודות ב-vault: push_vapid_private, push_vapid_public, push_key (לא נשמרים כאן).
-- public._push(kind, title, body, url, tag) קוראת לפונקציית push-send.
-- טריגרים: orders_push (הזמנה חדשה / תשלום התקבל), wa_messages_push (הודעה נכנסת), wa_conversations_push (הבוט העביר שיחה).

-- צ'אט באתר: wa_conversations.contact_phone (טלפון שהלקוח השאיר), ו-admin_web_reply(p_phone, p_text) לתשובת בעל החנות בצ'אט באתר.

-- סל שלא הושלם: wa_conversations.cart_at / cart_reminded_at, טריגר wa_messages_cart, public._cart_reminders() (pg_cron כל שעה, דקה 17).
-- סיכום שבועי: פונקציית weekly-report, public._weekly_report() (pg_cron ראשון 06:43 UTC). מיילים דרך public._send_email().
