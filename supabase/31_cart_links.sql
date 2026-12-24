-- קישורים קצרים לסל: elyashop.net/c?k=CODE פותח את עמוד התשלום עם המוצרים והקופון.
create table if not exists public.cart_links (
    code text primary key,
    add text not null,
    coupon text,
    phone text,
    created_at timestamptz not null default now()
);
alter table public.cart_links enable row level security;
drop policy if exists cart_links_admin on public.cart_links;
create policy cart_links_admin on public.cart_links for all using (is_admin()) with check (is_admin());
grant select, insert, update, delete on public.cart_links to authenticated;

-- קריאה ציבורית לפי קוד בלבד (בלי אפשרות לרשום את כל הקישורים).
create or replace function public.get_cart_link(p_code text)
returns json language sql stable security definer set search_path = public as $$
    select json_build_object('add', add, 'coupon', coupon) from public.cart_links where code = upper(trim(p_code)) limit 1;
$$;
revoke all on function public.get_cart_link(text) from public;
grant execute on function public.get_cart_link(text) to anon, authenticated;

-- 32: הקישור פעיל עד שאחת ההזמנות שנוצרו ממנו שולמה.
alter table public.cart_links add column if not exists orders text[] not null default '{}';
create or replace function public.get_cart_link(p_code text)
returns json language sql stable security definer set search_path = public as $$
    select json_build_object('add', l.add, 'coupon', l.coupon,
        'paid', exists (select 1 from public.orders o where o.order_number = any(l.orders) and o.paid_at is not null))
    from public.cart_links l where l.code = upper(trim(p_code)) limit 1;
$$;
create or replace function public.cart_link_order(p_code text, p_order text)
returns void language sql security definer set search_path = public as $$
    update public.cart_links set orders = array_append(orders, p_order)
    where code = upper(trim(p_code)) and not (p_order = any(orders)) and cardinality(orders) < 50
      and exists (select 1 from public.orders o where o.order_number = p_order and o.created_at > now() - interval '1 hour');
$$;
revoke all on function public.cart_link_order(text, text) from public;
grant execute on function public.cart_link_order(text, text) to anon, authenticated;
