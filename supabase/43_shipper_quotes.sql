-- בקשת מחיר מ-Shipper רצה ברקע והתשובה נשמרת כאן, כדי שניתוק של הטלפון לא יפיל אותה.
create table if not exists public.shipper_quotes (
  id uuid primary key, order_id bigint not null, result jsonb, created_at timestamptz not null default now(), done_at timestamptz
);
alter table public.shipper_quotes enable row level security;
drop policy if exists shipper_quotes_admin_read on public.shipper_quotes;
create policy shipper_quotes_admin_read on public.shipper_quotes for select to authenticated using (public.is_admin());
revoke all on public.shipper_quotes from anon, authenticated;
grant select on public.shipper_quotes to authenticated;
grant all on public.shipper_quotes to service_role;
