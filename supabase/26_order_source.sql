-- 26: מקור הגעה להזמנה (למשל 'meta' כשהלקוח הגיע ממודעת פייסבוק/אינסטגרם)
-- האתר שומר את המקור בדפדפן ושולח אותו ב-p_customer.source. מוצג רק בניהול.
alter table public.orders add column if not exists source text;

do $mig$
declare d text; d0 text;
begin
  d := pg_get_functiondef('public.place_order(jsonb,jsonb,text)'::regprocedure);
  if position('src text :=' in d) > 0 then return; end if;  -- כבר עודכן
  d0 := d;
  d := replace(d, 'low int;',
    'low int; src text := case when lower(coalesce(p_customer->>''source'', '''')) in (''meta'',''facebook'',''fb'',''instagram'',''ig'') then ''meta'' else nullif(left(regexp_replace(lower(coalesce(p_customer->>''source'', '''')), ''[^a-z0-9_.-]'', '''', ''g''), 40), '''') end;');
  d := replace(d, 'shipping, total, stock_alert)', 'shipping, total, stock_alert, source)');
  d := replace(d, 'subtotal - disc.discount + shipping, alerts)', 'subtotal - disc.discount + shipping, alerts, src)');
  if (length(d) - length(d0)) < 200 or position('alerts, src)' in d) = 0 or position('stock_alert, source)' in d) = 0 then
    raise exception 'place_order patch failed';
  end if;
  execute d;
end
$mig$;
