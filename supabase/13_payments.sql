-- 13: תשלום באשראי דרך SUMIT (Upay) ותשלום בתיאום טלפוני (ביט / פייבוקס)
alter table public.orders add column if not exists payment_method text not null default 'phone';
alter table public.orders add column if not exists payment_status text not null default 'unpaid';
alter table public.orders add column if not exists payment_id text;
alter table public.orders add column if not exists paid_at timestamptz;
alter table public.orders add column if not exists payment_info jsonb not null default '{}'::jsonb;

do $$ begin
  alter table public.orders add constraint orders_payment_method_chk check (payment_method in ('card','phone'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.orders add constraint orders_payment_status_chk check (payment_status in ('unpaid','pending','paid','refunded'));
exception when duplicate_object then null; end $$;

create unique index if not exists orders_payment_id_uniq on public.orders (payment_id) where payment_id is not null;

-- כרטיס אשראי כבוי עד שהסליקה ב-Upay פעילה. מדליקים מהניהול: הגדרות > תשלום באשראי.
update public.site_config
   set value = value || jsonb_build_object('cardPayments', coalesce((value->>'cardPayments')::boolean, false),
                                           'maxPayments', coalesce((value->>'maxPayments')::int, 1))
 where key = 'settings';

-- פונקציית התשלום (pay) עובדת עם service_role, שצריך הרשאות על ההזמנות
grant select, update on table public.orders to service_role;
