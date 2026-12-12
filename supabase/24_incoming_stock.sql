-- כמות "בדרך" לכל דגם (הוזמן מהספק ועוד לא הגיע), פרטי למנהל בלבד.
alter table public.variant_private add column if not exists incoming integer not null default 0;

-- הוצאה מקבלה: מוסיף לכמות שבדרך ומעדכן עלות (מחיר לפני הנחה, בשקלים)
create or replace function public.receipt_apply(p_variant uuid, p_qty integer, p_cost numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  insert into variant_private (variant_id, incoming, cost, updated_at)
  values (p_variant, greatest(coalesce(p_qty,0),0), p_cost, now())
  on conflict (variant_id) do update
    set incoming = variant_private.incoming + greatest(coalesce(p_qty,0),0),
        cost = coalesce(p_cost, variant_private.cost),
        updated_at = now();
end $$;

-- הסחורה הגיעה: מעביר מ"בדרך" למלאי
create or replace function public.receive_incoming(p_variant uuid, p_qty integer)
returns integer language plpgsql security definer set search_path = public as $$
declare q integer; s integer;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  select least(greatest(coalesce(p_qty, incoming), 0), incoming) into q from variant_private where variant_id = p_variant for update;
  if q is null or q = 0 then return null; end if;
  update variant_private set incoming = incoming - q, updated_at = now() where variant_id = p_variant;
  update product_variants set stock = coalesce(stock, 0) + q where id = p_variant returning stock into s;
  return s;
end $$;
revoke all on function public.receipt_apply(uuid, integer, numeric) from public, anon;
revoke all on function public.receive_incoming(uuid, integer) from public, anon;
grant execute on function public.receipt_apply(uuid, integer, numeric) to authenticated;
grant execute on function public.receive_incoming(uuid, integer) to authenticated;
