-- =====================================================================
-- Elyashop — שמות מוצרים בלי מידות + מייל סיכום הזמנה ללקוח
-- להריץ פעם אחת, אחרי 06_notify_and_limits.sql. בטוח להריץ שוב.
-- =====================================================================

-- ---------- שמות נקיים (המידות נשארות במפרט) ----------
update public.products set name = 'מתג תאורה חכם לבן'   where id = 'switch-light-white-rect';
update public.products set name = 'מתג תאורה חכם שחור'  where id = 'switch-light-black-rect';
update public.products set name = 'מתג תאורה חכם ריבועי' where id = 'switch-light-white-square';
update public.products set name = 'מתג חכם לתריס, לבן'  where id = 'shutter-white-rect';
update public.products set name = 'מתג חכם לתריס, שחור' where id = 'shutter-black-rect';
update public.products set name = 'מתג חכם לדוד'        where id = 'boiler';
update public.products set name = 'שעון שבת חכם'        where id = 'smart-plug-shabbat';
update public.products set name = 'שלט חכם למזגן'       where id = 'ir-remote';
update public.products set name = 'מתג מתחלף אלחוטי'    where id = 'rf-toggle';
update public.products set name = 'חיישן טמפרטורה ולחות' where id = 'sensor-temp-humidity';

-- ---------- הגדרות למייל ללקוח ----------
-- customerEmails: להפעיל רק אחרי אימות הדומיין ב-Resend (אחרת Resend לא ישלח ללקוחות)
-- mailFrom: הכתובת שממנה יוצא המייל, מהדומיין שאומת
update public.site_config set value = jsonb_build_object(
    'customerEmails', coalesce((value->>'customerEmails')::boolean, false),
    'mailFrom', coalesce(nullif(value->>'mailFrom', ''), 'Elyashop <orders@elyashop.net>')
  ) || value
  where key = 'settings';

-- ---------- שורות מוצרים לטבלת מייל ----------
create or replace function public._email_items(items jsonb)
returns text language sql immutable
as $$
  select coalesce(string_agg(format(
    '<tr><td style="padding:8px 10px;border-bottom:1px solid #EDE4D6">%s<br><small style="color:#5B6A71">%s</small></td>'
    '<td style="padding:8px 10px;border-bottom:1px solid #EDE4D6;text-align:center">×%s</td>'
    '<td style="padding:8px 10px;border-bottom:1px solid #EDE4D6;text-align:left;white-space:nowrap">₪%s</td></tr>',
    replace(replace(i->>'name', '<', '&lt;'), '>', '&gt;'),
    replace(replace(i->>'option', '<', '&lt;'), '>', '&gt;'),
    i->>'qty',
    public._fmt_money((i->>'price')::numeric * (i->>'qty')::int)), ''), '')
  from jsonb_array_elements(items) i;
$$;

create or replace function public._h(t text)
returns text language sql immutable
as $$ select replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;') $$;

-- ---------- מיילים על הזמנה חדשה: לחנות וללקוח ----------
create or replace function public._notify_new_order()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  s jsonb; api_key text; to_addr text; html text; wa_store text; totals text;
begin
  if old.order_number is not null or new.order_number is null then return new; end if;

  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if api_key is null then return new; end if;
  select value into s from public.site_config where key = 'settings';

  totals := format(
    '<table style="width:100%%;margin-top:10px">'
    '<tr><td>סכום ביניים</td><td style="text-align:left">₪%s</td></tr>%s'
    '<tr><td>משלוח</td><td style="text-align:left">%s</td></tr>'
    '<tr><td style="font-size:18px"><b>סה"כ</b></td><td style="text-align:left;font-size:18px"><b>₪%s</b></td></tr></table>',
    public._fmt_money(new.items_total),
    case when new.discount > 0 then format('<tr><td>הנחה (%s)</td><td style="text-align:left">-₪%s</td></tr>', public._h(new.coupon_code), public._fmt_money(new.discount)) else '' end,
    case when new.shipping = 0 then 'חינם' else '₪' || public._fmt_money(new.shipping) end,
    public._fmt_money(new.total));

  -- 1. מייל לחנות
  begin
    to_addr := coalesce(nullif(s->>'notifyEmail', ''), nullif(s->>'email', ''), 'elyashop.service@gmail.com');
    html := format($h$
<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;color:#24323A;max-width:560px">
  <h2 style="color:#2E6B4A;margin:0 0 12px">הזמנה חדשה %s</h2>
  <table style="border-collapse:collapse;width:100%%">%s</table>
  %s
  <p style="margin:16px 0 4px"><b>%s</b> · <a href="tel:%s">%s</a>%s</p>
  <p style="margin:0 0 4px">%s</p>%s
  <p style="margin:20px 0 0"><a href="https://wa.me/%s" style="background:#2E6B4A;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">וואטסאפ ללקוח</a></p>
</div>$h$,
      new.order_number, public._email_items(new.items), totals,
      public._h(new.customer_name), public._h(new.phone), public._h(new.phone),
      case when new.email is not null then ' · ' || public._h(new.email) else '' end,
      case when new.delivery = 'pickup' then 'איסוף עצמי' else 'משלוח: ' || public._h(new.address) end,
      case when new.notes is not null then '<p style="margin:0;color:#5B6A71">הערות: ' || public._h(new.notes) || '</p>' else '' end,
      regexp_replace(regexp_replace(new.phone, '[^0-9]', '', 'g'), '^0', '972'));
    perform net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
      body := jsonb_build_object(
        'from', 'Elyashop <onboarding@resend.dev>',
        'to', jsonb_build_array(to_addr),
        'subject', format('🛒 הזמנה חדשה %s · ₪%s · %s', new.order_number, public._fmt_money(new.total), new.customer_name),
        'html', html));
  exception when others then
    raise warning 'store notification failed: %', sqlerrm;
  end;

  -- 2. סיכום הזמנה ללקוח (רק אם השאיר אימייל והאפשרות מופעלת)
  begin
    if new.email is not null and coalesce((s->>'customerEmails')::boolean, false) then
      wa_store := 'https://wa.me/' || regexp_replace(coalesce(s->>'whatsapp', ''), '[^0-9]', '', 'g')
                  || '?text=' || replace(format('היי, לגבי הזמנה %s', new.order_number), ' ', '%20');
      html := format($h$
<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;color:#24323A;max-width:560px;background:#FBF7F0;padding:24px;border-radius:16px">
  <h2 style="color:#2E6B4A;margin:0 0 6px">תודה %s, ההזמנה התקבלה!</h2>
  <p style="margin:0 0 16px">מספר הזמנה: <b>%s</b></p>
  <div style="background:#fff;border:1px solid #EDE4D6;border-radius:12px;padding:12px">
    <table style="border-collapse:collapse;width:100%%">%s</table>
    %s
  </div>
  <p style="margin:16px 0 4px"><b>%s</b></p>
  <p style="margin:0 0 16px">ניצור איתך קשר בקרוב לתיאום התשלום%s.</p>
  <p style="margin:0 0 20px"><a href="%s" style="background:#2E6B4A;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">שאלה על ההזמנה? וואטסאפ</a></p>
  <p style="margin:0;color:#5B6A71;font-size:14px">%s · %s</p>
</div>$h$,
        public._h(split_part(new.customer_name, ' ', 1)), new.order_number,
        public._email_items(new.items), totals,
        case when new.delivery = 'pickup' then 'איסוף עצמי' || coalesce(': ' || public._h(nullif(s->>'pickupAddress', '')), '')
             else 'משלוח אל: ' || public._h(new.address) end,
        case when new.delivery = 'pickup' then ' ומועד האיסוף' else ' והמשלוח' end,
        wa_store,
        public._h(coalesce(s->>'storeName', 'Elyashop')), public._h(coalesce(s->>'whatsappDisplay', '')));
      perform net.http_post(
        url := 'https://api.resend.com/emails',
        headers := jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
        body := jsonb_build_object(
          'from', coalesce(nullif(s->>'mailFrom', ''), 'Elyashop <orders@elyashop.net>'),
          'to', jsonb_build_array(new.email),
          'reply_to', coalesce(nullif(s->>'email', ''), 'elyashop.service@gmail.com'),
          'subject', format('ההזמנה שלך ב-%s התקבלה · %s', coalesce(s->>'storeName', 'Elyashop'), new.order_number),
          'html', html));
    end if;
  exception when others then
    raise warning 'customer email failed: %', sqlerrm;
  end;
  return new;
end $$;

revoke all on function public._notify_new_order() from public, anon, authenticated;
