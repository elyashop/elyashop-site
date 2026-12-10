-- 21: גיבוי להזמנות שנמחקות (למנהל בלבד). לפני כל מחיקה מעתיקים לכאן.
create table if not exists public.orders_trash (like public.orders);
alter table public.orders_trash add column if not exists deleted_at timestamptz not null default now();
alter table public.orders_trash enable row level security;
drop policy if exists orders_trash_admin on public.orders_trash;
create policy orders_trash_admin on public.orders_trash for all using (public.is_admin()) with check (public.is_admin());
revoke all on public.orders_trash from anon;
