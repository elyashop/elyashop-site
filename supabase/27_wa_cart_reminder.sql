-- 27: WhatsApp cart reminder, the morning after.
-- When a customer built a cart with the WhatsApp bot and didn't order, the bot sends one reminder the next
-- morning at 10:00 Israel time, with the link that opens the site with the cart filled.
-- The function itself decides who gets it (10:00 Israel time only, not on Shabbat, only within WhatsApp's free
-- 24-hour window, once per cart, not if an order came in). The schedule runs at 07:05 and 08:05 UTC so that one of
-- them is 10:05 in Israel in both winter and summer time; the other run finds nothing to do.
-- NOT APPLIED YET: apply together with the whatsapp-webhook deploy, after the owner approves.

create or replace function public._wa_cart_reminders()
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform net.http_post(
    url := 'https://quxtwbyniozpnfvfqywg.supabase.co/functions/v1/whatsapp-webhook',
    headers := jsonb_build_object('Content-Type','application/json','x-push-key',(select decrypted_secret from vault.decrypted_secrets where name = 'push_key')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
end $function$;

revoke all on function public._wa_cart_reminders() from public, anon, authenticated;

select cron.schedule('elya-wa-cart-reminder', '5 7,8 * * *', $$select public._wa_cart_reminders()$$);
