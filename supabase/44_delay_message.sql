-- הזמנה עם מוצר שחסר במלאי: התראה לבעל החנות (וואטסאפ, מייל, אפליקציה) עם הודעה מוכנה ללקוח.
-- שום דבר לא נשלח ללקוח. בעל החנות ממלא תאריך ושולח בעצמו. אותו נוסח נמצא גם ב-js/admin.js (delayText).
create or replace function public._delay_msg(o public.orders) returns text language sql stable set search_path = public as $$
  select format('שלום %s, לגבי הזמנה %s מ-Elyashop: האספקה תיקח יותר מהרגיל, עד [תאריך]. אם זה מתאים לך, לא צריך לעשות כלום. אם לא, אפשר לבטל%s.',
    split_part(btrim(coalesce(o.customer_name, '')), ' ', 1), o.order_number, case when o.payment_status = 'paid' then ' ולקבל החזר מלא' else '' end);
$$;
revoke all on function public._delay_msg(public.orders) from public, anon, authenticated;

create or replace function public._wa_stock_alert() returns trigger language plpgsql security definer set search_path = public as $$
declare rows text;
begin
  if old.order_number is not null or new.order_number is null or coalesce(new.stock_alert,'[]'::jsonb) = '[]'::jsonb then return new; end if;
  select string_agg(format('• %s · %s (במלאי %s, הוזמנו %s)', a->>'name', a->>'option', a->>'stock_before', a->>'qty'), E'\n')
    into rows from jsonb_array_elements(new.stock_alert) a where a->>'kind' = 'short';
  if rows is not null then
    perform public._wa_owner_alert(format(E'⚠️ חסר במלאי · הזמנה %s · %s\n%s\nצריך להזמין מהספק.\n\nהודעה מוכנה ללקוח (לא נשלחה), למלא תאריך:\n%s', new.order_number, coalesce(new.customer_name,''), rows, public._delay_msg(new)), 'stock-' || new.order_number);
    perform public._push('stock', format('⚠️ חסר במלאי · הזמנה %s', new.order_number), 'יש הודעה מוכנה ללקוח. היא לא נשלחה.', 'admin#orders', 'stock-' || new.order_number);
  end if;
  return new;
exception when others then raise warning 'wa stock alert failed: %', sqlerrm; return new;
end $$;

create or replace function public._notify_stock_alert() returns trigger language plpgsql security definer set search_path = public as $$
declare s jsonb; api_key text; rows text; is_short boolean; extra text := '';
begin
  if old.order_number is not null or new.order_number is null or new.stock_alert = '[]'::jsonb then return new; end if;
  begin
    select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
    if api_key is null then return new; end if;
    select value into s from public.site_config where key = 'settings';
    is_short := exists (select 1 from jsonb_array_elements(new.stock_alert) a where a->>'kind' = 'short');
    select string_agg(format('<li>%s · %s (%s): במלאי היו %s, הוזמנו %s%s</li>',
        public._h(a->>'name'), public._h(a->>'option'), public._h(coalesce(a->>'sku', '')),
        a->>'stock_before', a->>'qty',
        case when a->>'kind' = 'short' then ' — <b style="color:#B42318">חסר! צריך להזמין מהספק</b>' else ' — מלאי נמוך' end), '')
      into rows from jsonb_array_elements(new.stock_alert) a;
    if is_short then
      extra := format('<p style="margin:16px 0 6px"><b>הודעה מוכנה ללקוח</b> (לא נשלחה, צריך למלא תאריך):</p><p style="background:#F4F1EA;padding:12px;border-radius:8px;margin:0 0 12px">%s</p><p><a href="https://www.elyashop.net/admin#orders" style="background:#2E6B4A;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">לפתוח בניהול ולשלוח בוואטסאפ</a></p>', public._h(public._delay_msg(new)));
    end if;
    perform net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
      body := jsonb_build_object(
        'from', 'Elyashop <orders@elyashop.net>',
        'to', jsonb_build_array(coalesce(nullif(s->>'notifyEmail', ''), nullif(s->>'email', ''), 'elyashop.service@gmail.com')),
        'subject', format('⚠️ מלאי: הזמנה %s כוללת מוצר %s', new.order_number, case when is_short then 'שחסר במלאי' else 'שמלאי שלו נמוך' end),
        'html', format('<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px"><h3 style="margin:0 0 8px">התראת מלאי — הזמנה %s · %s</h3><ul>%s</ul>%s</div>', new.order_number, public._h(new.customer_name), rows, extra)));
  exception when others then
    raise warning 'stock alert failed: %', sqlerrm;
  end;
  return new;
end $$;
