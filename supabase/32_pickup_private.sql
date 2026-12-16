-- 31: הכתובת המלאה לאיסוף עוברת למפתח שרק הניהול קורא (pickup_private), ולא נשארת בהגדרות שכל האתר קורא.
insert into public.site_config (key, value, updated_at)
select 'pickup_private', jsonb_build_object('address', coalesce(value->>'pickupAddressPrivate', '')), now()
from public.site_config where key = 'settings'
on conflict (key) do nothing;

update public.site_config set value = value - 'pickupAddressPrivate', updated_at = now() where key = 'settings';

drop policy if exists config_read on public.site_config;
create policy config_read on public.site_config for select
  using (key <> all (array['whatsapp_bot', 'shipper', 'pickup_private']));

do $$
declare d text := pg_get_functiondef('public._fill_template'::regproc);
begin
  d := replace(d, $q$coalesce(nullif(s->>'pickupAddressPrivate', ''), nullif(s->>'pickupAddress', ''), 'נקודת האיסוף')$q$,
    $q$coalesce(nullif((select c.value->>'address' from public.site_config c where c.key = 'pickup_private'), ''), nullif(s->>'pickupAddressPrivate', ''), nullif(s->>'pickupAddress', ''), 'נקודת האיסוף')$q$);
  execute d;
end $$;
