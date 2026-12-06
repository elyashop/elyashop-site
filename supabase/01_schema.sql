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
