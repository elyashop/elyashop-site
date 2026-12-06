-- =====================================================================
-- Elyashop — מחירי מבצע, גלריית תמונות ו-4 מוצרים חדשים
-- להריץ פעם אחת. בטוח להריץ שוב.
-- =====================================================================

-- ---------- מחיר לפני מבצע (מוצג מחוק באתר) ----------
alter table public.product_variants add column if not exists compare_at_price numeric(10,2);
do $$ begin
  alter table public.product_variants add constraint variants_compare_at_chk
    check (compare_at_price is null or compare_at_price > 0);
exception when duplicate_object then null; end $$;

-- ---------- גלריית תמונות למוצר ----------
alter table public.products add column if not exists images jsonb not null default '[]'::jsonb;

-- ---------- מבצע: מתג לתריס + 2 תאורות, 160 במקום 180 ----------
update public.product_variants set compare_at_price = 180
  where sku in ('SH2L-W-RECT', 'SH2L-B-RECT');

-- ---------- מוצרים חדשים ----------
insert into public.products (id, name, description, color, category, group_id, sort_order, features, specs) values
  ('shutter-dongle', 'דונגל לתריס חכם עם שלט',
   'הופך תריס חשמלי קיים לחכם בלי להחליף את המתג: שליטה מהטלפון, תזמונים, ושלט רחוק בחבילה.',
   null, 'shutters', 'shutter-dongle', 6,
   '["שליטה בתריס מהטלפון","שלט רחוק כלול","תזמונים לפתיחה וסגירה","לא צריך להחליף את המתג הקיים"]',
   '[["חיבור","Wi-Fi"],["בחבילה","דונגל + שלט"]]'),
  ('socket-light-white', 'שקע חכם + תאורה, לבן',
   'שקע חשמל חכם ומתג תאורה חכם במסגרת אחת. שליטה מהטלפון בשקע ובאור, ותזמונים לשבת.',
   'לבן', 'boiler', 'socket-light', 8,
   '["שקע ומתג תאורה באותה מסגרת","שליטה מהטלפון","תזמונים לשבת ולחג"]',
   '[["חיבור","Wi-Fi"],["מידות","[לפי הספק]"]]'),
  ('socket-light-black', 'שקע חכם + תאורה, שחור',
   'שקע חשמל חכם ומתג תאורה חכם במסגרת אחת, בזכוכית שחורה. שליטה מהטלפון בשקע ובאור, ותזמונים לשבת.',
   'שחור', 'boiler', 'socket-light', 9,
   '["שקע ומתג תאורה באותה מסגרת","שליטה מהטלפון","תזמונים לשבת ולחג"]',
   '[["חיבור","Wi-Fi"],["מידות","[לפי הספק]"]]'),
  ('sensor-door', 'חיישן לדלת ולחלון',
   'מקבלים התראה לטלפון כשדלת או חלון נפתחים, ויכולים להדליק אור אוטומטית כשנכנסים הביתה.',
   null, 'shabbat', 'sensor-door', 13,
   '["התראה לטלפון בפתיחה","הדלקת אור אוטומטית בכניסה","מדביקים, בלי חיווט"]',
   '[["חיבור","Wi-Fi"],["התקנה","הדבקה"]]')
on conflict (id) do nothing;

insert into public.product_variants (product_id, option, price, sku, sort_order) values
  ('shutter-dongle', 'דגם סטנדרטי', 80, 'SH-DONGLE', 0),
  ('socket-light-white', 'דגם סטנדרטי', 180, 'SOCKET-LIGHT-W', 0),
  ('socket-light-black', 'דגם סטנדרטי', 180, 'SOCKET-LIGHT-B', 0),
  ('sensor-door', 'דגם סטנדרטי', 40, 'SENSOR-DOOR', 0)
on conflict (sku) do nothing;

-- הזזת המוצרים הקיימים כך שהחדשים ישתלבו בסדר הגיוני
update public.products set sort_order = 7  where id = 'boiler';
update public.products set sort_order = 10 where id = 'smart-plug-shabbat';
update public.products set sort_order = 11 where id = 'ir-remote';
update public.products set sort_order = 12 where id = 'sensor-temp-humidity';
update public.products set sort_order = 14 where id = 'sensor-smoke';
