-- =====================================================================
-- Elyashop — מעקב הזמנה ללקוח, תבניות הודעה ושליחת מיילים מהפאנל
-- להריץ פעם אחת, אחרי 07. בטוח להריץ שוב.
-- =====================================================================

-- ---------- שדות חדשים להזמנות ----------
alter table public.orders add column if not exists tracking_number text;
alter table public.orders add column if not exists tracking_url text;
alter table public.orders add column if not exists status_log jsonb not null default '[]'::jsonb;
alter table public.orders add column if not exists messages jsonb not null default '[]'::jsonb;

update public.orders set status_log = jsonb_build_array(jsonb_build_object('status', 'new', 'at', created_at))
  where status_log = '[]'::jsonb;

-- ---------- יומן סטטוסים: כל שינוי סטטוס נרשם עם שעה ----------
create or replace function public._order_status_log()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.status_log := jsonb_build_array(jsonb_build_object('status', new.status, 'at', now()));
  elsif new.status is distinct from old.status then
    new.status_log := coalesce(old.status_log, '[]'::jsonb) || jsonb_build_object('status', new.status, 'at', now());
  end if;
  return new;
end $$;

drop trigger if exists orders_status_log on public.orders;
create trigger orders_status_log before insert or update of status on public.orders
  for each row execute function public._order_status_log();

-- ---------- הגדרות: כתובת האתר (לקישורי מעקב) ----------
update public.site_config set value = jsonb_build_object('siteUrl', 'https://www.elyashop.net') || value
  where key = 'settings';

-- ---------- תבניות הודעה (ניתנות לעריכה בפאנל ← הודעות) ----------
-- autoStatus: אם מוגדר, המייל נשלח אוטומטית כשההזמנה עוברת לסטטוס הזה
insert into public.site_config (key, value) values ('templates', '[
 {"id":"confirmed","title":"ההזמנה אושרה + תשלום","autoStatus":"","subject":"ההזמנה {order} אושרה",
  "body":"היי {name}, ההזמנה {order} ב-{store} אושרה 🙂\n\n{items}\nסה\"כ לתשלום: {total}\n\nאפשר לשלם באשראי או ב-Bit. כתבו לנו מה נוח לכם ונשלח קישור לתשלום.\n\nמעקב אחרי ההזמנה: {statusLink}"},
 {"id":"paid","title":"התשלום התקבל","autoStatus":"paid","subject":"התשלום על הזמנה {order} התקבל",
  "body":"היי {name}, קיבלנו את התשלום על הזמנה {order}. תודה!\nנעדכן אתכם כשההזמנה יוצאת.\n\nמעקב אחרי ההזמנה: {statusLink}"},
 {"id":"shipped","title":"ההזמנה נשלחה","autoStatus":"shipped","subject":"ההזמנה {order} בדרך אליכם 🚚",
  "body":"היי {name}, ההזמנה {order} יצאה למשלוח!\n\nמספר מעקב: {tracking}\n{trackingUrl}\n\nמעקב אחרי ההזמנה באתר: {statusLink}\n\nצריכים עזרה בהתקנה? אנחנו כאן בוואטסאפ: {whatsapp}"},
 {"id":"pickup","title":"מוכנה לאיסוף","autoStatus":"","subject":"ההזמנה {order} מוכנה לאיסוף",
  "body":"היי {name}, ההזמנה {order} מוכנה לאיסוף ב{pickupAddress}.\nכתבו לנו מתי נוח לכם להגיע."},
 {"id":"delivered","title":"נמסרה + בקשת ביקורת","autoStatus":"","subject":"איך הולך עם המוצרים מ-{store}?",
  "body":"היי {name}, מקווים שהכול הותקן ועובד מעולה 🙂\nאם יש שאלה או בעיה, אנחנו כאן: {whatsapp}\n\nנשמח מאוד אם תכתבו לנו כמה מילים על החוויה. זה עוזר לנו מאוד!"},
 {"id":"cancelled","title":"ההזמנה בוטלה","autoStatus":"","subject":"הזמנה {order} בוטלה",
  "body":"היי {name}, הזמנה {order} בוטלה לבקשתכם. אם שולם כסף, הוא יוחזר תוך כמה ימי עסקים.\nלכל שאלה: {whatsapp}"}
]'::jsonb) on conflict (key) do nothing;

-- ---------- מילוי משתנים בתבנית (זהה למילוי בפאנל) ----------
create or replace function public._fill_template(t text, o public.orders, s jsonb)
returns text language plpgsql stable
as $$
declare items text; site text := rtrim(coalesce(nullif(s->>'siteUrl', ''), 'https://www.elyashop.net'), '/');
begin
  select coalesce(string_agg(format('• %s · %s ×%s', i->>'name', i->>'option', i->>'qty'), E'\n'), '')
    into items from jsonb_array_elements(o.items) i;
  return replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(t,
    '{name}', split_part(o.customer_name, ' ', 1)),
    '{fullName}', o.customer_name),
    '{order}', coalesce(o.order_number, '')),
    '{total}', '₪' || public._fmt_money(o.total)),
    '{items}', items),
    '{tracking}', coalesce(nullif(o.tracking_number, ''), '—')),
    '{trackingUrl}', coalesce(o.tracking_url, '')),
    '{statusLink}', site || '/track.html?o=' || coalesce(o.order_number, '')),
    '{store}', coalesce(s->>'storeName', 'Elyashop')),
    '{whatsapp}', coalesce(s->>'whatsappDisplay', '')),
    '{pickupAddress}', coalesce(nullif(s->>'pickupAddress', ''), 'נקודת האיסוף'));
end $$;

-- ---------- שליחת מייל ללקוח (פנימי) ----------
create or replace function public._send_customer_email(o public.orders, p_subject text, p_body text, p_template text)
returns void
language plpgsql security definer set search_path = public
as $$
declare s jsonb; api_key text; html text; site text;
begin
  if o.email is null then raise exception 'ללקוח הזה אין כתובת אימייל'; end if;
  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if api_key is null then raise exception 'חסר מפתח Resend (ראו 06_notify_and_limits.sql)'; end if;
  select value into s from public.site_config where key = 'settings';
  site := rtrim(coalesce(nullif(s->>'siteUrl', ''), 'https://www.elyashop.net'), '/');
  html := format($h$
<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6;color:#24323A;max-width:560px;background:#FBF7F0;padding:24px;border-radius:16px">
  <div style="font-weight:bold;color:#2E6B4A;font-size:20px;margin-bottom:12px">%s</div>
  <div style="background:#fff;border:1px solid #EDE4D6;border-radius:12px;padding:16px">%s</div>
  <p style="margin:16px 0 0;color:#5B6A71;font-size:14px">%s · <a href="%s" style="color:#2E6B4A">%s</a></p>
</div>$h$,
    public._h(coalesce(s->>'storeName', 'Elyashop')),
    -- טקסט רגיל: בריחה, שורות חדשות, וקישורים לחיצים
    regexp_replace(replace(public._h(p_body), E'\n', '<br>'), '(https?://[^\s<]+)', '<a href="\1" style="color:#2E6B4A">\1</a>', 'g'),
    public._h(coalesce(s->>'whatsappDisplay', '')), site, public._h(replace(replace(site, 'https://', ''), 'http://', '')));
  perform net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object(
      'from', coalesce(nullif(s->>'mailFrom', ''), 'Elyashop <orders@elyashop.net>'),
      'to', jsonb_build_array(o.email),
      'reply_to', coalesce(nullif(s->>'email', ''), 'elyashop.service@gmail.com'),
      'subject', p_subject,
      'html', html));
  update public.orders set messages = messages || jsonb_build_object(
      'channel', 'email', 'template', p_template, 'subject', p_subject, 'at', now())
    where id = o.id;
end $$;
revoke all on function public._send_customer_email(public.orders, text, text, text) from public, anon, authenticated;

-- ---------- שליחה מהפאנל (רק למנהל) ----------
create or replace function public.admin_send_email(p_order_id bigint, p_subject text, p_body text, p_template text default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare o public.orders;
begin
  if not public.is_admin() then raise exception 'אין הרשאה'; end if;
  if coalesce(btrim(p_subject), '') = '' or coalesce(btrim(p_body), '') = '' then raise exception 'חסר נושא או תוכן'; end if;
  select * into o from public.orders where id = p_order_id;
  if not found then raise exception 'ההזמנה לא נמצאה'; end if;
  perform public._send_customer_email(o, left(p_subject, 200), left(p_body, 5000), p_template);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.admin_send_email(bigint, text, text, text) from public;
grant execute on function public.admin_send_email(bigint, text, text, text) to authenticated;

-- תיעוד הודעת וואטסאפ שנשלחה מהפאנל (וואטסאפ עצמו נפתח בטלפון/מחשב)
create or replace function public.admin_log_message(p_order_id bigint, p_channel text, p_template text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'אין הרשאה'; end if;
  update public.orders set messages = messages || jsonb_build_object(
      'channel', p_channel, 'template', p_template, 'at', now())
    where id = p_order_id;
end $$;
revoke all on function public.admin_log_message(bigint, text, text) from public;
grant execute on function public.admin_log_message(bigint, text, text) to authenticated;

-- ---------- מייל אוטומטי בשינוי סטטוס ----------
create or replace function public._order_status_email()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare s jsonb; t jsonb;
begin
  if new.status is not distinct from old.status or new.email is null then return new; end if;
  select value into s from public.site_config where key = 'settings';
  if not coalesce((s->>'customerEmails')::boolean, false) then return new; end if;
  select x into t from public.site_config c, jsonb_array_elements(c.value) x
    where c.key = 'templates' and x->>'autoStatus' = new.status limit 1;
  if t is null then return new; end if;
  begin
    perform public._send_customer_email(new,
      public._fill_template(t->>'subject', new, s), public._fill_template(t->>'body', new, s), t->>'id');
  exception when others then
    raise warning 'status email failed: %', sqlerrm;
  end;
  return new;
end $$;
revoke all on function public._order_status_email() from public, anon, authenticated;

drop trigger if exists orders_status_email on public.orders;
create trigger orders_status_email after update of status on public.orders
  for each row execute function public._order_status_email();

-- ---------- מעקב הזמנה ללקוח: מספר הזמנה + טלפון ----------
create or replace function public.track_order(p_order_number text, p_phone text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare o public.orders; d text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
begin
  if length(d) < 9 then return null; end if;
  select * into o from public.orders
    where upper(order_number) = upper(btrim(p_order_number))
      and right(regexp_replace(phone, '[^0-9]', '', 'g'), 9) = right(d, 9);
  if not found then return null; end if;
  return jsonb_build_object(
    'order_number', o.order_number, 'created_at', o.created_at, 'status', o.status,
    'status_log', o.status_log, 'delivery', o.delivery,
    'items', (select jsonb_agg(jsonb_build_object('name', i->>'name', 'option', i->>'option', 'qty', (i->>'qty')::int))
              from jsonb_array_elements(o.items) i),
    'total', o.total, 'shipping', o.shipping,
    'tracking_number', o.tracking_number, 'tracking_url', o.tracking_url,
    'first_name', split_part(o.customer_name, ' ', 1));
end $$;
revoke all on function public.track_order(text, text) from public;
grant execute on function public.track_order(text, text) to anon, authenticated;
