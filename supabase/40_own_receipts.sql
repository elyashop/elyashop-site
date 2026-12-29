-- מערכת קבלות של החנות (במקום הקבלות של SUMIT). כבויה כברירת מחדל.
-- מדליקים בניהול: הוצאות ורווח > קבלות. גם כשהיא דלוקה היא עובדת רק מהתאריך ownReceiptsFrom (שעון ישראל).

-- 1. הגדרות. פרטי העוסק נשמרים במפתח שרק הניהול קורא.
insert into public.site_config (key, value, updated_at)
select 'receipts_private', jsonb_build_object('issuerName', '', 'businessId', coalesce(value->>'businessId', ''), 'address', '', 'startNumber', 41207), now()
  from public.site_config where key = 'settings'
on conflict (key) do nothing;
drop policy if exists config_read on public.site_config;
create policy config_read on public.site_config for select
  using (key <> all (array['whatsapp_bot', 'shipper', 'pickup_private', 'receipts_private']));
update public.site_config set value = value || jsonb_build_object('ownReceipts', false, 'ownReceiptsFrom', '2027-01-01'), updated_at = now()
 where key = 'settings' and not (value ? 'ownReceipts');

-- 2. הקבלות. אי אפשר למחוק או לשנות קבלה, רק לסמן שהודפסה או שבוטלה.
create table if not exists public.receipts (
  number bigint primary key,
  issued_at timestamptz not null default now(),
  order_number text not null,
  customer_name text not null,
  customer_address text,
  via text not null,
  amount numeric not null check (amount > 0),
  items jsonb not null default '[]'::jsonb,
  discount numeric not null default 0,
  shipping numeric not null default 0,
  issuer jsonb not null,
  printed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text
);
create unique index if not exists receipts_one_active_per_order on public.receipts (order_number) where cancelled_at is null;
alter table public.receipts enable row level security;
drop policy if exists receipts_admin_read on public.receipts;
create policy receipts_admin_read on public.receipts for select using (public.is_admin());
revoke all on public.receipts from public, anon, authenticated, service_role;
grant select on public.receipts to authenticated, service_role;

create or replace function public._receipts_lock() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then raise exception 'אי אפשר למחוק קבלה'; end if;
  if to_jsonb(new) - array['printed_at','cancelled_at','cancel_reason'] <> to_jsonb(old) - array['printed_at','cancelled_at','cancel_reason']
     or (old.printed_at is not null and new.printed_at is distinct from old.printed_at)
     or (old.cancelled_at is not null and (new.cancelled_at is distinct from old.cancelled_at or new.cancel_reason is distinct from old.cancel_reason))
  then raise exception 'אי אפשר לשנות קבלה שהופקה'; end if;
  return new;
end $$;
drop trigger if exists receipts_lock on public.receipts;
create trigger receipts_lock before update or delete on public.receipts for each row execute function public._receipts_lock();
drop trigger if exists receipts_no_truncate on public.receipts;
create trigger receipts_no_truncate before truncate on public.receipts for each statement execute function public._receipts_lock();

create or replace function public.own_receipts_active() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (value->>'ownReceipts')::boolean
     and (now() at time zone 'Asia/Jerusalem')::date >= coalesce(nullif(value->>'ownReceiptsFrom', ''), '2027-01-01')::date
   from site_config where key = 'settings'), false);
$$;
revoke all on function public.own_receipts_active() from public, anon, authenticated;
grant execute on function public.own_receipts_active() to service_role;

-- הפקה: המספר, הקבלה וסימון ההזמנה נשמרים יחד או בכלל לא, ולכן אין דילוגים במספור.
-- הזמנה ששולמה בלי קבלה (no_receipt) יכולה לקבל קבלה בדיעבד.
create or replace function public.issue_receipt(p_order text, p_via text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o orders; p jsonb; n bigint;
begin
  if not own_receipts_active() then raise exception 'מערכת הקבלות של החנות עוד לא פעילה'; end if;
  if p_via is null or p_via not in ('bit','paybox','transfer','cash','card_phone','sumit') then raise exception 'אמצעי תשלום לא מוכר'; end if;
  select value into p from site_config where key = 'receipts_private';
  if coalesce(btrim(p->>'issuerName'), '') = '' or coalesce(btrim(p->>'businessId'), '') = '' then
    raise exception 'חסרים שם העוסק או מספר העוסק בהגדרות הקבלות'; end if;
  perform pg_advisory_xact_lock(hashtext('elya_receipts'));
  select * into o from orders where order_number = p_order for update;
  if not found then raise exception 'ההזמנה לא נמצאה'; end if;
  if o.payment_status = 'paid' and not coalesce((o.payment_info->>'no_receipt')::boolean, false) then
    raise exception 'ההזמנה כבר סומנה כשולמה'; end if;
  select coalesce(max(number) + 1, greatest(1, coalesce((p->>'startNumber')::bigint, 41207))) into n from receipts;
  insert into receipts (number, order_number, customer_name, customer_address, via, amount, items, discount, shipping, issuer)
  values (n, o.order_number, o.customer_name,
          case when o.delivery = 'pickup' then null else nullif(btrim(o.address), '') end,
          p_via, o.total, o.items, coalesce(o.discount, 0), coalesce(o.shipping, 0),
          jsonb_build_object('name', p->>'issuerName', 'businessId', p->>'businessId', 'address', p->>'address'));
  update orders set payment_status = 'paid', paid_at = coalesce(paid_at, now()),
         payment_info = (coalesce(payment_info, '{}'::jsonb) - 'no_receipt')
                        || jsonb_build_object('via', p_via, 'own_receipt', true, 'document_number', n),
         status = case when status in ('new','confirmed') then 'paid' else status end
   where id = o.id;
  return jsonb_build_object('number', n);
end $$;
revoke all on function public.issue_receipt(text, text) from public, anon, authenticated;
grant execute on function public.issue_receipt(text, text) to service_role;

-- הדפסה: הפעם הראשונה היא "מקור", וכל השאר "העתק".
create or replace function public.receipt_print(p_number bigint) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'רק מנהל החנות'; end if;
  update receipts set printed_at = now() where number = p_number and printed_at is null;
  return found;
end $$;
revoke all on function public.receipt_print(bigint) from public, anon;
grant execute on function public.receipt_print(bigint) to authenticated;

-- ביטול: המספר נשאר ברשימה כמבוטל. תשלום באשראי נשאר "שולם" ומחכה לקבלה חדשה, תשלום אחר חוזר ל"לא שולם".
create or replace function public.receipt_cancel(p_number bigint, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare r receipts;
begin
  if not is_admin() then raise exception 'רק מנהל החנות'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 2 then raise exception 'צריך לכתוב סיבה לביטול'; end if;
  update receipts set cancelled_at = now(), cancel_reason = left(btrim(p_reason), 300)
   where number = p_number and cancelled_at is null returning * into r;
  if not found then raise exception 'הקבלה לא נמצאה או שכבר בוטלה'; end if;
  if r.via = 'sumit' then
    update orders set payment_info = (payment_info - 'document_number' - 'own_receipt') || '{"no_receipt": true}'::jsonb
     where order_number = r.order_number and payment_info->>'document_number' = p_number::text;
  else
    update orders set payment_status = 'unpaid', paid_at = null, payment_info = '{}'::jsonb
     where order_number = r.order_number and payment_info->>'document_number' = p_number::text;
  end if;
end $$;
revoke all on function public.receipt_cancel(bigint, text) from public, anon;
grant execute on function public.receipt_cancel(bigint, text) to authenticated;

-- 3. הקבלות נכנסות לגיבוי השבועי
do $$
declare d text := pg_get_functiondef('public.take_backup()'::regprocedure);
begin
  if d not like '%from receipts t%' then
    d := replace(d, $q$from expenses t)$q$, $q$from expenses t),
    'receipts',        (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from receipts t)$q$);
    execute d;
  end if;
end $$;

-- 4. כשהקבלות של החנות פעילות, מייל "התשלום התקבל" לא מבטיח קבלה במייל נפרד.
do $$
declare d text := pg_get_functiondef('public._customer_order_email(public.orders, boolean)'::regprocedure);
begin
  if d not like '%own_receipts_active%' then
    d := replace(d, $q$ הקבלה נשלחת אליך במייל נפרד.'$q$, $q$ ' || case when public.own_receipts_active() then 'הקבלה תימסר יחד עם ההזמנה.' else 'הקבלה נשלחת אליך במייל נפרד.' end$q$);
    execute d;
  end if;
end $$;
