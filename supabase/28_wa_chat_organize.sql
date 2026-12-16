-- 28: ארגון הצ'אטים כמו בוואטסאפ ביזנס: תוויות, מועדפים וארכיון לכל שיחה, ורשימת התוויות של החנות.

alter table public.wa_conversations
  add column if not exists labels text[] not null default '{}',
  add column if not exists starred boolean not null default false,
  add column if not exists archived boolean not null default false;

-- רשימת התוויות (שם וצבע). המנהל עורך אותה מהאפליקציה.
insert into public.site_config (key, value) values ('wa_labels', '[
  {"id":"new","name":"לקוח חדש","color":"#53BDEB"},
  {"id":"interested","name":"בית חכם","color":"#7F66FF"},
  {"id":"ordering","name":"בהזמנה","color":"#FA6533"},
  {"id":"ordered","name":"הזמין","color":"#8696A0"},
  {"id":"no","name":"לא מעוניין","color":"#027EB5"}
]'::jsonb)
on conflict (key) do nothing;
