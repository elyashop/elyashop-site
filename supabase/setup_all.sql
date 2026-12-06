-- Elyashop: הקמה מלאה בהרצה אחת (מבנה + מוצרים + שדרוג v2 + הגדרת מנהל)

-- =====================================================================
-- Elyashop — מבנה בסיס הנתונים
-- להריץ פעם אחת ב-Supabase: SQL Editor > New query > הדבק > Run
-- =====================================================================

-- ---------- מנהלים ----------
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- ---------- מוצרים ----------
create table if not exists public.products (
  id text primary key,
  name text not null,
  description text not null default '',
  color text,
  shape text,
  image_url text,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.products(id) on delete cascade,
  option text not null,
  price numeric(10,2) not null check (price >= 0),
  sku text unique,
  image_url text,
  stock int,                         -- ריק = לא מנהלים מלאי
  sort_order int not null default 0,
  active boolean not null default true
);
create index if not exists product_variants_product_idx on public.product_variants(product_id);

-- ---------- הגדרות ותוכן האתר ----------
-- key = 'settings' | 'content' | 'faq' | 'testimonials'
create table if not exists public.site_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- ---------- קופונים ----------
create table if not exists public.coupons (
  code text primary key check (code = upper(code)),
  kind text not null check (kind in ('percent','fixed')),
  amount numeric(10,2) not null check (amount > 0),
  min_order numeric(10,2) not null default 0,
  max_uses int,
  used_count int not null default 0,
  expires_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------- הזמנות ----------
create table if not exists public.orders (
  id bigint generated always as identity primary key,
  order_number text unique,
  created_at timestamptz not null default now(),
  customer_name text not null,
  phone text not null,
  address text not null,
  notes text,
  items jsonb not null,
  items_total numeric(10,2) not null,
  discount numeric(10,2) not null default 0,
  coupon_code text,
  shipping numeric(10,2) not null,
  total numeric(10,2) not null,
  status text not null default 'new'
    check (status in ('new','confirmed','paid','shipped','delivered','cancelled')),
  admin_notes text
);
create index if not exists orders_created_idx on public.orders(created_at desc);

-- =====================================================================
-- הרשאות (RLS): לקוחות רק קוראים מוצרים ותוכן. הזמנות נוצרות דרך
-- פונקציה בשרת שמחשבת את המחיר בעצמה, כך שאי אפשר לזייף מחיר.
-- =====================================================================
alter table public.admins enable row level security;
alter table public.products enable row level security;
alter table public.product_variants enable row level security;
alter table public.site_config enable row level security;
alter table public.coupons enable row level security;
alter table public.orders enable row level security;

drop policy if exists admins_self on public.admins;
create policy admins_self on public.admins for select using (user_id = auth.uid());

drop policy if exists products_read on public.products;
create policy products_read on public.products for select using (active or public.is_admin());
drop policy if exists products_admin on public.products;
create policy products_admin on public.products for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists variants_read on public.product_variants;
create policy variants_read on public.product_variants for select using (active or public.is_admin());
drop policy if exists variants_admin on public.product_variants;
create policy variants_admin on public.product_variants for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists config_read on public.site_config;
create policy config_read on public.site_config for select using (true);
drop policy if exists config_admin on public.site_config;
create policy config_admin on public.site_config for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists coupons_admin on public.coupons;
create policy coupons_admin on public.coupons for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists orders_admin on public.orders;
create policy orders_admin on public.orders for all using (public.is_admin()) with check (public.is_admin());

-- =====================================================================
-- פונקציות לחנות
-- =====================================================================

-- חישוב הנחה מקופון (פנימי)
create or replace function public._coupon_discount(p_code text, p_subtotal numeric)
returns table(code text, discount numeric, message text)
language plpgsql stable security definer set search_path = public
as $$
declare c public.coupons;
begin
  if p_code is null or btrim(p_code) = '' then
    return query select null::text, 0::numeric, null::text; return;
  end if;
  select * into c from public.coupons where coupons.code = upper(btrim(p_code));
  if not found or not c.active then
    return query select null::text, 0::numeric, 'קוד הקופון לא תקף'::text; return;
  end if;
  if c.expires_at is not null and c.expires_at < now() then
    return query select null::text, 0::numeric, 'פג תוקף הקופון'::text; return;
  end if;
  if c.max_uses is not null and c.used_count >= c.max_uses then
    return query select null::text, 0::numeric, 'הקופון כבר נוצל'::text; return;
  end if;
  if p_subtotal < c.min_order then
    return query select null::text, 0::numeric,
      ('הקופון תקף בהזמנה מעל ₪' || rtrim(rtrim(c.min_order::text, '0'), '.'))::text; return;
  end if;
  return query select c.code,
    least(p_subtotal, round(case when c.kind = 'percent' then p_subtotal * c.amount / 100 else c.amount end, 2)),
    'הקופון הופעל'::text;
end $$;

-- בדיקת קופון מהאתר
create or replace function public.check_coupon(p_code text, p_subtotal numeric)
returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object('valid', d.code is not null, 'code', d.code,
                            'discount', d.discount, 'message', d.message)
  from public._coupon_discount(p_code, p_subtotal) d;
$$;

-- יצירת הזמנה: המחירים נלקחים מבסיס הנתונים, לא מהדפדפן
create or replace function public.place_order(p_items jsonb, p_customer jsonb, p_coupon text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public
as $$
declare
  it jsonb;
  v record;
  q int;
  lines jsonb := '[]'::jsonb;
  subtotal numeric := 0;
  disc record;
  ship_cost numeric;
  free_from numeric;
  shipping numeric;
  s jsonb;
  o public.orders;
  n text := btrim(coalesce(p_customer->>'name', ''));
  ph text := btrim(coalesce(p_customer->>'phone', ''));
  ad text := btrim(coalesce(p_customer->>'address', ''));
  nt text := nullif(btrim(coalesce(p_customer->>'notes', '')), '');
begin
  if length(n) < 2 or length(n) > 100 then raise exception 'נא למלא שם מלא'; end if;
  if regexp_replace(ph, '[^0-9]', '', 'g') !~ '^(0|972)[0-9]{8,9}$' then raise exception 'מספר טלפון לא תקין'; end if;
  if length(ad) < 3 or length(ad) > 300 then raise exception 'נא למלא כתובת'; end if;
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
    if v.stock is not null and v.stock < q then
      raise exception 'אין מספיק במלאי: % (%)', v.name, v.option;
    end if;
    lines := lines || jsonb_build_object('variant_id', v.id, 'name', v.name, 'option', v.option,
                                         'sku', v.sku, 'price', v.price, 'qty', q);
    subtotal := subtotal + v.price * q;
  end loop;

  select * into disc from public._coupon_discount(p_coupon, subtotal);
  if p_coupon is not null and btrim(p_coupon) <> '' and disc.code is null then
    raise exception '%', disc.message;
  end if;

  select value into s from public.site_config where key = 'settings';
  ship_cost := coalesce((s->>'shippingCost')::numeric, 35);
  free_from := coalesce((s->>'freeShippingFrom')::numeric, 250);
  shipping := case when subtotal - disc.discount >= free_from then 0 else ship_cost end;

  insert into public.orders (customer_name, phone, address, notes, items, items_total,
                             discount, coupon_code, shipping, total)
  values (n, ph, ad, nt, lines, subtotal, disc.discount, disc.code, shipping,
          subtotal - disc.discount + shipping)
  returning * into o;

  update public.orders set order_number = 'E' || (1000 + o.id)::text where id = o.id
  returning * into o;

  if disc.code is not null then
    update public.coupons set used_count = used_count + 1 where code = disc.code;
  end if;

  -- הורדת מלאי למוצרים שמנהלים להם מלאי
  update public.product_variants pv set stock = pv.stock - (l->>'qty')::int
    from jsonb_array_elements(lines) l
    where pv.id = (l->>'variant_id')::uuid and pv.stock is not null;

  return jsonb_build_object('order_number', o.order_number, 'items', o.items,
    'items_total', o.items_total, 'discount', o.discount, 'coupon_code', o.coupon_code,
    'shipping', o.shipping, 'total', o.total);
end $$;

revoke all on function public.place_order(jsonb, jsonb, text) from public;
revoke all on function public.check_coupon(text, numeric) from public;
revoke all on function public._coupon_discount(text, numeric) from public, anon, authenticated;
grant execute on function public.place_order(jsonb, jsonb, text) to anon, authenticated;
grant execute on function public.check_coupon(text, numeric) to anon, authenticated;
grant execute on function public.is_admin() to anon, authenticated;

-- הרשאות טבלה בסיסיות (RLS שלמעלה הוא מה שבאמת מגביל)
grant usage on schema public to anon, authenticated;
grant select on public.products, public.product_variants, public.site_config to anon;
grant select, insert, update, delete on public.products, public.product_variants,
  public.site_config, public.coupons, public.orders to authenticated;
grant select on public.admins to authenticated;

-- Elyashop — נתוני פתיחה (מוצרים, תוכן, הגדרות). להריץ אחרי 01_schema.sql

insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('switch-light-white-rect','מתג תאורה — לבן מלבן 120×72','מתג מגע לבן, שליטה באפליקציה, ללא קו אפס','לבן','מלבן 120×72','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%9C%D7%91%D7%9F%20%D7%9C%D7%97%D7%A6%D7%9F%201.jpg',0) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-white-rect','1 לחצן',120,'SW-W-RECT-1','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%9C%D7%91%D7%9F%20%D7%9C%D7%97%D7%A6%D7%9F%201.jpg',0) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-white-rect','2 לחצנים',140,'SW-W-RECT-2','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%9C%D7%91%D7%9F%202%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',1) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-white-rect','3 לחצנים',160,'SW-W-RECT-3','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%9C%D7%91%D7%9F%203%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',2) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-white-rect','4 לחצנים',180,'SW-W-RECT-4','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%9C%D7%91%D7%9F%204%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',3) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('switch-light-black-rect','מתג תאורה — שחור מלבן 120×72','מתג מגע שחור, שליטה באפליקציה','שחור','מלבן 120×72','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%A9%D7%97%D7%95%D7%A8%20%D7%9C%D7%97%D7%A6%D7%9F%201.jpg',1) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-black-rect','1 לחצן',120,'SW-B-RECT-1','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%A9%D7%97%D7%95%D7%A8%20%D7%9C%D7%97%D7%A6%D7%9F%201.jpg',0) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-black-rect','2 לחצנים',140,'SW-B-RECT-2','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%A9%D7%97%D7%95%D7%A8%202%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',1) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-black-rect','3 לחצנים',160,'SW-B-RECT-3','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%A9%D7%97%D7%95%D7%A8%203%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',2) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-black-rect','4 לחצנים',180,'SW-B-RECT-4','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9E%D7%9C%D7%91%D7%9F%20%D7%A9%D7%97%D7%95%D7%A8%204%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',3) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('switch-light-white-square','מתג תאורה — לבן ריבוע','מתג קיר ריבועי לבן','לבן','ריבוע','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%A8%D7%99%D7%91%D7%95%D7%A2%20%D7%9C%D7%91%D7%9F.jpg',2) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-white-square','1 לחצן',60,'SW-W-SQ-1','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%A8%D7%99%D7%91%D7%95%D7%A2%20%D7%9C%D7%91%D7%9F.jpg',0) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-white-square','2 לחצנים',80,'SW-W-SQ-2','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%A8%D7%99%D7%91%D7%95%D7%A2%20%D7%9C%D7%91%D7%9F.jpg',1) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-white-square','3 לחצנים',100,'SW-W-SQ-3','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%A8%D7%99%D7%91%D7%95%D7%A2%20%D7%9C%D7%91%D7%9F.jpg',2) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('switch-light-white-square','4 לחצנים',120,'SW-W-SQ-4','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%A8%D7%99%D7%91%D7%95%D7%A2%20%D7%9C%D7%91%D7%9F.jpg',3) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('shutter-white-rect','מתג לתריס — לבן מלבן 120×72','בקר תריס חכם, פתיחה/עצירה/סגירה ותזמונים','לבן','מלבן 120×72','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%AA%D7%A8%D7%99%D7%A1.jpg',3) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('shutter-white-rect','תריס בלבד',120,'SH-W-RECT','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%AA%D7%A8%D7%99%D7%A1.jpg',0) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('shutter-white-rect','+ תאורה',140,'SHL-W-RECT','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%A9%D7%A7%D7%A2%20+%D7%AA%D7%90%D7%95%D7%A8%D7%94%20%D7%9C%D7%91%D7%9F.jpg',1) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('shutter-white-rect','+ 2 תאורות',160,'SH2L-W-RECT','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%97%D7%9B%D7%9D%20%D7%9C%D7%AA%D7%A8%D7%99%D7%A1%20+%202%20%D7%AA%D7%90%D7%95%D7%A8%D7%94.jpg',2) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('shutter-black-rect','מתג לתריס — שחור מלבן 120×72','בקר תריס חכם, גרסת שחור','שחור','מלבן 120×72','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%AA%D7%A8%D7%99%D7%A1%20%D7%A9%D7%97%D7%95%D7%A8.jpg',4) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('shutter-black-rect','תריס בלבד',120,'SH-B-RECT','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%AA%D7%A8%D7%99%D7%A1%20%D7%A9%D7%97%D7%95%D7%A8.jpg',0) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('shutter-black-rect','+ תאורה',140,'SHL-B-RECT','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%AA%D7%A8%D7%99%D7%A1%20+%20%D7%AA%D7%90%D7%95%D7%A8%D7%94%20%D7%A9%D7%97%D7%95%D7%A8.jpg',1) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('shutter-black-rect','+ 2 תאורות',160,'SH2L-B-RECT','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%AA%D7%A8%D7%99%D7%A1%20+%202%20%D7%AA%D7%90%D7%95%D7%A8%D7%94%20%D7%A9%D7%97%D7%95%D7%A8.jpg',2) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('boiler','מתג חכם לדוד','שליטה בטיימרים והפעלה מהירה','שחור/לבן','עומד/שוכב','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%93%D7%95%D7%93%20%D7%A8%D7%92%D7%99%D7%9C.jpg',5) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('boiler','דוד רגיל',120,'BOILER-NORMAL','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%93%D7%95%D7%93%20%D7%A8%D7%92%D7%99%D7%9C.jpg',0) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('boiler','שחור שוכב',140,'BOILER-BLACK-H','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9C%D7%93%D7%95%D7%93%20%D7%A9%D7%95%D7%9B%D7%91%20%D7%A9%D7%97%D7%95%D7%A8.jpg',1) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('rf-toggle','מתג מתחלף RF','מתגי RF אלחוטיים',null,null,'https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9E%D7%AA%D7%97%D7%9C%D7%A3%202%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',6) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('rf-toggle','לחצן אחד',40,'RF-1','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9E%D7%AA%D7%97%D7%9C%D7%A3%20%D7%9C%D7%97%D7%A6%D7%9F%20%D7%90%D7%97%D7%93.jpg',0) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('rf-toggle','2 לחצנים',60,'RF-2','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9E%D7%AA%D7%97%D7%9C%D7%A3%202%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',1) on conflict (sku) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('rf-toggle','3 לחצנים',80,'RF-3','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%9E%D7%AA%D7%92%20%D7%9E%D7%AA%D7%97%D7%9C%D7%A3%203%20%D7%9C%D7%97%D7%A6%D7%A0%D7%99%D7%9D.jpg',2) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('ir-remote','שלט חכם למזגן (IR)','שלט IR למזגן ומכשירים נוספים',null,null,'https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%A9%D7%9C%D7%98%20%D7%97%D7%9B%D7%9D%20%D7%9C%D7%9E%D7%96%D7%92%D7%9F.jpeg',7) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('ir-remote','דגם סטנדרטי',70,'IR-STD','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%A9%D7%9C%D7%98%20%D7%97%D7%9B%D7%9D%20%D7%9C%D7%9E%D7%96%D7%92%D7%9F.jpeg',0) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('smart-plug-shabbat','שעון שבת חכם — שקע Wi‑Fi','תזמונים שבועיים/שבת',null,null,'https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%A9%D7%A2%D7%95%D7%9F%20%D7%A9%D7%91%D7%AA.jpg',8) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('smart-plug-shabbat','דגם סטנדרטי',80,'PLUG-SHABBAT','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%A9%D7%A2%D7%95%D7%9F%20%D7%A9%D7%91%D7%AA.jpg',0) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('sensor-smoke','גלאי עשן חכם Wi‑Fi','התראות קוליות ואפליקציה',null,null,'https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%92%D7%9C%D7%90%D7%99%20%D7%A2%D7%A9%D7%9F%20%D7%97%D7%9B%D7%9D.jpeg',9) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('sensor-smoke','דגם סטנדרטי',80,'SMOKE-STD','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%92%D7%9C%D7%90%D7%99%20%D7%A2%D7%A9%D7%9F%20%D7%97%D7%9B%D7%9D.jpeg',0) on conflict (sku) do nothing;
insert into public.products (id,name,description,color,shape,image_url,sort_order) values ('sensor-temp-humidity','חיישן טמפרטורה ולחות — תצוגה','מסך תצוגה וחיבור לאפליקציה',null,null,'https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%97%D7%99%D7%99%D7%A9%D7%9F%20%D7%98%D7%9E%D7%A4%D7%A8%D7%98%D7%95%D7%A8%D7%94%20%D7%95%D7%9C%D7%97%D7%95%D7%AA.jpeg',10) on conflict (id) do nothing;
insert into public.product_variants (product_id,option,price,sku,image_url,sort_order) values ('sensor-temp-humidity','דגם סטנדרטי',70,'TH-DISPLAY','https://raw.githubusercontent.com/elyashop/elyashop-images/main/%D7%97%D7%99%D7%99%D7%A9%D7%9F%20%D7%98%D7%9E%D7%A4%D7%A8%D7%98%D7%95%D7%A8%D7%94%20%D7%95%D7%9C%D7%97%D7%95%D7%AA.jpeg',0) on conflict (sku) do nothing;
insert into public.site_config (key,value) values ('settings', '{"storeName":"Elyashop","whatsapp":"972796948073","whatsappDisplay":"079-694-8073","shippingCost":35,"freeShippingFrom":250,"currency":"₪"}'::jsonb) on conflict (key) do nothing;
insert into public.site_config (key,value) values ('content', '{"logoMain":"Elyashop","logoSub":"מתגים חכמים ובית חכם","heroTitle":"מתגים חכמים לבית המודרני שלכם","heroDesc":"גלו את עולם הבית החכם עם מתגים מתקדמים לתאורה, תריסים, דודים ועוד. שליטה מהאפליקציה, תזמונים חכמים והתקנה פשוטה.","feature1":"✅ אחריות מלאה","feature2":"🚚 משלוח מהיר","feature3":"💬 תמיכה בוואטסאפ","productsTitle":"המוצרים שלנו","addToCartText":"הוסף לסל","testimonialsTitle":"מה הלקוחות שלנו אומרים?","faqTitle":"שאלות נפוצות","orderButtonText":"📱 שלח הזמנה בוואטסאפ","footerDesc":"מומחים בציוד בית חכם ומתגים מתקדמים","footerHours":"🕒 א''-ה'' 9:00-18:00","copyright":"© 2026 Elyashop - כל הזכויות שמורות"}'::jsonb) on conflict (key) do nothing;
insert into public.site_config (key,value) values ('faq', '[{"q":"האם צריך חשמלאי להתקנה?","a":"לא! ההתקנה פשוטה וניתן לבצע אותה בעצמכם תוך 10-15 דקות למתג. יש הדרכה מלאה בעברית."},{"q":"האם צריך קו אפס?","a":"לא צריך! המתגים שלנו עובדים עם התשתית החשמלית הקיימת שלכם. זה בדיוק היתרון - אין צורך בשיפוצים או שינויים בחיווט."},{"q":"האם זה תואם לשומרי שבת?","a":"בהחלט! המתגים כוללים תזמונים אוטומטיים לשבת וחג שמתעדכנים לפי זמני הדלקת נרות באזור שלכם. מגדירים פעם אחת והכל עובד אוטומטית."},{"q":"איזו אפליקציה צריך?","a":"Tuya Smart או Smart Life - שתיהן בעברית, חינמיות, וקלות לשימוש. ניתן להוריד מה-App Store או Google Play."},{"q":"יש אחריות?","a":"כן! אחריות מלאה על כל המוצרים + תמיכה טכנית בעברית בוואטסאפ."},{"q":"האם אפשר לשלוט במתגים כשאני לא בבית?","a":"כן! ברגע שהמתגים מחוברים לרשת ה-WiFi, אתם יכולים לשלוט בהם מכל מקום בעולם דרך האפליקציה."},{"q":"כמה מתגים אני צריך?","a":"זה תלוי בגודל הבית ובצרכים שלכם. רוב האנשים מתחילים עם 3-4 מתגים במקומות מרכזיים (סלון, מטבח, חדר שינה) ומוסיפים בהמשך."}]'::jsonb) on conflict (key) do nothing;
insert into public.site_config (key,value) values ('testimonials', '[{"text":"האמת שלא ידעתי שזה יהיה פשוט כל כך! התקנתי 3 מתגים חכמים לתאורה בבית והכל עבד מושלם מהיום הראשון. פשוט שדרג את הבית לגמרי!","author":"דני","location":"תל אביב"},{"text":"קניתי דונגל חכם לתריסים – והחוויה הייתה מושלמת. ההתקנה לקחה 10 דקות, הכל עבד ישר.","author":"איתן","location":"ירושלים"},{"text":"רכשתי כמה מתגים חכמים למטבח ולסלון, והם פשוט שדרגו את הבית לגמרי!","author":"נועה","location":"חולון"}]'::jsonb) on conflict (key) do nothing;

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

insert into public.admins (user_id)
select id from auth.users where email = 'elyashop.service@gmail.com'
on conflict do nothing;
