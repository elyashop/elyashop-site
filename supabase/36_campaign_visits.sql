-- מונה כניסות לפי פרסום: כל כניסה מקישור מסומן (כרטיס מודפס, קישור קצר, מודעה) נשמרת כאן, בלי תלות ב-Google Analytics.
-- בלי פרטים אישיים: רק שם הפרסום, השעה, והאם זו הפעם הראשונה של הדפדפן הזה מהפרסום.
create table if not exists public.campaign_visits (
  id bigint generated always as identity primary key,
  source text not null,
  medium text,
  is_first boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists campaign_visits_created_idx on public.campaign_visits (created_at desc);
alter table public.campaign_visits enable row level security;
revoke all on public.campaign_visits from anon, authenticated;

-- האתר מדווח דרך הפונקציה הזו בלבד. היא לא מחזירה כלום. הניקוי זהה לזה של מקור ההזמנה ב-place_order.
create or replace function public.track_visit(p_source text, p_medium text default null, p_first boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare s text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9_.-]', '', 'g'), 40);
        m text := nullif(left(regexp_replace(lower(coalesce(p_medium, '')), '[^a-z0-9_.-]', '', 'g'), 20), '');
begin
  if s = '' then return; end if;
  -- הגנה מהצפה: עד 5,000 כניסות ביום
  if (select count(*) from campaign_visits where created_at > now() - interval '1 day') >= 5000 then return; end if;
  insert into campaign_visits (source, medium, is_first) values (s, m, coalesce(p_first, false));
  -- כניסות ישנות נמחקות אחרי שנתיים
  if random() < 0.01 then delete from campaign_visits where created_at < now() - interval '2 years'; end if;
end $$;
revoke all on function public.track_visit(text, text, boolean) from public;
grant execute on function public.track_visit(text, text, boolean) to anon, authenticated;

-- סיכום לדשבורד, למנהל בלבד
create or replace function public.campaign_report(p_from timestamptz, p_to timestamptz)
returns table (source text, visits bigint, people bigint, last_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'רק מנהל החנות יכול לבצע פעולה זו'; end if;
  return query select v.source, count(*), count(*) filter (where v.is_first), max(v.created_at)
    from campaign_visits v where v.created_at >= p_from and v.created_at < p_to
    group by v.source order by count(*) desc limit 200;
end $$;
revoke all on function public.campaign_report(timestamptz, timestamptz) from public, anon;
grant execute on function public.campaign_report(timestamptz, timestamptz) to authenticated;
