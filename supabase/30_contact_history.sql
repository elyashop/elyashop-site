-- היסטוריית הצ'אט של לקוחות, בתצוגה כמו וואטסאפ בכרטיס הלקוח.
-- נטען מגיבוי הוואטסאפ (source='backup'), ובעל החנות מוסיף ידנית מה שהלקוח כתב / מה שענה (source='manual').
-- נפרד מ-wa_messages: אלה שיחות במספר של החנות, לא של הבוט, ושליחה מכאן נעשית דרך wa.me.
create table if not exists public.contact_messages (
    id bigserial primary key,
    phone text not null references public.contacts(phone) on delete cascade,
    me boolean not null,              -- true = אליסף כתב, false = הלקוח
    body text not null default '',
    at timestamptz not null default now(),
    source text not null default 'manual'
);
create index if not exists contact_messages_phone_at on public.contact_messages (phone, at);
alter table public.contact_messages enable row level security;
drop policy if exists contact_messages_admin on public.contact_messages;
create policy contact_messages_admin on public.contact_messages for all using (is_admin()) with check (is_admin());

grant select, insert, update, delete on public.contact_messages to authenticated;
grant usage, select on sequence public.contact_messages_id_seq to authenticated;
