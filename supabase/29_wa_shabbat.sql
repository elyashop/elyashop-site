-- 29: WhatsApp bot on Shabbat.
-- During Shabbat (40 minutes before Friday's sunset in Jerusalem until 40 minutes after Saturday's) the bot rests:
-- every customer who writes gets one short notice per Shabbat (whatsapp_bot.shabbatMessage, editable in the app).
-- After Shabbat the bot answers everyone who wrote during Shabbat and is still inside WhatsApp's free 24-hour window,
-- opening with "שבוע טוב". This schedule calls the webhook every 10 minutes on Saturday 14:00-21:50 UTC (covers the
-- end of Shabbat in winter and in summer); the webhook itself decides whether Shabbat just ended and who to answer.
-- NOT APPLIED YET: apply together with the whatsapp-webhook deploy, after the owner approves.

create or replace function public._wa_after_shabbat()
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform net.http_post(
    url := 'https://quxtwbyniozpnfvfqywg.supabase.co/functions/v1/whatsapp-webhook',
    headers := jsonb_build_object('Content-Type','application/json','x-push-key',(select decrypted_secret from vault.decrypted_secrets where name = 'push_key')),
    body := '{"job":"after_shabbat"}'::jsonb, timeout_milliseconds := 140000);
end $function$;

revoke all on function public._wa_after_shabbat() from public, anon, authenticated;

select cron.schedule('elya-wa-after-shabbat', '*/10 14-21 * * 6', $$select public._wa_after_shabbat()$$);

-- Turn the Shabbat rest on, with the default notice (the owner can change the text in the app).
update public.site_config
   set value = value || jsonb_build_object(
         'pauseOnShabbat', true,
         'shabbatMessage', coalesce(nullif(value->>'shabbatMessage', ''), 'שבת שלום 🕯️ החנות סגורה בשבת. נחזור אליך במוצאי שבת 🙏'))
 where key = 'whatsapp_bot';
