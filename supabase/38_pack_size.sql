-- מידות הקופסה (ס"מ) והמשקל (גרם) של כל דגם, לחישוב גודל החבילה בהזמנת משלוח. גלוי רק למנהל.
alter table public.variant_private
  add column if not exists pack_l numeric(6,1) check (pack_l > 0),
  add column if not exists pack_w numeric(6,1) check (pack_w > 0),
  add column if not exists pack_h numeric(6,1) check (pack_h > 0),
  add column if not exists pack_g integer check (pack_g > 0);
