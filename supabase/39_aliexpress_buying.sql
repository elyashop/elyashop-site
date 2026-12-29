-- קנייה מאליאקספרס: קישור ישיר, מה לבחור שם, מספר הזמנה ומעקב, קליטה חלקית, וקבלה שלא נספרת פעמיים.
alter table public.variant_private add column if not exists ali_id text check (ali_id ~ '^[0-9]{8,20}$'); -- מספר המוצר, כשהקישור השמור קצר
alter table public.variant_private add column if not exists ali_option text;                              -- מה לבחור שם (צבע, דגם)
alter table public.purchase_orders add column if not exists order_no text;
alter table public.purchase_orders add column if not exists tracking text;

-- הגיע רק חלק: p_items = {"<variant_id>": כמות}
create or replace function public.po_receive_items(p_id bigint, p_items jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare po purchase_orders; it jsonb; q int; open_q int; out_items jsonb := '[]'::jsonb; left_q int := 0; got int := 0; want jsonb := coalesce(p_items, '{}'::jsonb);
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  if jsonb_typeof(want) <> 'object' then raise exception 'כמויות לא תקינות'; end if;
  select * into po from purchase_orders where id = p_id for update;
  if not found or po.status <> 'ordered' then raise exception 'ההזמנה לא פתוחה'; end if;
  for it in select * from jsonb_array_elements(po.items) loop
    open_q := greatest((it->>'qty')::int - coalesce((it->>'received')::int, 0), 0);
    q := least(greatest(coalesce((want->>(it->>'variant_id'))::int, 0), 0), open_q);
    if q > 0 then
      update variant_private set incoming = greatest(incoming - q, 0), updated_at = now() where variant_id = (it->>'variant_id')::uuid;
      update product_variants set stock = coalesce(stock, 0) + q where id = (it->>'variant_id')::uuid;
      want := want || jsonb_build_object(it->>'variant_id', (want->>(it->>'variant_id'))::int - q);
    end if;
    got := got + q;
    left_q := left_q + open_q - q;
    out_items := out_items || (it || jsonb_build_object('received', coalesce((it->>'received')::int, 0) + q));
  end loop;
  if got = 0 then raise exception 'לא נבחרה כמות שהגיעה'; end if;
  update purchase_orders set items = out_items,
    status = case when left_q = 0 then 'received' else status end,
    received_at = case when left_q = 0 then now() else received_at end
    where id = p_id;
  return case when left_q = 0 then 'received' else 'partial' end;
end $$;
revoke all on function public.po_receive_items(bigint, jsonb) from public, anon;
grant execute on function public.po_receive_items(bigint, jsonb) to authenticated;

-- קבלה מהספק: קודם משויכת להזמנה שכבר סומנה באפליקציית המלאי (60 יום אחורה), ורק השאר מתווסף ל"בדרך"
create or replace function public.receipt_apply(p_variant uuid, p_qty integer, p_cost numeric)
returns void language plpgsql security definer set search_path = public as $$
declare po purchase_orders; it jsonb; items2 jsonb; rest int := greatest(coalesce(p_qty,0),0); free int; take int; changed boolean;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  for po in select * from purchase_orders
      where status in ('ordered','received') and ordered_at > now() - interval '60 days'
        and items @> jsonb_build_array(jsonb_build_object('variant_id', p_variant::text))
      order by ordered_at for update loop
    exit when rest = 0;
    items2 := '[]'::jsonb; changed := false;
    for it in select * from jsonb_array_elements(po.items) loop
      if it->>'variant_id' = p_variant::text and rest > 0 then
        free := (it->>'qty')::int - coalesce((it->>'receipt')::int, 0);
        take := least(greatest(free, 0), rest);
        if take > 0 then
          rest := rest - take; changed := true;
          it := it || jsonb_build_object('receipt', coalesce((it->>'receipt')::int, 0) + take, 'cost', coalesce(p_cost, nullif(it->>'cost','')::numeric));
        end if;
      end if;
      items2 := items2 || jsonb_build_array(it);
    end loop;
    if changed then
      update purchase_orders set items = items2,
        total = (select sum(coalesce(nullif(x->>'cost','')::numeric, 0) * (x->>'qty')::int) from jsonb_array_elements(items2) x)
        where id = po.id;
    end if;
  end loop;
  insert into variant_private (variant_id, incoming, cost, updated_at)
  values (p_variant, rest, p_cost, now())
  on conflict (variant_id) do update
    set incoming = variant_private.incoming + rest,
        cost = coalesce(p_cost, variant_private.cost),
        updated_at = now();
end $$;
