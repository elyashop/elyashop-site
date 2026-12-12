-- הוצאות העסק: קבלות מספקים (עלי אקספרס), פרסום, משלוחים ועוד. מנהלים בלבד.
create table if not exists public.expenses (
  id bigint generated always as identity primary key,
  spent_on date not null default current_date,
  category text not null default 'supplier' check (category in ('supplier','ads','shipping','tools','other')),
  vendor text,
  description text,
  amount numeric(10,2) not null check (amount >= 0),          -- בשקלים
  original_amount numeric(10,2),                              -- הסכום במטבע המקורי, אם לא בשקלים
  currency text not null default 'ILS',
  receipt_path text,                                          -- receipts/<שנה>/<קובץ>
  items jsonb not null default '[]'::jsonb,                   -- [{name, qty, price}]
  created_at timestamptz not null default now()
);
alter table public.expenses enable row level security;
drop policy if exists expenses_admin on public.expenses;
create policy expenses_admin on public.expenses for all using (public.is_admin()) with check (public.is_admin());
revoke all on public.expenses from anon;
grant select, insert, update, delete on public.expenses to authenticated;

-- קבלות: דלי פרטי, רק מנהלים
insert into storage.buckets (id, name, public) values ('receipts', 'receipts', false) on conflict (id) do nothing;
drop policy if exists receipts_admin_select on storage.objects;
drop policy if exists receipts_admin_insert on storage.objects;
drop policy if exists receipts_admin_delete on storage.objects;
create policy receipts_admin_select on storage.objects for select using (bucket_id = 'receipts' and public.is_admin());
create policy receipts_admin_insert on storage.objects for insert with check (bucket_id = 'receipts' and public.is_admin());
create policy receipts_admin_delete on storage.objects for delete using (bucket_id = 'receipts' and public.is_admin());

-- הגיבוי השבועי כולל גם את ההוצאות
create or replace function public.take_backup() returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  insert into backups (data) values (jsonb_build_object(
    'orders',          (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from orders t),
    'orders_trash',    (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from orders_trash t),
    'contacts',        (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from contacts t),
    'reviews',         (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from reviews t),
    'coupons',         (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from coupons t),
    'products',        (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from products t),
    'product_variants',(select coalesce(jsonb_agg(to_jsonb(t)), '[]') from product_variants t),
    'variant_private', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from variant_private t),
    'site_config',     (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from site_config t where key <> 'secrets'),
    'campaigns',       (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from campaigns t),
    'campaign_sends',  (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from campaign_sends t),
    'expenses',        (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from expenses t)
  )) returning id into new_id;
  delete from backups where id not in (select id from backups order by id desc limit 12);
  return new_id;
end $$;
revoke all on function public.take_backup() from public, anon, authenticated;
