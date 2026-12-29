-- חיבור ישיר לאליאקספרס (API) ומעקב אוטומטי אחרי משלוחים, של הספק ושל לקוחות. פונקציה: ali-api.
-- מפתחות ההתחברות לאליאקספרס: אף אחד לא קורא אותם דרך האתר, רק הפונקציה (service_role).
create table if not exists public.ali_auth (
  id int primary key default 1 check (id = 1),
  access_token text, refresh_token text, account text,
  obtained_at timestamptz, expires_at timestamptz, refresh_expires_at timestamptz,
  warned_at timestamptz
);
alter table public.ali_auth enable row level security;
revoke all on public.ali_auth from anon, authenticated;
grant all on public.ali_auth to service_role;

-- כל חבילה במעקב: supplier = הזמנה מהספק (ref_id = purchase_orders.id), customer = הזמנת לקוח (ref_id = orders.id)
create table if not exists public.parcels (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('supplier','customer')),
  ref_id bigint not null,
  key text not null,                 -- מספר הזמנה באליאקספרס, או מספר מעקב של לקוח
  tracking text, carrier text, url text,
  status text not null default 'none' check (status in ('none','unpaid','created','transit','pickup','out','delivered','problem','cancelled')),
  status_text text, events jsonb not null default '[]'::jsonb, last_event_at timestamptz, eta timestamptz,
  first_seen timestamptz not null default now(), changed_at timestamptz not null default now(), checked_at timestamptz, stale_at timestamptz,
  error text,
  unique (kind, ref_id, key)
);
alter table public.parcels enable row level security;
drop policy if exists parcels_admin_read on public.parcels;
create policy parcels_admin_read on public.parcels for select to authenticated using (public.is_admin());
revoke all on public.parcels from anon, authenticated;
grant select on public.parcels to authenticated;
grant all on public.parcels to service_role;

-- כל ניסיון ליצור הזמנה באליאקספרס, כדי שלחיצה כפולה לא תזמין פעמיים
create table if not exists public.ali_orders (
  id uuid primary key,
  items jsonb not null, status text not null default 'creating' check (status in ('creating','created','failed','unknown')),
  order_nos text, po_id bigint, error text, created_at timestamptz not null default now()
);
create unique index if not exists ali_orders_one_open on public.ali_orders ((true)) where status = 'creating';
alter table public.ali_orders enable row level security;
drop policy if exists ali_orders_admin_read on public.ali_orders;
create policy ali_orders_admin_read on public.ali_orders for select to authenticated using (public.is_admin());
revoke all on public.ali_orders from anon, authenticated;
grant select on public.ali_orders to authenticated;
grant all on public.ali_orders to service_role;

-- הדגם המדויק באליאקספרס לכל דגם אצלנו. מתאפס כשהקישור לספק משתנה.
alter table public.variant_private add column if not exists ali_sku text;       -- sku_attr
alter table public.variant_private add column if not exists ali_sku_name text;
create or replace function public._ali_sku_reset() returns trigger language plpgsql set search_path = public as $$
begin
  if new.supplier_url is distinct from old.supplier_url then new.ali_sku := null; new.ali_sku_name := null; end if;
  return new;
end $$;
drop trigger if exists variant_private_ali_sku on public.variant_private;
create trigger variant_private_ali_sku before update on public.variant_private for each row execute function public._ali_sku_reset();

create or replace function public._track_watch() returns void language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://quxtwbyniozpnfvfqywg.supabase.co/functions/v1/ali-api',
    headers := jsonb_build_object('Content-Type','application/json','x-push-key',(select decrypted_secret from vault.decrypted_secrets where name = 'push_key')),
    body := '{"action":"watch"}'::jsonb, timeout_milliseconds := 140000);
end $$;
revoke all on function public._track_watch() from public, anon, authenticated;
-- פעם ביומיים בבוקר: ראשון, שלישי, חמישי (בלי שבת)
select cron.schedule('elya-track-watch', '10 6 * * 0,2,4', 'select public._track_watch()');
