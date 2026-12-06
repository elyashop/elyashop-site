-- =====================================================================
-- Elyashop — אחסון תמונות מוצרים (העלאה מפאנל הניהול)
-- להריץ פעם אחת. בטוח להריץ שוב.
-- =====================================================================

-- תיקייה ציבורית לתמונות (כל אחד יכול לצפות, רק מנהל יכול להעלות)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "product images: admins upload" on storage.objects;
create policy "product images: admins upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_admin());

drop policy if exists "product images: admins update" on storage.objects;
create policy "product images: admins update" on storage.objects
  for update to authenticated
  using (bucket_id = 'product-images' and public.is_admin())
  with check (bucket_id = 'product-images' and public.is_admin());

drop policy if exists "product images: admins delete" on storage.objects;
create policy "product images: admins delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'product-images' and public.is_admin());
