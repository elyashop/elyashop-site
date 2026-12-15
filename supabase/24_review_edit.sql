-- 24: בקשת עדכון ביקורת — המנהל פותח מחדש את הקישור, הלקוח מעדכן, ולא נוצר קופון חדש
alter table public.reviews add column if not exists edit_open boolean not null default false;

create or replace function public.review_info(p_order_number text, p_token text)
 returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare o public.orders; r public.reviews; s jsonb; c public.contacts; base jsonb;
begin
  select value into s from public.site_config where key = 'settings';
  if upper(btrim(p_order_number)) = 'C' then
    select * into c from public.contacts where review_token = p_token and status = 'buyer';
    if not found then return null; end if;
    select * into r from public.reviews where contact_phone = c.phone;
    base := jsonb_build_object('first_name', split_part(coalesce(c.name, ''), ' ', 1), 'city', null, 'items', null);
  else
    select * into o from public.orders where upper(order_number) = upper(btrim(p_order_number)) and review_token = p_token;
    if not found then return null; end if;
    select * into r from public.reviews where order_id = o.id;
    base := jsonb_build_object('first_name', split_part(o.customer_name, ' ', 1), 'city', o.city,
      'items', (select jsonb_agg(distinct i->>'name') from jsonb_array_elements(o.items) i));
  end if;
  return base || jsonb_build_object(
    'reviewed', r.id is not null and not coalesce(r.edit_open, false),
    'editing', coalesce(r.edit_open, false),
    'prev_rating', case when r.edit_open then r.rating end,
    'prev_text', case when r.edit_open then r.text end,
    'prev_name', case when r.edit_open then r.display_name end,
    'coupon_code', r.coupon_code,
    'percent', coalesce((s->>'reviewCouponPercent')::numeric, 10),
    'days', coalesce((s->>'reviewCouponDays')::int, 90));
end $function$;

create or replace function public.submit_review(p_order_number text, p_token text, p_rating integer, p_text text, p_name text)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare o public.orders; s jsonb; new_code text; pct numeric; days int; r public.reviews; c public.contacts; is_contact boolean := upper(btrim(p_order_number)) = 'C';
begin
  if is_contact then
    select * into c from public.contacts where review_token = p_token and status = 'buyer';
    if not found then raise exception 'הקישור לא תקין'; end if;
    select * into r from public.reviews where contact_phone = c.phone;
  else
    select * into o from public.orders where upper(order_number) = upper(btrim(p_order_number)) and review_token = p_token;
    if not found then raise exception 'הקישור לא תקין'; end if;
    select * into r from public.reviews where order_id = o.id;
  end if;
  if r.id is not null and not coalesce(r.edit_open, false) then
    return jsonb_build_object('coupon_code', r.coupon_code, 'already', true);
  end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then raise exception 'נא לבחור דירוג'; end if;
  if length(btrim(coalesce(p_text, ''))) < 2 then raise exception 'נא לכתוב כמה מילים'; end if;
  -- עדכון ביקורת קיימת: בלי קופון חדש, חוזרת לאישור
  if r.id is not null then
    update public.reviews set rating = p_rating, text = left(btrim(p_text), 1500),
      display_name = left(coalesce(nullif(btrim(p_name), ''), r.display_name), 60),
      edit_open = false, approved = false
    where id = r.id;
    return jsonb_build_object('coupon_code', r.coupon_code, 'updated', true);
  end if;
  select value into s from public.site_config where key = 'settings';
  pct := coalesce((s->>'reviewCouponPercent')::numeric, 10);
  days := coalesce((s->>'reviewCouponDays')::int, 90);
  loop
    new_code := 'TODA' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    exit when not exists (select 1 from public.coupons where coupons.code = new_code);
  end loop;
  insert into public.coupons (code, kind, amount, min_order, max_uses, expires_at)
    values (new_code, 'percent', pct, 0, 1, now() + make_interval(days => days));
  if is_contact then
    insert into public.reviews (contact_phone, rating, text, display_name, city, coupon_code)
      values (c.phone, p_rating, left(btrim(p_text), 1500),
              left(coalesce(nullif(btrim(p_name), ''), nullif(split_part(coalesce(c.name, ''), ' ', 1), ''), 'לקוח'), 60), null, new_code);
    return jsonb_build_object('coupon_code', new_code, 'percent', pct, 'days', days);
  end if;
  insert into public.reviews (order_id, rating, text, display_name, city, coupon_code)
    values (o.id, p_rating, left(btrim(p_text), 1500),
            left(coalesce(nullif(btrim(p_name), ''), split_part(o.customer_name, ' ', 1)), 60), o.city, new_code);
  if o.email is not null and coalesce((s->>'customerEmails')::boolean, false) then
    begin
      perform public._send_customer_email(o, format('תודה על הביקורת! הקופון שלך: %s', new_code),
        format(E'היי %s, תודה רבה על הביקורת 🙂\n\nהקופון שלך להזמנה הבאה: %s\n%s%% הנחה, בתוקף ל-%s ימים, לשימוש אחד.\n\nלחנות: %s',
          split_part(o.customer_name, ' ', 1), new_code, pct, days, rtrim(coalesce(nullif(s->>'siteUrl', ''), 'https://www.elyashop.net'), '/')),
        'review-coupon');
    exception when others then raise warning 'coupon email failed: %', sqlerrm;
    end;
  end if;
  return jsonb_build_object('coupon_code', new_code, 'percent', pct, 'days', days);
end $function$;
