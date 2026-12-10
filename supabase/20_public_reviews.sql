-- 20: ביקורות ידניות מהפאנל, וביקורת עם קופון מהכרטיס שבחבילה (זיהוי לפי טלפון).

-- מנהל מוסיף ביקורת ידנית מהפאנל (RLS מגביל למנהל)
grant insert on table public.reviews to authenticated;

-- ביקורת מהכרטיס שבחבילה עם קופון: הלקוח מזין את הטלפון שאיתו הזמין.
-- מאתרים את ההזמנה האחרונה שלו (או אותו כלקוח וואטסאפ שקנה) ומשתמשים באותו מנגנון של submit_review:
-- ביקורת אחת וקופון אחד לכל הזמנה/לקוח.
create or replace function public.submit_card_review(p_phone text, p_rating integer, p_text text, p_name text, p_city text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 9);
        o public.orders; c public.contacts; res jsonb;
begin
  if length(d) < 9 then raise exception 'נא להזין את מספר הטלפון שאיתו הזמנתם'; end if;
  select * into o from public.orders
    where right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 9) = d
      and coalesce(status, '') not in ('cancelled', 'canceled')
    order by created_at desc limit 1;
  if found then
    res := public.submit_review(o.order_number, o.review_token, p_rating, p_text, p_name);
    if nullif(btrim(coalesce(p_city, '')), '') is not null then
      update public.reviews set city = left(btrim(p_city), 40) where order_id = o.id and coalesce(city, '') = '';
    end if;
    return res;
  end if;
  select * into c from public.contacts
    where right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 9) = d and status = 'buyer' limit 1;
  if found then
    res := public.submit_review('C', c.review_token, p_rating, p_text, p_name);
    if nullif(btrim(coalesce(p_city, '')), '') is not null then
      update public.reviews set city = left(btrim(p_city), 40) where contact_phone = c.phone and coalesce(city, '') = '';
    end if;
    return res;
  end if;
  raise exception 'לא מצאנו הזמנה עם המספר הזה. כתבו לנו בוואטסאפ ונסדר את הקופון.';
end $$;

revoke all on function public.submit_card_review(text, integer, text, text, text) from public;
grant execute on function public.submit_card_review(text, integer, text, text, text) to anon, authenticated;
