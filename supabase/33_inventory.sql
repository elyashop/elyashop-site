-- =====================================================================
-- Elyashop — ניהול מלאי: מה מחזיקים, מה בהזמנה מראש, והזמנות מרוכזות לספק
-- מנהלים בלבד. בטוח להריץ שוב.
-- =====================================================================

-- ---------- 1. מדיניות מלאי לכל דגם ----------
-- stock_mode: keep = מחזיקים במלאי, order = מזמינים רק כשלקוח מזמין, off = לא מזמינים יותר
-- ריק = אוטומטי לפי המכירות
alter table public.variant_private add column if not exists stock_mode text;
alter table public.variant_private drop constraint if exists variant_private_stock_mode_chk;
alter table public.variant_private add constraint variant_private_stock_mode_chk
  check (stock_mode is null or stock_mode in ('keep','order','off'));
alter table public.variant_private add column if not exists min_qty integer;    -- כשיורד לזה, מזמינים
alter table public.variant_private add column if not exists target_qty integer; -- עד כמה ממלאים

-- ---------- 2. הגדרות המלאי (לא ציבורי) ----------
create table if not exists public.inventory_settings (
  id int primary key default 1 check (id = 1),
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.inventory_settings enable row level security;
drop policy if exists inventory_settings_admin on public.inventory_settings;
create policy inventory_settings_admin on public.inventory_settings for all
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.inventory_settings from anon;
grant select, insert, update on public.inventory_settings to authenticated;
insert into public.inventory_settings (id, value)
  values (1, jsonb_build_object('leadDays', 14, 'orderDay', 0, 'usdRate', 3.6, 'autoKeepMin', 3))
  on conflict (id) do nothing;

-- ---------- 3. הזמנות מהספק ----------
create table if not exists public.purchase_orders (
  id bigint generated always as identity primary key,
  status text not null default 'ordered' check (status in ('ordered','received','cancelled')),
  supplier text,
  note text,
  items jsonb not null default '[]'::jsonb,   -- [{variant_id, name, option, qty, cost, received}]
  total numeric(10,2),                         -- עלות הסחורה בשקלים (אומדן)
  ordered_at timestamptz not null default now(),
  received_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.purchase_orders enable row level security;
drop policy if exists purchase_orders_admin on public.purchase_orders;
create policy purchase_orders_admin on public.purchase_orders for all
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.purchase_orders from anon;
grant select, insert, update, delete on public.purchase_orders to authenticated;

-- שלחתי הזמנה לספק: נשמרת, והכמויות עוברות ל"בדרך"
create or replace function public.po_create(p_items jsonb, p_supplier text default null, p_note text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare it jsonb; clean jsonb := '[]'::jsonb; q int; tot numeric := 0; new_id bigint; c numeric;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'ההזמנה ריקה'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    q := (it->>'qty')::int;
    if q is null or q < 1 or q > 9999 then continue; end if;
    if not exists (select 1 from product_variants where id = (it->>'variant_id')::uuid) then continue; end if;
    c := nullif(it->>'cost', '')::numeric;
    clean := clean || jsonb_build_object('variant_id', it->>'variant_id', 'name', it->>'name', 'option', it->>'option',
                                         'qty', q, 'cost', c, 'received', 0);
    tot := tot + coalesce(c, 0) * q;
    insert into variant_private (variant_id, incoming, updated_at) values ((it->>'variant_id')::uuid, q, now())
      on conflict (variant_id) do update set incoming = variant_private.incoming + q, updated_at = now();
  end loop;
  if jsonb_array_length(clean) = 0 then raise exception 'ההזמנה ריקה'; end if;
  insert into purchase_orders (supplier, note, items, total)
    values (nullif(btrim(coalesce(p_supplier,'')), ''), nullif(btrim(coalesce(p_note,'')), ''), clean, tot)
    returning id into new_id;
  return new_id;
end $$;

-- ההזמנה הגיעה: כל שורה עוברת מ"בדרך" למלאי
create or replace function public.po_receive(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare po purchase_orders; it jsonb; q int; out_items jsonb := '[]'::jsonb;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  select * into po from purchase_orders where id = p_id for update;
  if not found or po.status <> 'ordered' then raise exception 'ההזמנה לא פתוחה'; end if;
  for it in select * from jsonb_array_elements(po.items) loop
    q := (it->>'qty')::int - coalesce((it->>'received')::int, 0);
    if q > 0 then
      update variant_private set incoming = greatest(incoming - q, 0), updated_at = now()
        where variant_id = (it->>'variant_id')::uuid;
      update product_variants set stock = coalesce(stock, 0) + q where id = (it->>'variant_id')::uuid;
    end if;
    out_items := out_items || (it || jsonb_build_object('received', (it->>'qty')::int));
  end loop;
  update purchase_orders set status = 'received', received_at = now(), items = out_items where id = p_id;
end $$;

-- ביטול הזמנה שלא הגיעה: מוריד את הכמויות מ"בדרך"
create or replace function public.po_cancel(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare po purchase_orders; it jsonb; q int;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  select * into po from purchase_orders where id = p_id for update;
  if not found or po.status <> 'ordered' then raise exception 'ההזמנה לא פתוחה'; end if;
  for it in select * from jsonb_array_elements(po.items) loop
    q := (it->>'qty')::int - coalesce((it->>'received')::int, 0);
    if q > 0 then
      update variant_private set incoming = greatest(incoming - q, 0), updated_at = now()
        where variant_id = (it->>'variant_id')::uuid;
    end if;
  end loop;
  update purchase_orders set status = 'cancelled' where id = p_id;
end $$;

revoke all on function public.po_create(jsonb, text, text) from public, anon;
revoke all on function public.po_receive(bigint) from public, anon;
revoke all on function public.po_cancel(bigint) from public, anon;
grant execute on function public.po_create(jsonb, text, text) to authenticated;
grant execute on function public.po_receive(bigint) to authenticated;
grant execute on function public.po_cancel(bigint) to authenticated;
