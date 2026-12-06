-- =====================================================================
-- Elyashop — מידע פרטי על ספקים, מלאי מוסתר, התראות מלאי, ביקורות וקופונים
-- להריץ פעם אחת, אחרי 09. בטוח להריץ שוב.
-- =====================================================================

-- ---------- 1. מידע פרטי לכל דגם: קישור לספק, עלות, הערות (רק למנהל) ----------
create table if not exists public.variant_private (
  variant_id uuid primary key references public.product_variants(id) on delete cascade,
  supplier_url text,
  cost numeric(10,2),
  notes text,
  updated_at timestamptz not null default now()
);
alter table public.variant_private enable row level security;
drop policy if exists variant_private_admin on public.variant_private;
create policy variant_private_admin on public.variant_private for all
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.variant_private from anon;
grant select, insert, update, delete on public.variant_private to authenticated;

-- ---------- 2. המלאי מוסתר מהלקוחות ----------
-- הגולשים יכולים לקרוא רק את העמודות האלה. המלאי נשאר גלוי רק למנהל.
revoke select on public.product_variants from anon;
grant select (id, product_id, option, price, compare_at_price, sku, image_url, sort_order, active)
  on public.product_variants to anon;

-- ---------- 3. התראות מלאי ----------
alter table public.orders add column if not exists stock_alert jsonb not null default '[]'::jsonb;
update public.site_config set value = jsonb_build_object('lowStockThreshold', 2) || value where key = 'settings';

-- הזמנה: לא נחסמת בגלל מלאי, ושומרת התראות מלאי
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
  alerts jsonb := '[]'::jsonb;
  low int;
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
  low := coalesce((s->>'lowStockThreshold')::int, 2);
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'הסל ריק'; end if;
  if jsonb_array_length(p_items) > 50 then raise exception 'יותר מדי פריטים'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    q := (it->>'qty')::int;
    if q is null or q < 1 or q > 99 then raise exception 'כמות לא תקינה'; end if;
    select pv.id, pv.option, pv.price, pv.sku, pv.stock, p.name into v
      from public.product_variants pv join public.products p on p.id = pv.product_id
      where pv.id = (it->>'variant_id')::uuid and pv.active and p.active;
    if not found then raise exception 'מוצר לא זמין יותר, נא לרענן את הדף'; end if;
    -- הלקוח לא יודע על המלאי: ההזמנה עוברת, ואתה מקבל התראה
    if v.stock is not null and (v.stock < q or v.stock - q <= low) then
      alerts := alerts || jsonb_build_object('name', v.name, 'option', v.option, 'sku', v.sku,
        'stock_before', v.stock, 'qty', q, 'kind', case when v.stock < q then 'short' else 'low' end);
    end if;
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
                             items, items_total, discount, coupon_code, shipping, total, stock_alert)
  values (n, ph, em, dl, nullif(ct,''), nullif(st,''),
          case when dl = 'pickup' then 'איסוף עצמי' else btrim(concat_ws(', ', nullif(st,''), nullif(ct,''))) end,
          nt, lines, subtotal, disc.discount, disc.code, shipping, subtotal - disc.discount + shipping, alerts)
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

-- מייל אזהרה אליך כשהוזמן מוצר שחסר או כמעט נגמר
create or replace function public._notify_stock_alert()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare s jsonb; api_key text; rows text;
begin
  if old.order_number is not null or new.order_number is null or new.stock_alert = '[]'::jsonb then return new; end if;
  begin
    select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
    if api_key is null then return new; end if;
    select value into s from public.site_config where key = 'settings';
    select string_agg(format('<li>%s · %s (%s): במלאי היו %s, הוזמנו %s%s</li>',
        public._h(a->>'name'), public._h(a->>'option'), public._h(coalesce(a->>'sku', '')),
        a->>'stock_before', a->>'qty',
        case when a->>'kind' = 'short' then ' — <b style="color:#B42318">חסר! צריך להזמין מהספק</b>' else ' — מלאי נמוך' end), '')
      into rows from jsonb_array_elements(new.stock_alert) a;
    perform net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
      body := jsonb_build_object(
        'from', 'Elyashop <onboarding@resend.dev>',
        'to', jsonb_build_array(coalesce(nullif(s->>'notifyEmail', ''), nullif(s->>'email', ''), 'elyashop.service@gmail.com')),
        'subject', format('⚠️ מלאי: הזמנה %s כוללת מוצר %s', new.order_number,
          case when exists (select 1 from jsonb_array_elements(new.stock_alert) a where a->>'kind' = 'short') then 'שחסר במלאי' else 'שמלאי שלו נמוך' end),
        'html', format('<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px"><h3 style="margin:0 0 8px">התראת מלאי — הזמנה %s</h3><ul>%s</ul><p>הלקוח לא יודע על החוסר. אפשר לעדכן אותו מהפאנל אם צפוי עיכוב.</p></div>', new.order_number, rows)));
  exception when others then
    raise warning 'stock alert failed: %', sqlerrm;
  end;
  return new;
end $$;
revoke all on function public._notify_stock_alert() from public, anon, authenticated;
drop trigger if exists orders_stock_alert on public.orders;
create trigger orders_stock_alert after update of order_number on public.orders
  for each row execute function public._notify_stock_alert();

-- ---------- 4. ביקורות וקופון להזמנה הבאה ----------
alter table public.orders add column if not exists review_token text;
update public.orders set review_token = replace(gen_random_uuid()::text, '-', '') where review_token is null;
alter table public.orders alter column review_token set default replace(gen_random_uuid()::text, '-', '');

create table if not exists public.reviews (
  id bigint generated always as identity primary key,
  order_id bigint unique references public.orders(id) on delete set null,
  rating int not null check (rating between 1 and 5),
  text text not null check (length(text) between 2 and 1500),
  display_name text not null check (length(display_name) between 1 and 60),
  city text,
  approved boolean not null default false,
  coupon_code text,
  created_at timestamptz not null default now()
);
alter table public.reviews enable row level security;
drop policy if exists reviews_public_read on public.reviews;
create policy reviews_public_read on public.reviews for select using (approved or public.is_admin());
drop policy if exists reviews_admin on public.reviews;
create policy reviews_admin on public.reviews for all using (public.is_admin()) with check (public.is_admin());
revoke all on public.reviews from anon;
grant select (id, rating, text, display_name, city, created_at) on public.reviews to anon;
grant select, update, delete on public.reviews to authenticated;

update public.site_config set value = jsonb_build_object('reviewCouponPercent', 10, 'reviewCouponDays', 90) || value where key = 'settings';

-- מה הלקוח רואה כשסורק את ה-QR
create or replace function public.review_info(p_order_number text, p_token text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare o public.orders; r public.reviews; s jsonb;
begin
  select * into o from public.orders where upper(order_number) = upper(btrim(p_order_number)) and review_token = p_token;
  if not found then return null; end if;
  select * into r from public.reviews where order_id = o.id;
  select value into s from public.site_config where key = 'settings';
  return jsonb_build_object('first_name', split_part(o.customer_name, ' ', 1), 'city', o.city,
    'items', (select jsonb_agg(distinct i->>'name') from jsonb_array_elements(o.items) i),
    'reviewed', r.id is not null, 'coupon_code', r.coupon_code,
    'percent', coalesce((s->>'reviewCouponPercent')::numeric, 10),
    'days', coalesce((s->>'reviewCouponDays')::int, 90));
end $$;
revoke all on function public.review_info(text, text) from public;
grant execute on function public.review_info(text, text) to anon, authenticated;

-- שליחת ביקורת: נשמרת לאישור שלך, והלקוח מקבל קופון אישי חד-פעמי
create or replace function public.submit_review(p_order_number text, p_token text, p_rating int, p_text text, p_name text)
returns jsonb
language plpgsql volatile security definer set search_path = public
as $$
declare o public.orders; s jsonb; new_code text; pct numeric; days int; r public.reviews;
begin
  select * into o from public.orders where upper(order_number) = upper(btrim(p_order_number)) and review_token = p_token;
  if not found then raise exception 'הקישור לא תקין'; end if;
  select * into r from public.reviews where order_id = o.id;
  if found then return jsonb_build_object('coupon_code', r.coupon_code, 'already', true); end if;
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
  insert into public.reviews (order_id, rating, text, display_name, city, coupon_code)
    values (o.id, p_rating, left(btrim(p_text), 1500),
            left(coalesce(nullif(btrim(p_name), ''), split_part(o.customer_name, ' ', 1)), 60), o.city, new_code);
  -- הקופון גם במייל, אם ללקוח יש אימייל והמיילים ללקוחות מופעלים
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
revoke all on function public.submit_review(text, text, int, text, text) from public;
grant execute on function public.submit_review(text, text, int, text, text) to anon, authenticated;

-- ---------- 5. קישור מעקב בלי .html ----------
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
    '{statusLink}', site || '/track?o=' || coalesce(o.order_number, '')),
    '{store}', coalesce(s->>'storeName', 'Elyashop')),
    '{whatsapp}', coalesce(s->>'whatsappDisplay', '')),
    '{pickupAddress}', coalesce(nullif(s->>'pickupAddress', ''), 'נקודת האיסוף'));
end $$;
