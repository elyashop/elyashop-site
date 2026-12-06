-- הופך את המשתמש שלך למנהל. קודם צור משתמש ב:
-- Authentication > Users > Add user > Create new user
-- (אימייל + סיסמה חזקה, סמן Auto Confirm User). אחר כך הרץ:
insert into public.admins (user_id)
select id from auth.users where email = 'elyashop.service@gmail.com'
on conflict do nothing;
