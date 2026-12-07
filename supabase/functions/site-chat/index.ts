// Elyashop: the chat bubble on the website. Same AI, products and rules as the WhatsApp bot.
// Public endpoint.
//   POST { action: "send", session, text, page? } -> { messages: [...new], cart?: [{variant_id, qty}], waiting? }
//   POST { action: "poll", session, after }       -> { messages: [...replies with id > after] }
// Conversations are stored like WhatsApp chats, with phone = "web:<session>", so they show up in the chats app,
// and the owner can answer from there (the reply appears in the site chat).
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildSystemPrompt, callGemini, DEFAULT_CONFIG, parseModelJson, toGeminiContents, type BotConfig, type HistoryRow } from "./logic.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const PER_SESSION_HOUR = 30;
const SITE_DAY = 400;
const DEFAULT_NAME = "מבקר באתר";
const out = (r: any) => ({ id: r.id, from: r.direction === "in" ? "me" : r.direction === "out_owner" ? "owner" : "bot", text: r.body });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const session = String(b.session ?? "");
  if (!/^[a-f0-9]{16,40}$/.test(session)) return json({ error: "bad request" }, 400);
  const phone = "web:" + session;

  if (b.action === "poll") {
    const after = Number(b.after) || 0;
    const { data } = await db.from("wa_messages").select("id,direction,body").eq("phone", phone).neq("direction", "in").gt("id", after).order("id").limit(30);
    return json({ messages: (data ?? []).map(out) });
  }

  const text = String(b.text ?? "").trim().slice(0, 800);
  if (!text) return json({ error: "bad request" }, 400);

  const [{ data: botRow }, { data: siteRow }, { data: s }, { data: conv }] = await Promise.all([
    db.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle(),
    db.from("site_config").select("value").eq("key", "site_chat").maybeSingle(),
    db.from("site_config").select("value").eq("key", "settings").maybeSingle(),
    db.from("wa_conversations").select("*").eq("phone", phone).maybeSingle(),
  ]);
  const cfg: BotConfig = { ...DEFAULT_CONFIG, ...(botRow?.value ?? {}) };
  const settings = s?.value ?? {};
  const wa = `https://wa.me/${String(settings.whatsapp || "972796948073").replace(/\D/g, "")}`;
  const fallback = `סליחה, אני לא זמין כרגע 🙏 אפשר לכתוב לנו בוואטסאפ ונחזור אליך: ${wa}`;
  const tmp = (t: string) => json({ messages: [{ id: 0, from: "bot", text: t }] });
  if (siteRow?.value?.enabled === false) return tmp(fallback);

  // Rate limits: protect the free AI quota from abuse.
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const dayAgo = new Date(Date.now() - 86400_000).toISOString();
  const [{ count: mine }, { count: all }] = await Promise.all([
    db.from("wa_messages").select("id", { count: "exact", head: true }).eq("phone", phone).eq("direction", "in").gte("created_at", hourAgo),
    db.from("wa_messages").select("id", { count: "exact", head: true }).like("phone", "web:%").eq("direction", "in").gte("created_at", dayAgo),
  ]);
  if ((mine ?? 0) >= PER_SESSION_HOUR) return tmp(`כתבת הרבה הודעות בזמן קצר 🙂 נמשיך בוואטסאפ? ${wa}`);
  if ((all ?? 0) >= SITE_DAY) return tmp(fallback);

  const now = new Date().toISOString();
  const page = String(b.page ?? "").slice(0, 200);
  if (conv) await db.from("wa_conversations").update({ last_customer_at: now, updated_at: now }).eq("phone", phone);
  else await db.from("wa_conversations").insert({ phone, name: DEFAULT_NAME, last_customer_at: now, updated_at: now });
  const { data: inMsg } = await db.from("wa_messages").insert({ phone, direction: "in", body: text, meta: { via: "site", page } }).select("id,direction,body").single();
  const msgs = inMsg ? [out(inMsg)] : [];

  // The owner took over this chat: no AI, the owner answers from the chats app.
  if (conv?.mode === "human" && conv.human_until && new Date(conv.human_until) > new Date()) {
    return json({ messages: msgs, waiting: true });
  }

  const [{ data: cfgRows }, { data: products }, { data: hist }] = await Promise.all([
    db.from("site_config").select("key,value").in("key", ["faq", "policies"]),
    db.from("products").select("id,name,description,features,specs,sort_order,product_variants(id,option,price,compare_at_price,active,sort_order)").eq("active", true).order("sort_order"),
    db.from("wa_messages").select("direction,body").eq("phone", phone).gte("created_at", dayAgo).order("id", { ascending: false }).limit(24),
  ]);
  const m = Object.fromEntries((cfgRows ?? []).map((r: any) => [r.key, r.value]));
  const site = String(settings.siteUrl || "https://www.elyashop.net").replace(/\/$/, "");
  const known = conv?.name && conv.name !== DEFAULT_NAME ? conv.name : "";
  const variants = (products ?? []).flatMap((p: any) => (p.product_variants ?? []).filter((v: any) => v.active)
    .map((v: any) => `${v.id} = ${p.name} · ${v.option} · ₪${v.price}`));
  const validIds = new Set((products ?? []).flatMap((p: any) => (p.product_variants ?? []).filter((v: any) => v.active).map((v: any) => String(v.id))));
  const nowText = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "long", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date());
  const system = buildSystemPrompt({
    cfg, settings, products: products ?? [], faq: m.faq ?? [], policies: m.policies ?? [], orders: [], customerName: known, nowText,
  }) + `

חשוב — הערוץ הנוכחי: אתה עונה בחלונית הצ'אט שבאתר ${site}, לא בוואטסאפ. התעלם מכל מה שנאמר למעלה על הזמנות לפי מספר טלפון.
- שם הלקוח: ${known || "עוד לא ידוע"}. בפתיחת הצ'אט הלקוח כבר נשאל איך קוראים לו. אם הוא כתב את שמו, פנה אליו בשמו והחזר אותו בשדה name. אם הוא שאל שאלה בלי לומר שם, ענה על השאלה ובקש את שמו פעם אחת בנימוס, בסוף. אל תתעקש.
- אל תבקש מספר טלפון סתם. בקש אותו רק כשצריך להעביר לנציג: הצעת מחיר, תקלה, החזרה, הזמנה גדולה, שאלה שאין לך עליה תשובה, או כשהלקוח מבקש נציג. כשהלקוח נותן מספר, החזר אותו בשדה phone (ספרות בלבד), אמור שהצוות יחזור אליו בהקדם, וסמן handoff=true.
- נציג מהצוות יכול גם לענות כאן בצ'אט. הודעות שמתחילות ב-[נכתב על ידי בעל החנות] נכתבו על ידיו.
- אין לך גישה להזמנות. לשאלה על הזמנה קיימת: הפנה לעמוד המעקב ${site}/track.
- סל קניות: אתה יכול להוסיף מוצרים לסל של הלקוח באתר. עשה זאת רק כשהלקוח ביקש או אישר מפורשות ("תוסיף לי", "אני רוצה לקנות", "כן"), וכשברור איזה דגם, צבע וכמות. אם חסר משהו (למשל צבע או מספר לחצנים) — שאל קודם. החזר בשדה cart את המזהים מהרשימה למטה בלבד, ובתשובה אמור מה הוספת והוסף בשורה נפרדת ${site}/checkout כדי להשלים את ההזמנה. הלקוח משלים את ההזמנה ואת הפרטים בעצמו בעמוד התשלום; אל תבקש כתובת או פרטי תשלום.
- אל תבקש ואל תקבל פרטי אשראי או תעודת זהות.

מזהים לסל (variant_id = מוצר · אפשרות · מחיר):
${variants.join("\n")}`;

  const history = ((hist ?? []) as HistoryRow[]).reverse();
  const r = await callGemini(env("GEMINI_API_KEY"), [cfg.model, cfg.fallbackModel], {
    systemInstruction: { parts: [{ text: system }] },
    contents: toGeminiContents(history),
    generationConfig: {
      temperature: 0.3, maxOutputTokens: 1024, responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          reply: { type: "STRING" }, handoff: { type: "BOOLEAN" }, reason: { type: "STRING" },
          name: { type: "STRING" }, phone: { type: "STRING" },
          cart: { type: "ARRAY", items: { type: "OBJECT", properties: { variant_id: { type: "STRING" }, qty: { type: "INTEGER" } }, required: ["variant_id", "qty"] } },
        },
        required: ["reply", "handoff"],
      },
    },
  }, { deadlineMs: 45_000, log: (...a) => console.log("[site-chat]", ...a) });

  let j: any = null;
  if (r.ok) {
    const raw = (r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
    const parsed = parseModelJson(raw);
    if (parsed) { try { j = { ...JSON.parse(raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "")), ...parsed }; } catch { j = parsed; } }
  }
  const reply = j?.reply || fallback;
  const handoff = j ? !!j.handoff : true;
  const cart = (Array.isArray(j?.cart) ? j.cart : [])
    .map((c: any) => ({ variant_id: String(c.variant_id ?? ""), qty: Math.max(1, Math.min(20, Number(c.qty) || 1)) }))
    .filter((c: any) => validIds.has(c.variant_id)).slice(0, 10);

  const { data: outMsg } = await db.from("wa_messages").insert({ phone, direction: "out_bot", body: reply, meta: { via: "site", model: r.ok ? r.model : null, cart: cart.length ? cart : undefined } }).select("id,direction,body").single();
  if (outMsg) msgs.push(out(outMsg));

  const patch: Record<string, unknown> = {};
  const name = String(j?.name ?? "").trim().slice(0, 60);
  if (name && name !== known) patch.name = name;
  const ph = String(j?.phone ?? "").replace(/\D/g, "");
  if (ph.length >= 9 && ph.length <= 13) patch.contact_phone = ph;
  if (handoff) patch.handoff_reason = (j?.reason || "ה-AI לא הצליח לענות בצ'אט באתר").slice(0, 300);
  if (Object.keys(patch).length) await db.from("wa_conversations").update({ ...patch, updated_at: new Date().toISOString() }).eq("phone", phone);

  return json({ messages: msgs, cart });
});
