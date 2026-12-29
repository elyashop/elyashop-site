-- קבלות חתומות במייל (סעיף 18ב) + הכנה לסליקה דרך MAX. הכול כבוי עד שמדליקים בהגדרות > קבלות ותשלומים.
alter table public.orders add column if not exists receipt_consent_at timestamptz;
alter table public.orders_trash add column if not exists receipt_consent_at timestamptz;
alter table public.receipts add column if not exists email text, add column if not exists emailed_at timestamptz, add column if not exists pdf_path text;
insert into storage.buckets (id, name, public) values ('customer-receipts', 'customer-receipts', false) on conflict (id) do nothing;
drop policy if exists customer_receipts_admin_select on storage.objects;
create policy customer_receipts_admin_select on storage.objects for select using (bucket_id = 'customer-receipts' and public.is_admin());

create or replace function public._receipts_lock() returns trigger language plpgsql set search_path = public as $$
declare free text[] := array['printed_at','cancelled_at','cancel_reason','email','emailed_at','pdf_path'];
begin
  if tg_op in ('DELETE', 'TRUNCATE') then raise exception 'אי אפשר למחוק קבלה'; end if;
  if to_jsonb(new) - free <> to_jsonb(old) - free
     or (old.printed_at is not null and new.printed_at is distinct from old.printed_at)
     or (old.emailed_at is not null and (new.emailed_at, new.email, new.pdf_path) is distinct from (old.emailed_at, old.email, old.pdf_path))
     or (old.cancelled_at is not null and (new.cancelled_at is distinct from old.cancelled_at or new.cancel_reason is distinct from old.cancel_reason))
  then raise exception 'אי אפשר לשנות קבלה שהופקה'; end if;
  return new;
end $$;

-- מפתח החתימה והסודות: רק פונקציית השרת קוראת אותם
create or replace function public._receipt_secret(p_name text) returns text
language sql security definer set search_path = public as $$
  select decrypted_secret from vault.decrypted_secrets where name = p_name and p_name in ('receipt_sign_p12', 'resend_api_key', 'push_key') limit 1;
$$;
create or replace function public._receipt_key_set(p_p12 text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from vault.secrets where name = 'receipt_sign_p12') then raise exception 'כבר קיימת חתימה דיגיטלית'; end if;
  perform vault.create_secret(p_p12, 'receipt_sign_p12');
  update site_config set value = value || jsonb_build_object('signCreatedAt', now()), updated_at = now() where key = 'receipts_private';
end $$;

-- האם מותר לשלוח קבלות במייל: דלוק, אושר, המכתב נשלח ויש חתימה
create or replace function public.receipt_email_ready() returns boolean
language sql stable security definer set search_path = public as $$
  select own_receipts_active()
     and coalesce((select (value->>'receiptEmail')::boolean from site_config where key = 'settings'), false)
     and coalesce((select (value->>'cpaApproved')::boolean and nullif(value->>'letterDate', '') is not null
                     and (value->>'letterDate')::date <= (now() at time zone 'Asia/Jerusalem')::date
                   from site_config where key = 'receipts_private'), false)
     and exists (select 1 from vault.secrets where name = 'receipt_sign_p12');
$$;

create or replace function public.receipt_mail_check(p_number bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r receipts; o orders; digital boolean;
begin
  if not receipt_email_ready() then raise exception 'שליחת קבלות במייל עוד לא פעילה'; end if;
  select * into r from receipts where number = p_number;
  if not found then raise exception 'הקבלה לא נמצאה'; end if;
  if r.cancelled_at is not null then raise exception 'הקבלה מבוטלת'; end if;
  if r.emailed_at is not null then raise exception 'הקבלה כבר נשלחה במייל'; end if;
  select * into o from orders where order_number = r.order_number;
  if o.email is null then raise exception 'אין כתובת מייל בהזמנה'; end if;
  if o.receipt_consent_at is null then raise exception 'הלקוח לא אישר לקבל קבלה במייל'; end if;
  select coalesce((value->>'emailBit')::boolean, false) into digital from site_config where key = 'receipts_private';
  if r.via not in ('sumit', 'max', 'card_phone', 'transfer') and not (digital and r.via in ('bit', 'paybox')) then
    raise exception 'על אמצעי התשלום הזה מוסרים קבלה מודפסת'; end if;
  return jsonb_build_object('email', o.email);
end $$;

create or replace function public.receipt_mailed(p_number bigint, p_email text, p_path text) returns void
language sql security definer set search_path = public as $$
  update receipts set email = p_email, emailed_at = now(), pdf_path = p_path where number = p_number and emailed_at is null;
$$;

-- הסכמת הלקוח: בקופה (בשעתיים שאחרי ההזמנה), או רישום של המנהל שהלקוח אישר בכתב
create or replace function public.receipt_consent(p_order text, p_phone text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update orders set receipt_consent_at = now()
   where order_number = p_order and _norm_phone(phone) = _norm_phone(p_phone) and email is not null
     and created_at > now() - interval '2 hours' and receipt_consent_at is null;
  return found;
end $$;
create or replace function public.receipt_consent_admin(p_number bigint) returns void
language sql security definer set search_path = public as $$
  update orders set receipt_consent_at = coalesce(receipt_consent_at, now()) where order_number = (select order_number from receipts where number = p_number);
$$;

revoke all on function public._receipt_secret(text), public._receipt_key_set(text), public.receipt_email_ready(), public.receipt_mail_check(bigint),
  public.receipt_mailed(bigint, text, text), public.receipt_consent(text, text), public.receipt_consent_admin(bigint) from public, anon, authenticated;
grant execute on function public._receipt_secret(text), public._receipt_key_set(text), public.receipt_email_ready(), public.receipt_mail_check(bigint),
  public.receipt_mailed(bigint, text, text), public.receipt_consent_admin(bigint) to service_role;
grant execute on function public.receipt_consent(text, text) to anon, authenticated;

-- שליחה אוטומטית אחרי הפקה, רק אם הכול מאושר והלקוח הסכים. תקלה כאן לא עוצרת את הקבלה.
create or replace function public._receipt_mail_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform receipt_mail_check(new.number);
    perform net.http_post(
      url := 'https://quxtwbyniozpnfvfqywg.supabase.co/functions/v1/receipt-mail',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-key', _receipt_secret('push_key')),
      body := jsonb_build_object('number', new.number));
  exception when others then null;
  end;
  return new;
end $$;
drop trigger if exists receipts_mail on public.receipts;
create trigger receipts_mail after insert on public.receipts for each row execute function public._receipt_mail_trigger();

-- קבלה שכבר נשלחה במייל: ההדפסה היא העתק
create or replace function public.receipt_print(p_number bigint) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'רק מנהל החנות'; end if;
  update receipts set printed_at = now() where number = p_number and printed_at is null and emailed_at is null;
  return found;
end $$;

-- MAX כאמצעי תשלום, ותיקון הנוסח במייל "התשלום התקבל" למי שמקבל קבלה במייל
do $$
declare d text;
begin
  d := pg_get_functiondef('public.issue_receipt(text, text)'::regprocedure);
  if d not like '%''max''%' then execute replace(d, $q$'card_phone','sumit')$q$, $q$'card_phone','sumit','max')$q$); end if;
  d := pg_get_functiondef('public.receipt_cancel(bigint, text)'::regprocedure);
  if d not like '%''max''%' then execute replace(d, $q$if r.via = 'sumit' then$q$, $q$if r.via in ('sumit', 'max') then$q$); end if;
  d := pg_get_functiondef('public._customer_order_email(public.orders, boolean)'::regprocedure);
  if d not like '%receipt_email_ready%' then execute replace(d, 'case when public.own_receipts_active() then', 'case when public.own_receipts_active() and not (o.receipt_consent_at is not null and public.receipt_email_ready()) then'); end if;
end $$;
