-- מידות שהן הערכה (עוד לא נמדדו). כשמודדים קופסה אחת, כל הדגמים עם אותה הערכה מתעדכנים.
alter table public.variant_private add column if not exists pack_est boolean not null default false;
