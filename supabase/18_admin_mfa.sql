-- אימות דו-שלבי למנהלים: אם למנהל יש אמצעי אימות פעיל, ההרשאות ניתנות רק אחרי קוד (aal2).
-- כל עוד לא הופעל אימות, ההתנהגות נשארת כמו קודם.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.admins where user_id = auth.uid())
     and (
       coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
       or not exists (
         select 1 from auth.mfa_factors f
         where f.user_id = auth.uid() and f.status = 'verified'
       )
     );
$$;
