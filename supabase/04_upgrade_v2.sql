-- =====================================================================
-- Elyashop — שדרוג לעיצוב החדש (גרסה 2)
-- להריץ פעם אחת, אחרי setup_all.sql. בטוח להריץ שוב.
-- =====================================================================

-- ---------- שדות חדשים למוצרים ----------
alter table public.products add column if not exists category text not null default 'other';
alter table public.products add column if not exists group_id text;
alter table public.products add column if not exists featured boolean not null default false;
alter table public.products add column if not exists badge text;
alter table public.products add column if not exists features jsonb not null default '[]'::jsonb;
alter table public.products add column if not exists specs jsonb not null default '[]'::jsonb;

-- ---------- שדות חדשים להזמנות ----------
alter table public.orders add column if not exists email text;
alter table public.orders add column if not exists delivery text not null default 'delivery';
alter table public.orders add column if not exists city text;
alter table public.orders add column if not exists street text;
do $$ begin
  alter table public.orders add constraint orders_delivery_chk check (delivery in ('delivery','pickup'));
exception when duplicate_object then null; end $$;

-- ---------- תמונות חדשות (נמצאות באתר עצמו, בתיקייה images/products) ----------
update public.product_variants set image_url = 'images/products/' || sku || '.jpg'
  where sku is not null and sku not like 'SW-W-SQ-%';
update public.product_variants set image_url = 'images/products/SW-W-SQ.jpg'
  where sku like 'SW-W-SQ-%';
update public.products p set image_url = (
  select v.image_url from public.product_variants v where v.product_id = p.id order by v.sort_order limit 1);

-- ---------- קטגוריות, קבוצות צבע, שמות ותיאורים ----------
update public.products set category='lighting', group_id='switch-rect', featured=true, sort_order=0,
  name='מתג תאורה חכם לבן, מלבן 120×72',
  description='מתג מגע מזכוכית, שליטה מהטלפון ותזמונים לשבת. נכנס לקופסת חשמל רגילה 120×72.',
  features='["עובד בלי קו אפס, על החיווט הקיים","שליטה מכל מקום דרך Smart Life או Tuya","תזמונים אוטומטיים לשבת ולחג","עובד גם כמתג מגע רגיל, בלי טלפון"]',
  specs='[["מידות","120×72 מ\"מ"],["חיבור","Wi-Fi"],["עומס מרבי","[לפי הספק]"]]'
  where id='switch-light-white-rect';
update public.products set category='lighting', group_id='switch-rect', featured=true, sort_order=1,
  name='מתג תאורה חכם שחור, מלבן 120×72',
  description='מתג מגע מזכוכית שחורה, שליטה מהטלפון ותזמונים לשבת. נכנס לקופסת חשמל רגילה 120×72.',
  features='["עובד בלי קו אפס, על החיווט הקיים","שליטה מכל מקום דרך Smart Life או Tuya","תזמונים אוטומטיים לשבת ולחג","עובד גם כמתג מגע רגיל, בלי טלפון"]',
  specs='[["מידות","120×72 מ\"מ"],["חיבור","Wi-Fi"],["עומס מרבי","[לפי הספק]"]]'
  where id='switch-light-black-rect';
update public.products set category='lighting', group_id='switch-square', sort_order=2,
  name='מתג תאורה חכם לבן, ריבוע',
  description='מתג מגע ריבועי מזכוכית לבנה, לקופסה עגולה. שליטה מהטלפון ותזמונים לשבת.',
  features='["עובד בלי קו אפס","שליטה מהטלפון","תזמונים לשבת ולחג"]',
  specs='[["צורה","ריבוע"],["חיבור","Wi-Fi"]]'
  where id='switch-light-white-square';
update public.products set category='lighting', group_id='rf-toggle', sort_order=3,
  name='מתג מתחלף אלחוטי RF',
  description='מתג אלחוטי שמדביקים על הקיר, בלי חוטים. שולט במתגים החכמים מכל מקום בחדר.',
  features='["בלי חיווט, מדביקים על הקיר","שולט במתגים החכמים בבית","עובד על סוללה"]',
  specs='[["חיבור","RF"],["התקנה","הדבקה"]]'
  where id='rf-toggle';
update public.products set category='shutters', group_id='shutter', featured=true, sort_order=4,
  name='מתג חכם לתריס חשמלי, לבן',
  description='שליטה בתריס מהטלפון, תזמון פתיחה וסגירה, ואפשרות לשלב לחצני תאורה באותו מתג.',
  features='["פתיחה וסגירה מהטלפון","תזמונים לפי שעה","אפשר לשלב לחצן תאורה אחד או שניים","בלי קו אפס"]',
  specs='[["מידות","120×72 מ\"מ"],["חיבור","Wi-Fi"]]'
  where id='shutter-white-rect';
update public.products set category='shutters', group_id='shutter', sort_order=5,
  name='מתג חכם לתריס חשמלי, שחור',
  description='שליטה בתריס מהטלפון, תזמון פתיחה וסגירה, ואפשרות לשלב לחצני תאורה באותו מתג.',
  features='["פתיחה וסגירה מהטלפון","תזמונים לפי שעה","אפשר לשלב לחצן תאורה אחד או שניים","בלי קו אפס"]',
  specs='[["מידות","120×72 מ\"מ"],["חיבור","Wi-Fi"]]'
  where id='shutter-black-rect';
update public.products set category='boiler', group_id='boiler', featured=true, sort_order=6,
  name='מתג חכם לדוד חשמלי',
  description='מדליקים את הדוד מהטלפון, עם טיימר ותזמונים קבועים. לא שוכחים יותר את הדוד דולק.',
  features='["הדלקה וכיבוי מהטלפון","טיימר של 30 עד 120 דקות","תזמונים קבועים, גם לשבת"]',
  specs='[["חיבור","Wi-Fi"],["עומס מרבי","[לפי הספק]"]]'
  where id='boiler';
update public.products set category='shabbat', group_id='smart-plug-shabbat', featured=true, sort_order=7,
  name='שעון שבת חכם (שקע Wi-Fi)',
  description='שקע חכם שמחליף את שעון השבת המכני: תזמונים לפי זמני כניסת השבת, ושליטה מהטלפון בחול.',
  features='["תזמונים לפי זמני השבת והחג","שליטה מהטלפון בימי חול","מתאים לשקע ישראלי"]',
  specs='[["חיבור","Wi-Fi"],["שקע","ישראלי"]]'
  where id='smart-plug-shabbat';
update public.products set category='shabbat', group_id='ir-remote', sort_order=8,
  name='שלט חכם למזגן (IR)',
  description='הופך כל מזגן עם שלט למזגן חכם: הפעלה מהטלפון, תזמונים, ושליטה גם בטלוויזיה.',
  features='["עובד עם כל מזגן שיש לו שלט","הדלקה לפני שמגיעים הביתה","תזמונים לשבת"]',
  specs='[["חיבור","Wi-Fi + IR"]]'
  where id='ir-remote';
update public.products set category='shabbat', group_id='sensor-temp-humidity', sort_order=9,
  name='חיישן טמפרטורה ולחות עם תצוגה',
  description='מציג טמפרטורה ולחות בחדר, ושולח את הנתונים לאפליקציה. אפשר להפעיל מזגן אוטומטית לפי הטמפרטורה.',
  features='["תצוגה ברורה","היסטוריה באפליקציה","הפעלה אוטומטית של מכשירים"]',
  specs='[["חיבור","Wi-Fi"]]'
  where id='sensor-temp-humidity';
update public.products set category='shabbat', group_id='sensor-smoke', sort_order=10,
  name='גלאי עשן חכם',
  description='גלאי עשן עם צפצוף חזק והתראה לטלפון, גם כשאתם לא בבית.',
  features='["התראה לטלפון","צפצוף חזק","על סוללה, בלי חיווט"]',
  specs='[["חיבור","Wi-Fi"]]'
  where id='sensor-smoke';
update public.products set group_id = id where group_id is null;

-- ---------- הגדרות ותוכן חדשים (מתמזגים עם הקיימים) ----------
update public.site_config set value = value || '{
  "deliveryTime":"[זמן אספקה]",
  "pickupEnabled":false,
  "pickupAddress":"[כתובת נקודת האיסוף]",
  "warranty":"[משך האחריות]",
  "returnDays":14,
  "businessName":"[שם העסק]",
  "businessId":"[מספר עוסק]",
  "businessAddress":"[כתובת העסק]",
  "email":"elyashop.service@gmail.com",
  "hours":"א׳–ה׳ 9:00–18:00"
}'::jsonb where key='settings';

insert into public.site_config (key, value) values ('content', '{}'::jsonb) on conflict (key) do nothing;
update public.site_config set value = '{
  "announcement":"משלוח חינם בהזמנה מעל ₪250 · תמיכה בעברית בוואטסאפ",
  "heroBadge":"בית חכם בלי שיפוץ",
  "heroTitle":"הבית שלכם, חכם יותר.",
  "heroTitle2":"בלי שיפוץ.",
  "heroText":"מתגים חכמים לתאורה, לתריסים ולדוד שמתקינים בכ-15 דקות, על החיווט הקיים ובלי קו אפס. כולל תזמונים אוטומטיים לשבת ולחג.",
  "shabbatTitle":"בית חכם ששומר שבת",
  "shabbatText":"מגדירים פעם אחת, והתאורה, הדוד והמזגן נדלקים ונכבים לבד לפי זמני הדלקת הנרות באזור שלכם. בלי שעונים מכניים ובלי לזכור לכוון לפני כל שבת.",
  "installTitle":"מתקינים בשלושה צעדים",
  "installText":"כ-15 דקות למתג, עם הוראות התקנה בעברית. נתקעתם? אנחנו בוואטסאפ.",
  "footerAbout":"מתגים חכמים ורכיבי בית חכם, עם תמיכה בעברית."
}'::jsonb where key='content';

insert into public.site_config (key, value) values ('policies', '[
 {"slug":"terms","title":"תקנון האתר","body":"טיוטה — יש לעבור עם עורך דין לפני פרסום.\n\nהאתר מופעל על ידי {businessName}, עוסק מס׳ {businessId}, {businessAddress}. יצירת קשר: {email}, וואטסאפ {whatsappDisplay}.\n\nביצוע הזמנה באתר מהווה הסכמה לתנאים אלה. המחירים באתר בשקלים וכוללים מע״מ. אנו רשאים לעדכן מחירים ומלאי בכל עת, וההזמנה תאושר רק לאחר אישור התשלום וזמינות המלאי.\n\nהתמונות להמחשה בלבד. התקנת מוצרי חשמל צריכה להיעשות לפי הוראות היצרן ולפי כל דין."},
 {"slug":"shipping","title":"משלוחים","body":"משלוח עד הבית: ₪{shippingCost}, וחינם בהזמנה מעל ₪{freeShippingFrom}.\n\nזמן אספקה: {deliveryTime} ימי עסקים מאישור ההזמנה.\n\nנעדכן אתכם בוואטסאפ כשההזמנה יוצאת למשלוח."},
 {"slug":"returns","title":"החזרות וביטולים","body":"טיוטה — יש לעבור עם עורך דין לפני פרסום.\n\nניתן לבטל עסקה תוך {returnDays} יום מיום קבלת המוצר, בהתאם לחוק הגנת הצרכן. דמי ביטול: 5% ממחיר העסקה או 100 ₪, הנמוך מביניהם.\n\nלביטול פנו אלינו בוואטסאפ {whatsappDisplay} או במייל {email}, עם מספר ההזמנה.\n\nמוצר פגום יוחלף או יזוכה במלואו, בכפוף לבדיקה. אחריות: {warranty}."},
 {"slug":"privacy","title":"מדיניות פרטיות","body":"טיוטה — יש לעבור עם עורך דין לפני פרסום.\n\nאנו אוספים רק את הפרטים הדרושים לטיפול בהזמנה: שם, טלפון, אימייל וכתובת למשלוח. הפרטים נשמרים במערכת מאובטחת ומשמשים לטיפול בהזמנה, למשלוח ולשירות בלבד.\n\nפרטי כרטיס האשראי מוזנים אצל חברת הסליקה ואינם נשמרים אצלנו.\n\nהאתר משתמש ב-Google Analytics לסטטיסטיקה אנונימית. לבקשה לעיון או למחיקת מידע: {email}."},
 {"slug":"accessibility","title":"הצהרת נגישות","body":"אנו פועלים להנגיש את האתר לאנשים עם מוגבלות, בהתאם לתקן הישראלי ת״י 5568 ולהנחיות WCAG 2.1 ברמה AA.\n\nבאתר: ניווט מלא במקלדת, טקסט חלופי לתמונות, ניגודיות צבעים תקינה, ושדות טופס עם תוויות.\n\nנתקלתם בבעיית נגישות? פנו אלינו: {email}, וואטסאפ {whatsappDisplay}. רכז/ת נגישות: [שם].\n\nתאריך עדכון ההצהרה: [תאריך]."}
]'::jsonb) on conflict (key) do nothing;

-- ---------- יצירת הזמנה: עם אימייל, משלוח או איסוף ----------
create or replace function public.place_order(p_items jsonb, p_customer jsonb, p_coupon text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public
as $$
declare
  it jsonb; v record; q int;
  lines jsonb := '[]'::jsonb; subtotal numeric := 0;
  disc record; s jsonb; ship_cost numeric; free_from numeric; shipping numeric;
  o public.orders;
  n text := btrim(coalesce(p_customer->>'name', ''));
  ph text := btrim(coalesce(p_customer->>'phone', ''));
  em text := nullif(lower(btrim(coalesce(p_customer->>'email', ''))), '');
  dl text := coalesce(nullif(p_customer->>'delivery', ''), 'delivery');
  ct text := btrim(coalesce(p_customer->>'city', ''));
  st text := btrim(coalesce(p_customer->>'street', ''));
  ad text := btrim(coalesce(p_customer->>'address', ''));
  nt text := nullif(btrim(coalesce(p_customer->>'notes', '')), '');
begin
  select value into s from public.site_config where key = 'settings';
  if length(n) < 2 or length(n) > 100 then raise exception 'נא למלא שם מלא'; end if;
  if regexp_replace(ph, '[^0-9]', '', 'g') !~ '^(0|972)[0-9]{8,9}$' then raise exception 'מספר טלפון לא תקין'; end if;
  if em is not null and (length(em) > 200 or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'כתובת אימייל לא תקינה'; end if;
  if dl not in ('delivery','pickup') then raise exception 'אופן משלוח לא תקין'; end if;
  if dl = 'pickup' and not coalesce((s->>'pickupEnabled')::boolean, false) then raise exception 'איסוף עצמי לא זמין כרגע'; end if;
  if dl = 'delivery' then
    if ct = '' and st = '' then ct := ad; end if;   -- תאימות לגרסה הקודמת
    if length(ct) < 2 or length(ct) > 80 then raise exception 'נא למלא עיר'; end if;
    if length(st) > 200 then raise exception 'הכתובת ארוכה מדי'; end if;
    if st = '' and ad = '' then raise exception 'נא למלא רחוב ומספר בית'; end if;
  end if;
  if nt is not null and length(nt) > 1000 then raise exception 'ההערות ארוכות מדי'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'הסל ריק'; end if;
  if jsonb_array_length(p_items) > 50 then raise exception 'יותר מדי פריטים'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    q := (it->>'qty')::int;
    if q is null or q < 1 or q > 99 then raise exception 'כמות לא תקינה'; end if;
    select pv.id, pv.option, pv.price, pv.sku, pv.stock, p.name into v
      from public.product_variants pv join public.products p on p.id = pv.product_id
      where pv.id = (it->>'variant_id')::uuid and pv.active and p.active;
    if not found then raise exception 'מוצר לא זמין יותר, נא לרענן את הדף'; end if;
    if v.stock is not null and v.stock < q then raise exception 'אין מספיק במלאי: % (%)', v.name, v.option; end if;
    lines := lines || jsonb_build_object('variant_id', v.id, 'name', v.name, 'option', v.option,
                                         'sku', v.sku, 'price', v.price, 'qty', q);
    subtotal := subtotal + v.price * q;
  end loop;

  select * into disc from public._coupon_discount(p_coupon, subtotal);
  if p_coupon is not null and btrim(p_coupon) <> '' and disc.code is null then raise exception '%', disc.message; end if;

  ship_cost := coalesce((s->>'shippingCost')::numeric, 35);
  free_from := coalesce((s->>'freeShippingFrom')::numeric, 250);
  shipping := case when dl = 'pickup' or subtotal - disc.discount >= free_from then 0 else ship_cost end;

  insert into public.orders (customer_name, phone, email, delivery, city, street, address, notes,
                             items, items_total, discount, coupon_code, shipping, total)
  values (n, ph, em, dl, nullif(ct,''), nullif(st,''),
          case when dl = 'pickup' then 'איסוף עצמי' else btrim(concat_ws(', ', nullif(st,''), nullif(ct,''))) end,
          nt, lines, subtotal, disc.discount, disc.code, shipping, subtotal - disc.discount + shipping)
  returning * into o;
  update public.orders set order_number = 'E' || (1000 + o.id)::text where id = o.id returning * into o;
  if disc.code is not null then update public.coupons set used_count = used_count + 1 where code = disc.code; end if;
  update public.product_variants pv set stock = pv.stock - (l->>'qty')::int
    from jsonb_array_elements(lines) l where pv.id = (l->>'variant_id')::uuid and pv.stock is not null;

  return jsonb_build_object('order_number', o.order_number, 'items', o.items, 'items_total', o.items_total,
    'discount', o.discount, 'coupon_code', o.coupon_code, 'shipping', o.shipping, 'total', o.total,
    'delivery', o.delivery);
end $$;

revoke all on function public.place_order(jsonb, jsonb, text) from public;
grant execute on function public.place_order(jsonb, jsonb, text) to anon, authenticated;
