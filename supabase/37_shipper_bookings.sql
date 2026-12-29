-- הזמנות משלוח שנעשו ב-Shipper מתוך הניהול. שורה אחת לכל משלוח, כדי שלחיצה כפולה לא תזמין ותחייב פעמיים.
-- רק הפונקציה shipper כותבת לכאן. מנהלים יכולים לקרוא.
create table if not exists public.shipper_bookings (
  id bigint generated always as identity primary key,
  order_id bigint not null,
  shipment_id text not null unique,
  rate_id text not null,
  carrier text,
  amount numeric(10,2) not null,
  pickup_from timestamptz not null,
  pickup_to timestamptz not null,
  status text not null default 'booking' check (status in ('booking','booked','failed','unknown')),
  transaction_id text,
  error text,
  created_at timestamptz not null default now()
);
-- לכל הזמנה אפשר רק הזמנת משלוח אחת באמצע תהליך
create unique index if not exists shipper_bookings_one_open on public.shipper_bookings (order_id) where status = 'booking';
create index if not exists shipper_bookings_order on public.shipper_bookings (order_id);
alter table public.shipper_bookings enable row level security;
drop policy if exists shipper_bookings_admin_read on public.shipper_bookings;
create policy shipper_bookings_admin_read on public.shipper_bookings for select to authenticated using (public.is_admin());
revoke all on public.shipper_bookings from anon, authenticated;
grant select on public.shipper_bookings to authenticated;
grant all on public.shipper_bookings to service_role;
