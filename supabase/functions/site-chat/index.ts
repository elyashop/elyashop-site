// Elyashop: the chat bubble on the website. Same AI, products and rules as the WhatsApp bot.
// Public endpoint. POST { session, text, page? } -> { reply, handoff }
// Conversations are stored like WhatsApp chats, with phone = "web:<session>", so they show up in the chats app.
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
const PER_SESSION_HOUR = 20;
const SITE_DAY = 400;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const session = String(b.session ?? "");
  const text = String(b.text ?? "").trim().slice(0, 800);
  if (!/^[a-f0-9]{16,40}$/.test(session) || !text) return json({ error: "bad request" }, 400);
  const phone = "web:" + session;

  const [{ data: botRow }, { data: siteRow }, { data: s }] = await Promise.all([
    db.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle(),
    db.from("site_config").select("value").eq("key", "site_chat").maybeSingle(),
    db.from("site_config").select("value").eq("key", "settings").maybeSingle(),
  ]);
  const cfg: BotConfig = { ...DEFAULT_CONFIG, ...(botRow?.value ?? {}) };
  const settings = s?.value ?? {};
  const wa = `https://wa.me/${String(settings.whatsapp || "972796948073").replace(/\D/g, "")}`;
  const fallback = `סליחה, אני לא זמין כרגע 🙏 אפשר לכתוב לנו בוואטסאפ ונחזור אליך: ${wa}`;
  if (siteRow?.value?.enabled === false) return json({ reply: fallback, handoff: true, off: true });

  // Rate limits: protect the free AI quota from abuse.
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const dayAgo = new Date(Date.now() - 86400_000).toISOString();
  const [{ count: mine }, { count: all }] = await Promise.all([
    db.from("wa_messages").select("id", { count: "exact", head: true }).eq("phone", phone).eq("direction", "in").gte("created_at", hourAgo),
    db.from("wa_messages").select("id", { count: "exact", head: true }).like("phone", "web:%").eq("direction", "in").gte("created_at", dayAgo),
  ]);
  if ((mine ?? 0) >= PER_SESSION_HOUR) return json({ reply: `כתבת הרבה הודעות בזמן קצר 🙂 נמשיך בוואטסאפ? ${wa}`, handoff: false });
  if ((all ?? 0) >= SITE_DAY) return json({ reply: fallback, handoff: false });

  const now = new Date().toISOString();
  const page = String(b.page ?? "").slice(0, 200);
  await db.from("wa_conversations").upsert({ phone, name: "מבקר באתר", last_customer_at: now, updated_at: now }, { onConflict: "phone" });
  const { data: inserted } = await db.from("wa_messages").insert({ phone, direction: "in", body: text, meta: { via: "site", page } }).select("id").single();

  const [{ data: cfgRows }, { data: products }, { data: hist }] = await Promise.all([
    db.from("site_config").select("key,value").in("key", ["faq", "policies"]),
    db.from("products").select("id,name,description,features,specs,sort_order,product_variants(option,price,compare_at_price,active,sort_order)").eq("active", true).order("sort_order"),
    db.from("wa_messages").select("direction,body").eq("phone", phone).gte("created_at", dayAgo).order("id", { ascending: false }).limit(20),
  ]);
  const m = Object.fromEntries((cfgRows ?? []).map((r: any) => [r.key, r.value]));
  const site = String(settings.siteUrl || "https://www.elyashop.net").replace(/\/$/, "");
  const nowText = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "long", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date());
  const system = buildSystemPrompt({
    cfg, settings, products: products ?? [], faq: m.faq ?? [], policies: m.policies ?? [], orders: [], customerName: "", nowText,
  }) + `

חשוב — הערוץ הנוכחי: אתה עונה בחלונית הצ'אט שבאתר ${site}, לא בוואטסאפ. התעלם מכל מה שנאמר למעלה על הזמנות לפי מספר טלפון.
- הלקוח כבר באתר, אפשר להפנות אותו ישירות לעמוד מוצר בקישור.
- אין לך גישה להזמנות. לשאלה על הזמנה קיימת: הפנה לעמוד המעקב ${site}/track או לוואטסאפ ${wa}.
- כשצריך להעביר לנציג (handoff=true): בקש מהלקוח להשאיר כאן שם ומספר טלפון והצוות יחזור אליו, או להמשיך בוואטסאפ: ${wa}. אל תבקש שום פרט אחר.
- אם הלקוח השאיר מספר טלפון: תודה קצרה, אמור שהצוות יחזור אליו, וסמן handoff=true עם השם והמספר ב-reason.
- אל תבקש ואל תקבל פרטי תשלום או תעודת זהות.`;

  const history = ((hist ?? []) as HistoryRow[]).reverse();
  const r = await callGemini(env("GEMINI_API_KEY"), [cfg.model, cfg.fallbackModel], {
    systemInstruction: { parts: [{ text: system }] },
    contents: toGeminiContents(history),
    generationConfig: {
      temperature: 0.3, maxOutputTokens: 1024, responseMimeType: "application/json",
      responseSchema: { type: "OBJECT", properties: { reply: { type: "STRING" }, handoff: { type: "BOOLEAN" }, reason: { type: "STRING" } }, required: ["reply", "handoff"] },
    },
  }, { deadlineMs: 45_000, log: (...a) => console.log("[site-chat]", ...a) });

  const parsed = r.ok ? parseModelJson((r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("")) : null;
  const reply = parsed?.reply || fallback;
  const handoff = parsed ? parsed.handoff : true;
  await db.from("wa_messages").insert({ phone, direction: "out_bot", body: reply, meta: { via: "site", model: r.ok ? r.model : null } });
  if (handoff) {
    await db.from("wa_conversations").update({
      handoff_reason: (parsed?.reason || "ה-AI לא הצליח לענות בצ'אט באתר").slice(0, 300), updated_at: new Date().toISOString(),
    }).eq("phone", phone);
  }
  if (!inserted) console.log("[site-chat] insert failed");
  return json({ reply, handoff });
});
