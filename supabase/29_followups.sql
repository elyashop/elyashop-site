-- מעקב אישי אחרי לקוחות (מתוך מעבר על צ'אטי הוואטסאפ, דצמבר 2026)
-- לכל איש קשר: איפה הוא עומד, סיכום קצר, והודעה אישית מוכנה לשליחה בלחיצה.
alter table public.contacts
    add column if not exists followup_stage text,
    add column if not exists followup_note text,
    add column if not exists followup_msg text,
    add column if not exists followup_sent_at timestamptz;

alter table public.contacts drop constraint if exists contacts_followup_stage_check;
alter table public.contacts add constraint contacts_followup_stage_check
    check (followup_stage is null or followup_stage in ('urgent', 'hot', 'one', 'wait', 'skip', 'done'));
