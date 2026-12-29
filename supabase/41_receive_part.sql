-- הגיע חלק מהכמות: קודם נסגר מה שנכנס מקבלות, והשאר נרשם בהזמנות הפתוחות מהספק (הישנה קודם), כדי שלא ייספר פעמיים במלאי.
create or replace function public.receive_incoming(p_variant uuid, p_qty integer)
returns integer language plpgsql security definer set search_path = public as $$
declare q integer; s integer; inc integer; open_q integer; rest integer; take integer; po purchase_orders; it jsonb; items2 jsonb; left_q integer; changed boolean;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  select incoming into inc from variant_private where variant_id = p_variant for update;
  q := least(greatest(coalesce(p_qty, inc), 0), inc);
  if q is null or q = 0 then return null; end if;
  select coalesce(sum(greatest((x->>'qty')::int - coalesce((x->>'received')::int, 0), 0)), 0) into open_q
    from purchase_orders p, jsonb_array_elements(p.items) x where p.status = 'ordered' and x->>'variant_id' = p_variant::text;
  rest := greatest(q - greatest(inc - open_q, 0), 0);
  for po in select * from purchase_orders where status = 'ordered' and items @> jsonb_build_array(jsonb_build_object('variant_id', p_variant::text)) order by ordered_at for update loop
    exit when rest = 0;
    items2 := '[]'::jsonb; left_q := 0; changed := false;
    for it in select * from jsonb_array_elements(po.items) loop
      if it->>'variant_id' = p_variant::text then
        take := least(rest, greatest((it->>'qty')::int - coalesce((it->>'received')::int, 0), 0));
        if take > 0 then rest := rest - take; changed := true; it := it || jsonb_build_object('received', coalesce((it->>'received')::int, 0) + take); end if;
      end if;
      left_q := left_q + greatest((it->>'qty')::int - coalesce((it->>'received')::int, 0), 0);
      items2 := items2 || jsonb_build_array(it);
    end loop;
    if changed then
      update purchase_orders set items = items2, status = case when left_q = 0 then 'received' else status end,
        received_at = case when left_q = 0 then now() else received_at end where id = po.id;
    end if;
  end loop;
  update variant_private set incoming = incoming - q, updated_at = now() where variant_id = p_variant;
  update product_variants set stock = coalesce(stock, 0) + q where id = p_variant returning stock into s;
  return s;
end $$;
revoke all on function public.receive_incoming(uuid, integer) from public, anon;
grant execute on function public.receive_incoming(uuid, integer) to authenticated;
