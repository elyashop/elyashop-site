-- 31: Meta Conversions API. Each website order is also sent from the server to Meta as a Purchase
-- (edge function meta-capi), with event_id = order number so Meta counts it once with the browser pixel.
-- place_order now keeps what Meta needs to match the buyer: the pixel cookies (_fbp/_fbc), the page,
-- and the buyer's IP and browser from the request. Shown nowhere on the site; used only for this send.

alter table public.orders add column if not exists meta_ctx jsonb;
alter table public.orders add column if not exists meta_capi_sent_at timestamptz;
alter table public.orders add column if not exists meta_capi_result text;

create or replace function public._meta_ctx(p jsonb)
returns jsonb language plpgsql stable set search_path = public as $$
declare h json; ip text; ua text; fbp text; fbc text; u text;
begin
  begin h := current_setting('request.headers', true)::json; exception when others then h := null; end;
  ip := btrim(split_part(coalesce(h->>'cf-connecting-ip', h->>'x-real-ip', h->>'x-forwarded-for', ''), ',', 1));
  ua := left(coalesce(h->>'user-agent', ''), 400);
  fbp := case when coalesce(p->>'fbp', '') ~ '^fb\.[0-9]\.[0-9]+\.[0-9]+$' then p->>'fbp' end;
  fbc := case when coalesce(p->>'fbc', '') ~ '^fb\.[0-9]\.[0-9]+\.[A-Za-z0-9_-]{1,500}$' then p->>'fbc' end;
  u := case when coalesce(p->>'url', '') ~ '^https://(www\.)?elyashop\.net/' then left(p->>'url', 500) end;
  return jsonb_strip_nulls(jsonb_build_object('ip', nullif(ip, ''), 'ua', nullif(ua, ''), 'fbp', fbp, 'fbc', fbc, 'url', u));
end $$;
revoke all on function public._meta_ctx(jsonb) from public, anon, authenticated;

do $mig$
declare d text; d0 text;
begin
  d := pg_get_functiondef('public.place_order(jsonb,jsonb,text)'::regprocedure);
  if position('mctx jsonb' in d) > 0 then return; end if;  -- already patched
  d0 := d;
  d := replace(d, 'alerts jsonb := ''[]''::jsonb;', 'alerts jsonb := ''[]''::jsonb; mctx jsonb := public._meta_ctx(coalesce(p_customer->''meta'', ''{}''::jsonb));');
  d := replace(d, 'stock_alert, source)', 'stock_alert, source, meta_ctx)');
  d := replace(d, 'alerts, src)', 'alerts, src, mctx)');
  if position('mctx jsonb :=' in d) = 0 or position('source, meta_ctx)' in d) = 0 or position('alerts, src, mctx)' in d) = 0 then
    raise exception 'place_order patch failed';
  end if;
  execute d;
end
$mig$;

-- Right after an order gets its number (same moment as the other new-order alerts), ask meta-capi to send it.
create or replace function public._meta_capi_order() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if old.order_number is not null or new.order_number is null or new.meta_ctx is null then return new; end if;
  begin
    perform net.http_post(
      url := 'https://quxtwbyniozpnfvfqywg.supabase.co/functions/v1/meta-capi',
      headers := jsonb_build_object('Content-Type','application/json','x-push-key',(select decrypted_secret from vault.decrypted_secrets where name = 'push_key')),
      body := jsonb_build_object('order_id', new.id), timeout_milliseconds := 30000);
  exception when others then
    raise warning 'meta capi call failed: %', sqlerrm;
  end;
  return new;
end $$;
revoke all on function public._meta_capi_order() from public, anon, authenticated;

drop trigger if exists orders_meta_capi on public.orders;
create trigger orders_meta_capi after update of order_number on public.orders
  for each row execute function public._meta_capi_order();
