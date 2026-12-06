-- =====================================================================
-- Elyashop — התראה במייל על כל הזמנה חדשה + הגנה מהזמנות ספאם
-- להריץ פעם אחת. בטוח להריץ שוב.
--
-- אחרי ההרצה, שמירת מפתח ה-API של Resend (פעם אחת, בשאילתה נפרדת):
--   select vault.create_secret('re_המפתח_שלך', 'resend_api_key');
-- להחלפת מפתח קיים:
--   select vault.update_secret((select id from vault.secrets where name = 'resend_api_key'), 're_המפתח_החדש');
-- =====================================================================

create extension if not exists pg_net;

-- ---------- הגנה מספאם: הגבלת קצב הזמנות ----------
create or replace function public._order_rate_limit()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare d text := regexp_replace(new.phone, '[^0-9]', '', 'g');
begin
  if (select count(*) from public.orders
        where regexp_replace(phone, '[^0-9]', '', 'g') = d
          and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'נשלחו כבר כמה הזמנות מהמספר הזה בשעה האחרונה. לעזרה כתבו לנו בוואטסאפ.';
  end if;
  if (select count(*) from public.orders where created_at > now() - interval '10 minutes') >= 40 then
    raise exception 'יש עומס זמני על האתר. נסו שוב בעוד כמה דקות.';
  end if;
  return new;
end $$;

drop trigger if exists orders_rate_limit on public.orders;
create trigger orders_rate_limit before insert on public.orders
  for each row execute function public._order_rate_limit();

-- ---------- עיצוב סכום: 320 או 320.50 ----------
create or replace function public._fmt_money(n numeric)
returns text language sql immutable
as $$ select case when n = trunc(n) then trunc(n)::text else to_char(n, 'FM999999990.00') end $$;

-- ---------- התראה במייל ----------
-- הנמען: notifyEmail בהגדרות, ואם אין אז email, ואם אין אז ברירת המחדל
create or replace function public._notify_new_order()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  s jsonb;
  api_key text;
  to_addr text;
  rows text := '';
  it jsonb;
  esc_name text;
  html text;
begin
  -- ההזמנה מקבלת מספר בעדכון מיד אחרי היצירה; שולחים רק אז
  if old.order_number is not null or new.order_number is null then return new; end if;
  begin
    select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
    if api_key is null then return new; end if;
    select value into s from public.site_config where key = 'settings';
    to_addr := coalesce(nullif(s->>'notifyEmail', ''), nullif(s->>'email', ''), 'elyashop.service@gmail.com');

    for it in select * from jsonb_array_elements(new.items) loop
      rows := rows || format('<tr><td style="padding:6px 10px;border-bottom:1px solid #eee">%s<br><small style="color:#666">%s · %s</small></td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:center">%s</td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:left">₪%s</td></tr>',
        replace(replace(it->>'name', '<', '&lt;'), '>', '&gt;'),
        replace(replace(it->>'option', '<', '&lt;'), '>', '&gt;'),
        coalesce(it->>'sku', ''),
        it->>'qty',
        public._fmt_money((it->>'price')::numeric * (it->>'qty')::int));
    end loop;
    esc_name := replace(replace(new.customer_name, '<', '&lt;'), '>', '&gt;');

    html := format($h$
<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;color:#24323A;max-width:560px">
  <h2 style="color:#2E6B4A;margin:0 0 8px">הזמנה חדשה %s</h2>
  <p style="margin:0 0 16px">סה"כ <b>₪%s</b>%s</p>
  <table style="border-collapse:collapse;width:100%%">%s</table>
  <p style="margin:16px 0 4px"><b>%s</b> · <a href="tel:%s">%s</a>%s</p>
  <p style="margin:0 0 4px">%s</p>
  %s
  <p style="margin:20px 0 0"><a href="https://wa.me/%s" style="background:#2E6B4A;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">וואטסאפ ללקוח</a></p>
</div>$h$,
      new.order_number,
      public._fmt_money(new.total),
      case when new.discount > 0 then format(' (כולל הנחה %s)', new.coupon_code) else '' end,
      rows,
      esc_name, new.phone, new.phone,
      case when new.email is not null then ' · ' || replace(replace(new.email, '<', '&lt;'), '>', '&gt;') else '' end,
      case when new.delivery = 'pickup' then 'איסוף עצמי'
           else 'משלוח: ' || replace(replace(new.address, '<', '&lt;'), '>', '&gt;') end,
      case when new.notes is not null then '<p style="margin:0;color:#666">הערות: ' || replace(replace(new.notes, '<', '&lt;'), '>', '&gt;') || '</p>' else '' end,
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
    -- תקלה במייל לעולם לא מפילה הזמנה
    raise warning 'order notification failed: %', sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists orders_notify on public.orders;
create trigger orders_notify after update of order_number on public.orders
  for each row execute function public._notify_new_order();

revoke all on function public._notify_new_order() from public, anon, authenticated;
revoke all on function public._order_rate_limit() from public, anon, authenticated;

-- כתובת ההתראות (אפשר לשנות בפאנל הניהול ← הגדרות)
update public.site_config
  set value = value || jsonb_build_object('notifyEmail', coalesce(nullif(value->>'notifyEmail', ''), 'elyashop.service@gmail.com'))
  where key = 'settings';
