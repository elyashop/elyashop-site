-- 15: איסוף עצמי בלי כתובת מלאה באתר. הכתובת המלאה (pickupAddressPrivate) נכנסת רק להודעות ללקוח.
do $$ declare d text; begin
  d := pg_get_functiondef('public._fill_template'::regproc);
  d := replace(d, $q$coalesce(nullif(s->>'pickupAddress', ''), 'נקודת האיסוף')$q$, $q$coalesce(nullif(s->>'pickupAddressPrivate', ''), nullif(s->>'pickupAddress', ''), 'נקודת האיסוף')$q$);
  execute d;
end $$;
