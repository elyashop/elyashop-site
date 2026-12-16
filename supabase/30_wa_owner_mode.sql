-- WhatsApp owner mode: a new order is also sent to the owner in WhatsApp (by the bot, while WhatsApp's 24-hour
-- window with him is open). This adds a separate trigger; the existing push and email alerts are not touched.
create or replace function public._wa_order_notice() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if old.order_number is not null or new.order_number is null then return new; end if;
  begin
    perform net.http_post(
      url := 'https://quxtwbyniozpnfvfqywg.supabase.co/functions/v1/whatsapp-webhook',
      headers := jsonb_build_object('Content-Type','application/json','x-push-key',(select decrypted_secret from vault.decrypted_secrets where name = 'push_key')),
      body := jsonb_build_object('job','order_notice','order_id',new.id), timeout_milliseconds := 30000);
  exception when others then
    raise warning 'wa order notice failed: %', sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists orders_wa_notice on public.orders;
create trigger orders_wa_notice after update of order_number on public.orders
  for each row execute function public._wa_order_notice();

-- Owner numbers (digits, with country code) live in site_config whatsapp_bot.ownerPhones.
