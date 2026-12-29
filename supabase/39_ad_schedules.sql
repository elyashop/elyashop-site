-- 39: תאריך סיום למודעות ולקמפיינים, והתראות במייל על בעיות במטא.
-- meta-ads (action watch) רץ כל שעה: עוצר מה שהגיע לתאריך הסיום, ושולח מייל פעם אחת על כל בעיה חדשה.
create table if not exists public.ad_schedules (
  kind text not null check (kind in ('campaign','ad')),
  object_id text not null,
  name text not null default '',
  ends_at timestamptz not null,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (kind, object_id)
);
create table if not exists public.ad_alerts (
  key text primary key,
  title text not null default '',
  created_at timestamptz not null default now()
);
alter table public.ad_schedules enable row level security;
alter table public.ad_alerts enable row level security;
revoke all on public.ad_schedules, public.ad_alerts from anon, authenticated;
grant all on public.ad_schedules, public.ad_alerts to service_role;

-- סרטונים מאייפון (.mov) למודעות
update storage.buckets set allowed_mime_types = array_append(allowed_mime_types, 'video/quicktime')
where id = 'product-images' and not ('video/quicktime' = any(allowed_mime_types));

create or replace function public._ads_watch() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://quxtwbyniozpnfvfqywg.supabase.co/functions/v1/meta-ads',
    headers := jsonb_build_object('Content-Type','application/json','x-push-key',(select decrypted_secret from vault.decrypted_secrets where name = 'push_key')),
    body := '{"action":"watch"}'::jsonb, timeout_milliseconds := 120000);
end $$;
revoke all on function public._ads_watch() from public, anon, authenticated;

select cron.unschedule('elya-ads-watch') where exists (select 1 from cron.job where jobname = 'elya-ads-watch');
select cron.schedule('elya-ads-watch', '1 * * * *', 'select public._ads_watch()');
