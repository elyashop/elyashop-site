-- סלים באתר: מה מוסיפים לסל ואילו סלים לא הפכו להזמנה. בלי פרטים אישיים: רק מזהה אקראי של הסל, המוצרים והכמויות.
create table if not exists public.site_carts (
  id uuid primary key,
  items jsonb not null default '[]'::jsonb,          -- [{variant_id, qty}], המצב האחרון שלא היה ריק
  stage text not null default 'cart' check (stage in ('cart', 'checkout', 'ordered')),
  emptied boolean not null default false,            -- הלקוח רוקן את הסל בעצמו
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists site_carts_created_idx on public.site_carts (created_at desc);
alter table public.site_carts enable row level security;
revoke all on public.site_carts from anon, authenticated;
grant select on public.site_carts to authenticated;
drop policy if exists site_carts_admin on public.site_carts;
create policy site_carts_admin on public.site_carts for select to authenticated using (public.is_admin());

-- האתר מדווח דרך הפונקציה הזו בלבד. היא לא מחזירה כלום, ושומרת רק מוצרים שקיימים בחנות.
create or replace function public.track_cart(p_id uuid, p_items jsonb, p_stage text default 'cart')
returns void language plpgsql security definer set search_path = public as $$
declare v_items jsonb; v_stage text;
begin
  if p_id is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 40 then return; end if;
  v_stage := case when p_stage in ('cart', 'checkout', 'ordered') then p_stage else 'cart' end;
  select coalesce(jsonb_agg(jsonb_build_object('variant_id', v.id, 'qty', x.qty)), '[]'::jsonb) into v_items
    from (select e->>'variant_id' as vid,
                 max(case when e->>'qty' ~ '^[0-9]{1,2}$' then greatest((e->>'qty')::int, 1) else 1 end) as qty
            from jsonb_array_elements(p_items) e where jsonb_typeof(e) = 'object' group by 1) x
    join product_variants v on v.id::text = x.vid;

  if v_items = '[]'::jsonb then
    update site_carts set emptied = true, updated_at = now() where id = p_id and stage <> 'ordered';
    return;
  end if;
  -- הגנה מהצפה: עד 1,000 סלים חדשים ביום
  if not exists (select 1 from site_carts where id = p_id)
     and (select count(*) from site_carts where created_at > now() - interval '1 day') >= 1000 then return; end if;
  insert into site_carts as c (id, items, stage) values (p_id, v_items, v_stage)
  on conflict (id) do update set items = excluded.items, emptied = false, updated_at = now(),
    stage = case when c.stage = 'checkout' and excluded.stage = 'cart' then 'checkout' else excluded.stage end
    where c.stage <> 'ordered';
  -- סלים ישנים נמחקים אחרי חצי שנה
  if random() < 0.02 then delete from site_carts where updated_at < now() - interval '180 days'; end if;
end $$;
revoke all on function public.track_cart(uuid, jsonb, text) from public;
grant execute on function public.track_cart(uuid, jsonb, text) to anon, authenticated;
