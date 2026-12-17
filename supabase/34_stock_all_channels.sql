-- =====================================================================
-- Elyashop — המלאי זז מכל הערוצים: אתר, וואטסאפ, הזמנה ידנית מהפאנל
-- הזמנה פעילה מורידה מהמלאי פעם אחת. ביטול מחזיר. ביטול של ביטול מוריד שוב.
-- דגם בלי מספר מלאי מתחיל להיספר מ-0 (מינוס = לקוחות שמחכים לסחורה).
-- להריץ אחרי 33. בטוח להריץ שוב.
-- =====================================================================

alter table public.orders add column if not exists stock_taken boolean not null default false;
-- הזמנות קיימות: המלאי שהזנת כבר משקף אותן
update public.orders set stock_taken = (status <> 'cancelled') where stock_taken is distinct from (status <> 'cancelled');

create or replace function public._order_stock()
returns trigger language plpgsql security definer set search_path = public as $$
declare want boolean;
begin
  if new.order_number is null then return new; end if;
  want := new.status <> 'cancelled';
  if want and not new.stock_taken then
    update product_variants pv set stock = coalesce(pv.stock, 0) - x.q
      from (select (l->>'variant_id')::uuid vid, sum((l->>'qty')::int) q
              from jsonb_array_elements(new.items) l
             where coalesce(l->>'variant_id', '') ~ '^[0-9a-f-]{36}$' group by 1) x
     where pv.id = x.vid;
    update orders set stock_taken = true where id = new.id;
  elsif not want and new.stock_taken then
    update product_variants pv set stock = coalesce(pv.stock, 0) + x.q
      from (select (l->>'variant_id')::uuid vid, sum((l->>'qty')::int) q
              from jsonb_array_elements(new.items) l
             where coalesce(l->>'variant_id', '') ~ '^[0-9a-f-]{36}$' group by 1) x
     where pv.id = x.vid;
    update orders set stock_taken = false where id = new.id;
  end if;
  return new;
end $$;
revoke all on function public._order_stock() from public, anon, authenticated;
drop trigger if exists orders_stock_take on public.orders;
create trigger orders_stock_take after insert or update of order_number, status on public.orders
  for each row execute function public._order_stock();

-- ההזמנה מהאתר כבר לא מורידה מלאי בעצמה (הטריגר עושה את זה לכל הערוצים)
do $do$
declare d text; old_line text;
begin
  select pg_get_functiondef('public.place_order(jsonb,jsonb,text)'::regprocedure) into d;
  if position('orders_stock_take' in d) > 0 then return; end if;
  old_line := 'update public.product_variants pv set stock = pv.stock - (l->>''qty'')::int';
  if position(old_line in d) = 0 then raise exception 'place_order: stock line not found'; end if;
  d := regexp_replace(d,
    'update public\.product_variants pv set stock = pv\.stock - \(l->>''qty''\)::int\s+from jsonb_array_elements\(lines\) l where pv\.id = \(l->>''variant_id''\)::uuid and pv\.stock is not null;',
    '-- המלאי יורד בטריגר orders_stock_take');
  if position('orders_stock_take' in d) = 0 then raise exception 'place_order: replace failed'; end if;
  execute d;
end $do$;
