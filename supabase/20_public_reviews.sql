-- 20: ביקורת כללית מהכרטיס שבחבילה (בלי הזמנה ובלי קופון).
-- נכנסת כממתינה לאישור. הגבלה פשוטה נגד הצפה: עד 15 ממתינות כלליות בשעה.

create or replace function public.submit_public_review(p_rating integer, p_text text, p_name text, p_city text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_text text := btrim(coalesce(p_text, ''));
        v_name text := btrim(coalesce(p_name, ''));
        v_city text := nullif(btrim(coalesce(p_city, '')), '');
begin
  if p_rating is null or p_rating < 1 or p_rating > 5 then raise exception 'נא לבחור דירוג'; end if;
  if length(v_text) < 2 then raise exception 'נא לכתוב כמה מילים'; end if;
  if length(v_name) < 1 then raise exception 'נא לכתוב שם'; end if;
  if (select count(*) from public.reviews
      where order_id is null and contact_phone is null and not approved
        and created_at > now() - interval '1 hour') >= 15 then
    raise exception 'יש עומס כרגע, נסו שוב מאוחר יותר';
  end if;
  insert into public.reviews (rating, text, display_name, city, approved)
  values (p_rating, left(v_text, 1500), left(v_name, 60), left(v_city, 40), false);
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.submit_public_review(integer, text, text, text) from public;
grant execute on function public.submit_public_review(integer, text, text, text) to anon, authenticated;

-- מנהל מוסיף ביקורת ידנית מהפאנל (RLS מגביל למנהל)
grant insert on table public.reviews to authenticated;
