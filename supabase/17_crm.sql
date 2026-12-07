-- 17: ניהול לקוחות והודעות לפי חוק הספאם (סעיף 30א לחוק התקשורת)
-- contacts       – כל איש קשר: קנה/מתעניין, ומצב ההסכמה לקבל פרסומת.
--   consent: none     – אין הסכמה. מותר רק הודעות שירות (לא פרסומת).
--            notice   – לקוח שקנה וקיבל הודעה שנשלח לו עדכונים עם אפשרות לסרב (החריג בסעיף 30א(ג)).
--            granted  – הסכים במפורש (תיבה באתר, או אמר לך והקלדת הערה).
--            optout   – ביקש לא לפנות. לא שולחים לו שום פרסומת, לעולם.
--   log: היסטוריית ההסכמה (מתי ואיך) – ראיה אם יהיה צורך.
-- campaigns / campaign_sends – ההודעות ולמי כל אחת נשלחה.

create table if not exists public.contacts (
  phone text primary key,                       -- 972XXXXXXXXX
  name text,
  status text not null default 'lead' check (status in ('lead','buyer')),
  consent text not null default 'none' check (consent in ('none','notice','granted','optout')),
  consent_at timestamptz,
  source text,                                  -- whatsapp-backup / order / site-chat / manual
  topics text,
  notes text,
  first_contact date,
  last_contact date,
  unsub_token text not null unique default encode(extensions.gen_random_bytes(8), 'hex'),
  log jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.contacts enable row level security;
drop policy if exists contacts_admin on public.contacts;
create policy contacts_admin on public.contacts for all using (public.is_admin()) with check (public.is_admin());

create table if not exists public.campaigns (
  id bigserial primary key,
  kind text not null check (kind in ('notice','promo')),
  title text not null,
  body text not null,
  link text,
  created_at timestamptz not null default now()
);
alter table public.campaigns enable row level security;
drop policy if exists campaigns_admin on public.campaigns;
create policy campaigns_admin on public.campaigns for all using (public.is_admin()) with check (public.is_admin());

create table if not exists public.campaign_sends (
  campaign_id bigint not null references public.campaigns(id) on delete cascade,
  phone text not null references public.contacts(phone) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (campaign_id, phone)
);
alter table public.campaign_sends enable row level security;
drop policy if exists campaign_sends_admin on public.campaign_sends;
create policy campaign_sends_admin on public.campaign_sends for all using (public.is_admin()) with check (public.is_admin());

-- שינוי מצב הסכמה + רישום ביומן
create or replace function public._contact_consent(p_phone text, p_consent text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update contacts set consent = p_consent, consent_at = now(), updated_at = now(),
    log = log || jsonb_build_array(jsonb_build_object('at', now(), 'consent', p_consent, 'note', p_note))
  where phone = p_phone and (consent <> p_consent or p_consent = 'optout');
end $$;
revoke all on function public._contact_consent(text,text,text) from public, anon, authenticated;

-- הסרה בלחיצה אחת מהקישור בהודעה (ציבורי)
create or replace function public.unsubscribe(p_token text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v text;
begin
  select phone into v from contacts where unsub_token = p_token;
  if v is null then return false; end if;
  perform _contact_consent(v, 'optout', 'הסיר את עצמו בקישור בהודעה');
  return true;
end $$;
grant execute on function public.unsubscribe(text) to anon, authenticated;

-- הסכמה מהתיבה בעמוד התשלום (ציבורי, רק להזמנה שנוצרה עכשיו עם אותו טלפון)
create or replace function public.marketing_optin(p_order text, p_phone text)
returns boolean language plpgsql security definer set search_path = public as $$
declare o record; v text := _norm_phone(p_phone);
begin
  select * into o from orders where order_number = p_order and _norm_phone(phone) = v and created_at > now() - interval '2 hours';
  if o is null then return false; end if;
  insert into contacts (phone, name, status, source, first_contact, last_contact)
  values (v, o.customer_name, 'buyer', 'order', current_date, current_date)
  on conflict (phone) do nothing;
  if exists (select 1 from contacts where phone = v and consent = 'optout') then return false; end if;
  perform _contact_consent(v, 'granted', 'סימן "אשמח לקבל עדכונים" בעמוד התשלום, הזמנה ' || p_order);
  return true;
end $$;
grant execute on function public.marketing_optin(text,text) to anon, authenticated;

-- כל הזמנה באתר → איש קשר "קנה"
create or replace function public._contact_from_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare v text := _norm_phone(new.phone);
begin
  if length(v) < 11 then return new; end if;
  insert into contacts (phone, name, status, source, first_contact, last_contact)
  values (v, new.customer_name, 'buyer', 'order', current_date, current_date)
  on conflict (phone) do update set status = 'buyer', last_contact = current_date, updated_at = now(),
    name = coalesce(contacts.name, excluded.name);
  return new;
end $$;
drop trigger if exists orders_contact on public.orders;
create trigger orders_contact after insert on public.orders for each row execute function public._contact_from_order();

-- לקוח שהשאיר טלפון בצ'אט באתר → איש קשר "מתעניין" (בלי הסכמה לפרסומת)
create or replace function public._contact_from_chat() returns trigger
language plpgsql security definer set search_path = public as $$
declare v text := _norm_phone(new.contact_phone);
begin
  if new.contact_phone is null or length(v) < 11 then return new; end if;
  insert into contacts (phone, name, status, source, first_contact, last_contact)
  values (v, nullif(new.name, 'מבקר באתר'), 'lead', 'site-chat', current_date, current_date)
  on conflict (phone) do update set last_contact = current_date, updated_at = now(),
    name = coalesce(contacts.name, excluded.name);
  return new;
end $$;
drop trigger if exists wa_conversations_contact on public.wa_conversations;
create trigger wa_conversations_contact after insert or update of contact_phone on public.wa_conversations
  for each row execute function public._contact_from_chat();

-- לקוח שכותב "הסר" (בוואטסאפ של החנות או בצ'אט באתר) → הוסר
create or replace function public._contact_optout_reply() returns trigger
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  if new.direction <> 'in' or new.body !~ '^\s*(הסר|הסרה|הסירו אותי|stop|STOP)\s*[.!]*\s*$' then return new; end if;
  if new.phone like 'web:%' then
    select _norm_phone(contact_phone) into v from wa_conversations where phone = new.phone;
  else v := _norm_phone(new.phone); end if;
  if v is not null then perform _contact_consent(v, 'optout', 'כתב "' || trim(new.body) || '"'); end if;
  return new;
end $$;
drop trigger if exists wa_messages_optout on public.wa_messages;
create trigger wa_messages_optout after insert on public.wa_messages for each row execute function public._contact_optout_reply();

-- הזמנות קיימות באתר → אנשי קשר "קנה"
insert into public.contacts (phone, name, status, source, first_contact, last_contact)
select distinct on (_norm_phone(phone)) _norm_phone(phone), customer_name, 'buyer', 'order', created_at::date, created_at::date
from public.orders where length(_norm_phone(phone)) >= 11
order by _norm_phone(phone), created_at desc
on conflict (phone) do nothing;
-- ייבוא 141 המתעניינים מגיבוי הוואטסאפ נעשה ישירות (לא כאן: יש בו מספרי טלפון של לקוחות).

-- שינוי הסכמה ידני מהאפליקציה (מנהל בלבד), נרשם ביומן
create or replace function public.admin_contact_consent(p_phone text, p_consent text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  if p_consent not in ('none','notice','granted','optout') then raise exception 'bad consent'; end if;
  perform _contact_consent(p_phone, p_consent, coalesce(nullif(trim(p_note), ''), 'עודכן ידנית'));
end $$;
revoke all on function public.admin_contact_consent(text,text,text) from public, anon;
grant execute on function public.admin_contact_consent(text,text,text) to authenticated;

-- הרשאות: מנהל מחובר בלבד (RLS עם is_admin), אף פעם לא מבקרים
grant select, insert, update, delete on public.contacts, public.campaigns, public.campaign_sends to authenticated;
grant usage, select on sequence public.campaigns_id_seq to authenticated;
revoke all on public.contacts, public.campaigns, public.campaign_sends from anon;
