-- 19: ביקורת + קופון תודה גם ללקוחות שקנו בוואטסאפ (בלי הזמנה באתר).
-- הקישור: /review?o=C&k=<contacts.review_token>. אותו דף ביקורת, אותו קופון TODA.

alter table public.contacts add column if not exists review_token text unique default encode(extensions.gen_random_bytes(8), 'hex');
update public.contacts set review_token = encode(extensions.gen_random_bytes(8), 'hex') where review_token is null;
alter table public.reviews add column if not exists contact_phone text unique references public.contacts(phone) on delete set null;

create or replace function public.review_info(p_order_number text, p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o public.orders; r public.reviews; s jsonb; c public.contacts;
begin
  select value into s from public.site_config where key = 'settings';
  if upper(btrim(p_order_number)) = 'C' then
    select * into c from public.contacts where review_token = p_token and status = 'buyer';
    if not found then return null; end if;
    select * into r from public.reviews where contact_phone = c.phone;
    return jsonb_build_object('first_name', split_part(coalesce(c.name, ''), ' ', 1), 'city', null, 'items', null,
      'reviewed', r.id is not null, 'coupon_code', r.coupon_code,
      'percent', coalesce((s->>'reviewCouponPercent')::numeric, 10),
      'days', coalesce((s->>'reviewCouponDays')::int, 90));
  end if;
  select * into o from public.orders where upper(order_number) = upper(btrim(p_order_number)) and review_token = p_token;
  if not found then return null; end if;
  select * into r from public.reviews where order_id = o.id;
  return jsonb_build_object('first_name', split_part(o.customer_name, ' ', 1), 'city', o.city,
    'items', (select jsonb_agg(distinct i->>'name') from jsonb_array_elements(o.items) i),
    'reviewed', r.id is not null, 'coupon_code', r.coupon_code,
    'percent', coalesce((s->>'reviewCouponPercent')::numeric, 10),
    'days', coalesce((s->>'reviewCouponDays')::int, 90));
end $$;

create or replace function public.submit_review(p_order_number text, p_token text, p_rating integer, p_text text, p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
  if r.id is not null then return jsonb_build_object('coupon_code', r.coupon_code, 'already', true); end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then raise exception 'נא לבחור דירוג'; end if;
  if length(btrim(coalesce(p_text, ''))) < 2 then raise exception 'נא לכתוב כמה מילים'; end if;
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
end $$;

-- לאיזו קבוצה ההודעה: buyers = קנו, leads = מתעניינים ששאלו על מוצר מ-2025 (משא ומתן לרכישה), promo = פרסומת למי שמותר
alter table public.campaigns add column if not exists audience text not null default 'buyers' check (audience in ('buyers','leads','promo'));
update public.campaigns set audience = 'promo' where kind = 'promo';
