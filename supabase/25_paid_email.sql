-- מייל ללקוח: כשתשלום באשראי פעיל, לא שולחים "ההזמנה התקבלה, ניצור קשר לתיאום תשלום" ברגע ההזמנה
-- (הלקוח עוד בדף התשלום וזה מבלבל). במקום זה נשלח מייל אישור אחרי שהתשלום עבר.

create or replace function public._customer_order_email(o public.orders, paid boolean)
returns void language plpgsql security definer set search_path = public as $$
declare s jsonb; api_key text; html text; wa_store text; totals text; first_name text;
begin
  if o.email is null then return; end if;
  select value into s from public.site_config where key = 'settings';
  if not coalesce((s->>'customerEmails')::boolean, false) then return; end if;
  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if api_key is null then return; end if;

  totals := format(
    '<table style="width:100%%;margin-top:10px">'
    '<tr><td>סכום ביניים</td><td style="text-align:left">₪%s</td></tr>%s'
    '<tr><td>משלוח</td><td style="text-align:left">%s</td></tr>'
    '<tr><td style="font-size:18px"><b>%s</b></td><td style="text-align:left;font-size:18px"><b>₪%s</b></td></tr></table>',
    public._fmt_money(o.items_total),
    case when o.discount > 0 then format('<tr><td>הנחה (%s)</td><td style="text-align:left">-₪%s</td></tr>', public._h(o.coupon_code), public._fmt_money(o.discount)) else '' end,
    case when o.shipping = 0 then 'חינם' else '₪' || public._fmt_money(o.shipping) end,
    case when paid then 'שולם' else 'סה"כ' end,
    public._fmt_money(o.total));
  wa_store := 'https://wa.me/' || regexp_replace(coalesce(s->>'whatsapp', ''), '[^0-9]', '', 'g')
              || '?text=' || replace(format('היי, לגבי הזמנה %s', o.order_number), ' ', '%20');
  first_name := public._h(split_part(o.customer_name, ' ', 1));

  html := format($h$
<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;color:#24323A;max-width:560px;background:#FBF7F0;padding:24px;border-radius:16px">
  <h2 style="color:#2E6B4A;margin:0 0 6px">%s</h2>
  <p style="margin:0 0 16px">מספר הזמנה: <b>%s</b></p>
  <div style="background:#fff;border:1px solid #EDE4D6;border-radius:12px;padding:12px">
    <table style="border-collapse:collapse;width:100%%">%s</table>
    %s
  </div>
  <p style="margin:16px 0 4px"><b>%s</b></p>
  <p style="margin:0 0 16px">%s</p>
  <p style="margin:0 0 20px"><a href="%s" style="background:#2E6B4A;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">שאלה על ההזמנה? וואטסאפ</a></p>
  <p style="margin:0;color:#5B6A71;font-size:14px">%s · %s</p>
</div>$h$,
    case when paid then format('תודה %s, התשלום התקבל!', first_name) else format('תודה %s, ההזמנה התקבלה!', first_name) end,
    o.order_number, public._email_items(o.items), totals,
    case when o.delivery = 'pickup' then 'איסוף עצמי' || coalesce(': ' || public._h(nullif(s->>'pickupAddress', '')), '')
         else 'משלוח אל: ' || public._h(o.address) end,
    case
      when paid and o.delivery = 'pickup' then 'ההזמנה בהכנה. ניצור איתך קשר לתיאום מועד האיסוף. הקבלה נשלחת אליך במייל נפרד.'
      when paid then 'ההזמנה בהכנה, ונעדכן אותך כשהיא יוצאת למשלוח. הקבלה נשלחת אליך במייל נפרד.'
      when o.delivery = 'pickup' then 'ניצור איתך קשר בקרוב לתיאום התשלום ומועד האיסוף.'
      else 'ניצור איתך קשר בקרוב לתיאום התשלום והמשלוח.' end,
    wa_store,
    public._h(coalesce(s->>'storeName', 'Elyashop')), public._h(coalesce(s->>'whatsappDisplay', '')));

  perform net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object(
      'from', coalesce(nullif(s->>'mailFrom', ''), 'Elyashop <orders@elyashop.net>'),
      'to', jsonb_build_array(o.email),
      'reply_to', coalesce(nullif(s->>'email', ''), 'elyashop.service@gmail.com'),
      'subject', case when paid
        then format('התשלום התקבל · הזמנה %s ב-%s', o.order_number, coalesce(s->>'storeName', 'Elyashop'))
        else format('ההזמנה שלך ב-%s התקבלה · %s', coalesce(s->>'storeName', 'Elyashop'), o.order_number) end,
      'html', html));
end $$;
revoke all on function public._customer_order_email(public.orders, boolean) from public, anon, authenticated;

create or replace function public._notify_new_order()
returns trigger language plpgsql security definer set search_path = public as $function$
declare
  s jsonb; api_key text; to_addr text; html text; totals text;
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

  -- 1. מייל לחנות (ללא שינוי)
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

  -- 2. ללקוח: רק כשאין תשלום באשראי באתר. עם אשראי, המייל נשלח אחרי שהתשלום עבר.
  begin
    if not coalesce((s->>'cardPayments')::boolean, false) then
      perform public._customer_order_email(new, false);
    end if;
  exception when others then
    raise warning 'customer email failed: %', sqlerrm;
  end;
  return new;
end $function$;

create or replace function public._notify_order_paid()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' and new.payment_method = 'card' then
    begin
      perform public._customer_order_email(new, true);
    exception when others then
      raise warning 'paid email failed: %', sqlerrm;
    end;
  end if;
  return new;
end $$;
drop trigger if exists orders_notify_paid on public.orders;
create trigger orders_notify_paid after update of payment_status on public.orders
  for each row execute function public._notify_order_paid();
