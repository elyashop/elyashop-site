-- 22: גיבוי שבועי בתוך Supabase. כל יום ראשון נשמר צילום מלא של הנתונים החשובים, ונשמרים 12 הגיבויים האחרונים.
-- שחזור: select data->'orders' from backups order by id desc limit 1;
create table if not exists public.backups (
  id bigint generated always as identity primary key,
  taken_at timestamptz not null default now(),
  data jsonb not null
);
alter table public.backups enable row level security;
drop policy if exists backups_admin on public.backups;
create policy backups_admin on public.backups for select using (public.is_admin());
revoke all on public.backups from anon;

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
    'campaign_sends',  (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from campaign_sends t)
  )) returning id into new_id;
  delete from backups where id not in (select id from backups order by id desc limit 12);
  return new_id;
end $$;
revoke all on function public.take_backup() from public, anon, authenticated;

select cron.unschedule('elya-weekly-backup') where exists (select 1 from cron.job where jobname = 'elya-weekly-backup');
select cron.schedule('elya-weekly-backup', '13 3 * * 0', 'select public.take_backup()');
