-- 14: הקשחה לפי בדיקת האבטחה של Supabase
-- פונקציית הטריגר של יומן הסטטוסים לא צריכה להיות זמינה לקריאה מבחוץ
revoke execute on function public._order_status_log() from public, anon, authenticated;
-- search_path קבוע לפונקציות העזר של המיילים
do $$ declare r record; begin
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid=p.pronamespace
           where n.nspname='public' and p.proname in ('_fmt_money','_email_items','_h','_fill_template') loop
    execute format('alter function %s set search_path = public, pg_temp', r.f);
  end loop;
end $$;
