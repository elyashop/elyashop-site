// Elyashop admin actions for WhatsApp and marketing. Only signed-in store admins may call it.
// POST { action: "send", phone, text }            -> sends a WhatsApp reply as the store and pauses the bot in that chat
// POST { action: "simulate", messages: [{from:"customer"|"bot", text}], phone? } -> the reply the WhatsApp bot would give (nothing is sent)
// POST { action: "marketing", goal, channels, productIds, tone, notes } -> ad / post / broadcast drafts from the store's data
// POST { action: "profile_get" }                   -> the number's WhatsApp business profile and display name
// POST { action: "profile_set", profile, photo? }  -> updates the business profile (photo: base64 JPEG, optional)
// POST { action: "assist", phone, question? }       -> a suggested reply and advice for the owner (nothing is sent)
// POST { action: "send_rich", phone, kind, ... }     -> sends what the bot sends: products, a ready cart, the menu, the site
// POST { action: "insights", from, to }             -> what customers asked in a date range (nothing is sent)
// POST { action: "ads", from, to }                  -> which ads brought customers to WhatsApp, and their orders
// POST { action: "ad_draft", productIds, goal, notes } -> 3 versions of a click-to-WhatsApp ad (nothing is published)
// POST { action: "ad_draft", kind: "site", productIds, goal, notes, landing } -> 3 versions of a link ad to the site (nothing is published)
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildSystemPrompt, callGemini, DEFAULT_CONFIG, parseModelJson, toGeminiContents, type BotConfig, type HistoryRow } from "./logic.ts";
// cart.ts is a copy of supabase/functions/whatsapp-webhook/cart.ts (each function is deployed on its own). Keep them the same.
import { activeVariants, addToCart, checkoutMessage, indexVariants, logLine, MAX_LINES, MAX_QTY, menuMessage, money, productCard, shipFrom, siteMessage, type CartItem, type Product } from "./cart.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const GRAPH = `https://graph.facebook.com/${env("WA_GRAPH_VERSION") || "v23.0"}`;
const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  // Who is calling? Use their own token and the existing is_admin() check.
  const auth = req.headers.get("Authorization") ?? "";
  // Maintenance access for automated checks: the webhook verify token kept in vault.
  const maint = req.headers.get("x-maint-key");
  let maintOk = false;
  if (maint) { const { data: t } = await admin.rpc("_wa_secret", { p_name: "wa_verify_token" }); maintOk = !!t && t === maint; }
  let anonKey = env("SUPABASE_ANON_KEY");
  if (!anonKey) { try { anonKey = Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string; } catch { /* ignore */ } }
  if (!maintOk && !auth.startsWith("Bearer ")) return json({ error: "צריך להתחבר" }, 401);
  const asUser = createClient(env("SUPABASE_URL"), anonKey, {
    global: { headers: { Authorization: auth } }, auth: { persistSession: false },
  });
  const { data: isAdmin } = maintOk ? { data: true } : await asUser.rpc("is_admin");
  if (isAdmin !== true) return json({ error: "רק מנהל החנות יכול לבצע פעולה זו" }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  try {
    if (body.action === "send") return json(await sendReply(String(body.phone ?? ""), String(body.text ?? "")));
    if (body.action === "marketing") return json(await marketing(body));
    if (body.action === "simulate") return json(await simulate(body));
    if (body.action === "profile_get") return json(await profileGet());
    if (body.action === "profile_set") return json(await profileSet(body));
    if (body.action === "assist") return json(await assist(body));
    if (body.action === "send_rich") return json(await sendRich(body));
    if (body.action === "insights") return json(await insights(body));
    if (body.action === "ads") return json(await ads(body));
    if (body.action === "ad_draft") return json(await adDraft(body));
    return json({ error: "unknown action" }, 400);
  } catch (err) {
    console.log("[wa-admin] error", String(err));
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});

async function sendReply(phone: string, text: string) {
  text = text.trim();
  if (!phone || !text) throw new Error("חסר מספר או טקסט");
  const isPhone = /^\d+$/.test(phone);
  const res = await fetch(`${GRAPH}/${env("WA_PHONE_NUMBER_ID")}/messages`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${env("WA_ACCESS_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...(isPhone ? { to: phone } : { recipient: phone }), type: "text", text: { body: text.slice(0, 4000) } }),
  });
  const j = await res.json().catch(() => ({}));
  const wamid = j?.messages?.[0]?.id ?? null;
  if (!wamid) {
    const code = j?.error?.code;
    const why = code === 131047 || code === 131026
      ? "עברו יותר מ-24 שעות מההודעה האחרונה של הלקוח, ו-WhatsApp מאפשר אז רק הודעת תבנית מאושרת."
      : code === 131030 ? "המספר לא ברשימת הנמענים לבדיקה (במצב ניסיון)." : (j?.error?.message ?? "השליחה נכשלה");
    throw new Error(why);
  }
  const { data: cfgRow } = await admin.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle();
  const pause = Number(cfgRow?.value?.humanPauseHours ?? 12);
  await admin.from("wa_messages").insert({ phone, direction: "out_owner", body: text, wa_message_id: wamid, meta: { via: "dashboard" } });
  await admin.from("wa_conversations").update({
    mode: "human", human_until: new Date(Date.now() + pause * 3600_000).toISOString(), updated_at: new Date().toISOString(),
  }).eq("phone", phone);
  return { ok: true };
}

const GOALS: Record<string, string> = {
  sale: "מבצע / הנחה לזמן מוגבל",
  launch: "השקת מוצר או הכרת מוצר",
  shabbat: "בית חכם ששומר שבת, לקראת שבת וחגים",
  trust: "בניית אמון: התקנה פשוטה, בלי קו אפס, תמיכה בעברית",
  retarget: "החזרת מתעניינים שלא קנו",
};
const CHANNELS: Record<string, string> = {
  fb_ad: "מודעה בפייסבוק/אינסטגרם עם כפתור 'שליחת הודעה בוואטסאפ' (כותרת עד 40 תווים, טקסט ראשי עד 3 שורות קצרות)",
  post: "פוסט אורגני לפייסבוק/אינסטגרם (טקסט מלא + 3-6 האשטגים בעברית)",
  story: "סטורי (עד 2 שורות טקסט גדולות על התמונה + הנחיה קצרה ללחיצה)",
  broadcast: "הודעת תפוצה בוואטסאפ ללקוחות שהסכימו לקבל עדכונים (קצרה, אישית, עם קריאה לפעולה)",
};

async function marketing(b: any) {
  const goal = GOALS[b.goal] ?? String(b.goal ?? "").slice(0, 200);
  const channels: string[] = (Array.isArray(b.channels) ? b.channels : ["fb_ad"]).filter((c: string) => CHANNELS[c]).slice(0, 4);
  if (!channels.length) throw new Error("לא נבחר ערוץ");
  const ids: string[] = Array.isArray(b.productIds) ? b.productIds.slice(0, 6) : [];

  let q = admin.from("products").select("id,name,description,features,product_variants(option,price,compare_at_price,active)").eq("active", true).order("sort_order");
  if (ids.length) q = q.in("id", ids);
  const [{ data: products }, { data: cfg }, { data: asked }] = await Promise.all([
    q,
    admin.from("site_config").select("key,value").in("key", ["settings", "faq"]),
    admin.from("wa_messages").select("body").eq("direction", "in").gte("created_at", new Date(Date.now() - 45 * 86400_000).toISOString())
      .order("id", { ascending: false }).limit(150),
  ]);
  const m = Object.fromEntries((cfg ?? []).map((r: any) => [r.key, r.value]));
  const s = m.settings ?? {};
  const productText = (products ?? []).map((p: any) => {
    const v = (p.product_variants ?? []).filter((x: any) => x.active !== false)
      .map((x: any) => `${x.option} ₪${x.price}${x.compare_at_price ? ` (במקום ₪${x.compare_at_price})` : ""}`).join(", ");
    return `- ${p.name}: ${p.description} | ${v} | ${(p.features ?? []).join("; ")}`;
  }).join("\n");
  const customerVoice = (asked ?? []).map((r: any) => String(r.body).slice(0, 200)).filter((t: string) => t && !t.startsWith("[")).join("\n");

  const system = `אתה קופירייטר ישראלי מנוסה לחנות אונליין קטנה בשם ${s.storeName || "Elyashop"} (${s.siteUrl || "https://www.elyashop.net"}) שמוכרת מתגים ומוצרי בית חכם.
כתוב בעברית טבעית, חמה וקצרה, בגובה העיניים. בלי סופרלטיבים ריקים, בלי הבטחות שאי אפשר לעמוד בהן, ובלי להמציא מחירים, הנחות, קופונים או מועדים שלא מופיעים כאן.
${b.notes ? `הנחיות מבעל החנות: ${String(b.notes).slice(0, 600)}\n` : ""}טון: ${String(b.tone || "חם ופשוט").slice(0, 80)}.
מטרה: ${goal}.
משלוח: ₪${s.shippingCost ?? "?"}, חינם מעל ₪${s.freeShippingFrom ?? "?"}. וואטסאפ: ${s.whatsappDisplay || ""}.

מוצרים:
${productText}

שאלות נפוצות באתר:
${(m.faq ?? []).map((f: any) => `- ${f.q} ${f.a}`).join("\n")}

מה לקוחות כתבו לנו בוואטסאפ לאחרונה (השתמש כדי להבין מה מעניין ומדאיג אותם; אל תצטט פרטים מזהים):
${customerVoice || "(עדיין אין הודעות)"}`;

  const ask = `כתוב 3 גרסאות שונות זו מזו לכל אחד מהערוצים האלה:
${channels.map((c) => `- ${c}: ${CHANNELS[c]}`).join("\n")}
לכל גרסה: headline (כותרת קצרה, ריק אם לא רלוונטי לערוץ), text (הטקסט המלא), cta (כפתור/קריאה לפעולה), image (רעיון קצר לתמונה או לסרטון בעברית).
בנוסף insights: עד 5 נקודות קצרות על מה שלקוחות שואלים או מתלבטים לגביו, ואיך לנצל את זה בשיווק.`;

  const schema = {
    type: "OBJECT",
    properties: {
      insights: { type: "ARRAY", items: { type: "STRING" } },
      items: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: { channel: { type: "STRING" }, headline: { type: "STRING" }, text: { type: "STRING" }, cta: { type: "STRING" }, image: { type: "STRING" } },
          required: ["channel", "text"],
        },
      },
    },
    required: ["items"],
  };

  const { data: botCfg } = await admin.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle();
  const models = [botCfg?.value?.model || "gemini-flash-latest", botCfg?.value?.fallbackModel || "gemini-flash-lite-latest"];
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callGemini(env("GEMINI_API_KEY"), models, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: ask }] }],
      generationConfig: { temperature: 0.9, maxOutputTokens: 4096, responseMimeType: "application/json", responseSchema: schema },
    }, { deadlineMs: 90_000 });
    if (!r.ok) { lastErr = r.error; break; }
    const text = (r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
    try {
      const out = JSON.parse(text);
      return { insights: out.insights ?? [], items: (out.items ?? []).filter((i: any) => i?.text) };
    } catch { lastErr = "תשובה לא תקינה מה-AI"; }
  }
  throw new Error(lastErr.includes("quota") || lastErr.includes("RESOURCE_EXHAUSTED")
    ? "נגמרה המכסה החינמית של ה-AI להיום. נסה שוב מחר, או עבור למסלול בתשלום."
    : `ה-AI לא הצליח לכתוב כרגע (${lastErr})`);
}

// A click-to-WhatsApp ad for chosen products: 3 versions, each with the ready message the customer sends,
// and a short note for the bot on what to say first. Nothing is published or sent.
async function adDraft(b: any) {
  const ids: string[] = (Array.isArray(b.productIds) ? b.productIds : []).map(String).slice(0, 3);
  if (!ids.length) throw new Error("בחר לפחות מוצר אחד");
  const goal = GOALS[b.goal] ?? GOALS.launch;
  const [{ data: products }, { data: cfg }, { data: asked }, { data: botCfg }] = await Promise.all([
    admin.from("products").select("id,name,description,features,product_variants(option,price,compare_at_price,active)").in("id", ids),
    admin.from("site_config").select("key,value").in("key", ["settings", "faq"]),
    admin.from("wa_messages").select("body").eq("direction", "in").gte("created_at", new Date(Date.now() - 45 * 86400_000).toISOString())
      .order("id", { ascending: false }).limit(120),
    admin.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle(),
  ]);
  if (!(products ?? []).length) throw new Error("המוצרים לא נמצאו");
  const m = Object.fromEntries((cfg ?? []).map((r: any) => [r.key, r.value]));
  const s = m.settings ?? {};
  const productText = (products ?? []).map((p: any) => {
    const v = (p.product_variants ?? []).filter((x: any) => x.active !== false)
      .map((x: any) => `${x.option} ₪${x.price}${x.compare_at_price ? ` (במקום ₪${x.compare_at_price})` : ""}`).join(", ");
    return `- ${p.name}: ${p.description} | ${v} | ${(p.features ?? []).join("; ")}`;
  }).join("\n");
  const customerVoice = (asked ?? []).map((r: any) => String(r.body).slice(0, 160)).filter((t: string) => t && !t.startsWith("[")).join("\n");
  const site = b.kind === "site";
  const landing = ({ product: "לדף המוצר באתר", cart: "לעמוד התשלום באתר, כשהמוצרים כבר בסל", home: "לדף הבית של האתר" } as Record<string, string>)[String(b.landing)] ?? "לאתר";
  const system = `אתה קופירייטר ישראלי מנוסה שכותב מודעות קצרות לפייסבוק ואינסטגרם עבור חנות אונליין קטנה בשם ${s.storeName || "Elyashop"}, שמוכרת מתגים ומוצרי בית חכם.
${site ? `המודעה היא מודעת קישור: תמונה, טקסט, כותרת ותיאור קצר מתחתיה, וכפתור "לקנייה". לחיצה עליה מובילה ${landing}, שם הלקוח קונה לבד ויש גם עוזר חכם באתר.` : `המודעה היא מסוג "שליחת הודעה בווטסאפ": לחיצה עליה פותחת צ'אט בווטסאפ עם החנות, ובתיבת הכתיבה של הלקוח כבר מחכה הודעה מוכנה. בצד השני עונה בוט חכם של החנות.`}
כתוב בעברית טבעית, חמה וקצרה. בלי סופרלטיבים ריקים, בלי הבטחות שאי אפשר לעמוד בהן, ובלי להמציא מחירים, הנחות, קופונים, מועדים או מלאי שלא מופיעים כאן.
מטרה: ${goal}.
${b.notes ? `הנחיות מבעל החנות: ${String(b.notes).slice(0, 500)}\n` : ""}משלוח: ₪${s.shippingCost ?? "?"}, חינם מעל ₪${s.freeShippingFrom ?? "?"}.

המוצרים של המודעה:
${productText}

שאלות נפוצות:
${(m.faq ?? []).slice(0, 12).map((f: any) => `- ${f.q} ${f.a}`).join("\n")}

מה לקוחות כתבו לנו לאחרונה (כדי להבין מה מעניין ומדאיג אותם; אל תצטט פרטים מזהים):
${customerVoice || "(עדיין אין הודעות)"}`;
  const askSite = `כתוב 3 גרסאות שונות זו מזו של המודעה. לכל גרסה:
- name: שם קצר לתבנית, 2-4 מילים, כדי שבעל החנות יזהה אותה.
- text: הטקסט הראשי, עד 3 שורות קצרות.
- headline: כותרת עד 40 תווים, מופיעה מתחת לתמונה.
- description: תיאור קצר מתחת לכותרת, עד 30 תווים (למשל מחיר או משלוח, רק ממה שמופיע כאן).
- image: רעיון קצר לתמונה או לסרטון.`;
  const ask = site ? askSite : `כתוב 3 גרסאות שונות זו מזו של המודעה. לכל גרסה:
- name: שם קצר לתבנית, 2-4 מילים, כדי שבעל החנות יזהה אותה.
- headline: כותרת עד 40 תווים.
- text: הטקסט הראשי, עד 3 שורות קצרות.
- greeting: ההודעה המוכנה שהלקוח שולח, בגוף ראשון, עד 70 תווים, טבעית ופשוטה (למשל "היי, ראיתי את המודעה על ... אשמח לפרטים").
- hint: משפט אחד לבוט: מה לומר ללקוח קודם כשהוא מגיע מהמודעה הזו, בלי להמציא.
- image: רעיון קצר לתמונה או לסרטון.`;
  const schema = site ? {
    type: "OBJECT",
    properties: {
      items: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: { name: { type: "STRING" }, headline: { type: "STRING" }, text: { type: "STRING" }, description: { type: "STRING" }, image: { type: "STRING" } },
          required: ["headline", "text"],
        },
      },
    },
    required: ["items"],
  } : {
    type: "OBJECT",
    properties: {
      items: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: { name: { type: "STRING" }, headline: { type: "STRING" }, text: { type: "STRING" }, greeting: { type: "STRING" }, hint: { type: "STRING" }, image: { type: "STRING" } },
          required: ["headline", "text", "greeting"],
        },
      },
    },
    required: ["items"],
  };
  const models = [botCfg?.value?.model || "gemini-flash-latest", botCfg?.value?.fallbackModel || "gemini-flash-lite-latest"];
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callGemini(env("GEMINI_API_KEY"), models, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: ask }] }],
      generationConfig: { temperature: 0.9, maxOutputTokens: 2048, responseMimeType: "application/json", responseSchema: schema },
    }, { deadlineMs: 60_000 });
    if (!r.ok) { lastErr = r.error; break; }
    try {
      const out = JSON.parse((r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""));
      const cut = (x: unknown, n: number) => String(x ?? "").trim().slice(0, n);
      const items = site
        ? (out.items ?? []).filter((i: any) => i?.text && i?.headline).slice(0, 3).map((i: any) => ({
          name: cut(i.name, 40), headline: cut(i.headline, 60), text: cut(i.text, 500), description: cut(i.description, 60), image: cut(i.image, 200),
        }))
        : (out.items ?? []).filter((i: any) => i?.text && i?.greeting).slice(0, 3).map((i: any) => ({
        name: cut(i.name, 40), headline: cut(i.headline, 60), text: cut(i.text, 500), greeting: cut(i.greeting, 120), hint: cut(i.hint, 300), image: cut(i.image, 200),
      }));
      if (items.length) return { items };
      lastErr = "תשובה ריקה מה-AI";
    } catch { lastErr = "תשובה לא תקינה מה-AI"; }
  }
  throw new Error(lastErr.includes("quota") || lastErr.includes("RESOURCE_EXHAUSTED")
    ? "נגמרה המכסה החינמית של ה-AI להיום. נסה שוב מחר."
    : `ה-AI לא הצליח לכתוב כרגע (${lastErr})`);
}

// Same prompt, data and model as the WhatsApp bot, without WhatsApp. Nothing is stored or sent.
async function simulate(b: any) {
  const msgs: { from: string; text: string }[] = (Array.isArray(b.messages) ? b.messages : []).slice(-20);
  if (!msgs.length || msgs[msgs.length - 1].from !== "customer") throw new Error("חסרה הודעה של לקוח");
  const phone = String(b.phone ?? "").replace(/\D/g, "").replace(/^0/, "972");
  const [{ data: botRow }, { data: cfgRows }, { data: products }, orders] = await Promise.all([
    admin.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle(),
    admin.from("site_config").select("key,value").in("key", ["settings", "faq", "policies"]),
    admin.from("products").select("id,name,description,features,specs,sort_order,product_variants(option,price,compare_at_price,active,sort_order)").eq("active", true).order("sort_order"),
    phone ? admin.rpc("_wa_customer_orders", { p_wa_id: phone }) : Promise.resolve({ data: [] }),
  ]);
  const cfg: BotConfig = { ...DEFAULT_CONFIG, ...(botRow?.value ?? {}) };
  const m = Object.fromEntries((cfgRows ?? []).map((r: any) => [r.key, r.value]));
  const nowText = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "long", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date());
  const system = buildSystemPrompt({
    cfg, settings: m.settings ?? {}, products: products ?? [], faq: m.faq ?? [], policies: m.policies ?? [],
    orders: (orders as any).data ?? [], customerName: String(b.name ?? "").slice(0, 60), nowText,
  });
  const history: HistoryRow[] = msgs.map((x) => ({ direction: x.from === "customer" ? "in" : "out_bot", body: String(x.text ?? "").slice(0, 2000) }));
  const contents = toGeminiContents(history);
  const r = await callGemini(env("GEMINI_API_KEY"), [cfg.model, cfg.fallbackModel], {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: {
      temperature: 0.3, maxOutputTokens: 1024, responseMimeType: "application/json",
      responseSchema: { type: "OBJECT", properties: { reply: { type: "STRING" }, handoff: { type: "BOOLEAN" }, reason: { type: "STRING" }, transcript: { type: "STRING" } }, required: ["reply", "handoff"] },
    },
  }, { deadlineMs: 60_000 });
  let lastErr = r.ok ? "" : r.error;
  if (r.ok) {
    const parsed = parseModelJson((r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""));
    if (parsed?.reply) return { reply: parsed.reply, handoff: parsed.handoff, reason: parsed.reason, model: r.model };
    lastErr = "תשובה לא תקינה מה-AI";
  }
  if (cfg.handoffMessage) return { reply: cfg.handoffMessage, handoff: true, reason: /high demand|overloaded|UNAVAILABLE|503|quota|RESOURCE_EXHAUSTED|429/i.test(lastErr) ? 'ה-AI של גוגל היה עמוס גם אחרי כמה ניסיונות. זו ההודעה שהלקוח היה מקבל.' : `ה-AI לא ענה (${lastErr}). זו ההודעה שהלקוח היה מקבל.`, model: "" };
  throw new Error(lastErr);
}

// ---------- WhatsApp business profile ----------
const PROFILE_FIELDS = "about,address,description,email,profile_picture_url,websites,vertical";
const VERTICALS = ["UNDEFINED", "OTHER", "AUTO", "BEAUTY", "APPAREL", "EDU", "ENTERTAIN", "EVENT_PLAN", "FINANCE", "GROCERY", "GOVT", "HOTEL", "HEALTH", "NONPROFIT", "PROF_SERVICES", "RETAIL", "TRAVEL", "RESTAURANT"];
const graphGet = async (path: string) => {
  const r = await fetch(`${GRAPH}/${path}`, { headers: { Authorization: `Bearer ${env("WA_ACCESS_TOKEN")}` }, signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j?.error) throw new Error(j?.error?.message ?? `Meta החזירה שגיאה (${r.status})`);
  return j;
};

async function profileGet() {
  const id = env("WA_PHONE_NUMBER_ID");
  const [p, n] = await Promise.all([
    graphGet(`${id}/whatsapp_business_profile?fields=${PROFILE_FIELDS}`),
    graphGet(`${id}?fields=verified_name,name_status,display_phone_number,quality_rating`).catch(() => ({})),
  ]);
  return { profile: p?.data?.[0] ?? {}, number: n };
}

async function profileSet(b: any) {
  const p = b.profile ?? {};
  const cut = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
  const out: Record<string, unknown> = { messaging_product: "whatsapp" };
  if ("about" in p) out.about = cut(p.about, 139);
  if ("description" in p) out.description = cut(p.description, 512);
  if ("address" in p) out.address = cut(p.address, 256);
  if ("email" in p) out.email = cut(p.email, 128);
  if (Array.isArray(p.websites)) out.websites = p.websites.map((w: unknown) => cut(w, 256)).filter((w: string) => /^https?:\/\//.test(w)).slice(0, 2);
  if ("vertical" in p && VERTICALS.includes(String(p.vertical))) out.vertical = String(p.vertical);
  if (out.about === "") delete out.about; // WhatsApp requires at least one character in "about"
  if (typeof b.photo === "string" && b.photo) out.profile_picture_handle = await uploadPhoto(b.photo);
  const r = await fetch(`${GRAPH}/${env("WA_PHONE_NUMBER_ID")}/whatsapp_business_profile`, {
    method: "POST", signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${env("WA_ACCESS_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify(out),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j?.error) throw new Error(j?.error?.error_user_msg ?? j?.error?.message ?? "העדכון נכשל");
  return await profileGet();
}

// Meta's resumable upload: open a session on the app, send the bytes, get a handle for the profile picture.
async function uploadPhoto(b64: string) {
  const bytes = Uint8Array.from(atob(b64.replace(/^data:[^,]+,/, "")), (c) => c.charCodeAt(0));
  if (bytes.length > 5 * 1024 * 1024) throw new Error("התמונה גדולה מדי (עד 5MB)");
  const app = await graphGet("app");
  const token = env("WA_ACCESS_TOKEN");
  const s = await fetch(`${GRAPH}/${app.id}/uploads?file_name=profile.jpg&file_length=${bytes.length}&file_type=image/jpeg`, {
    method: "POST", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
  }).then((r) => r.json());
  if (!s?.id) throw new Error(s?.error?.message ?? "העלאת התמונה נכשלה");
  const u = await fetch(`${GRAPH}/${s.id}`, {
    method: "POST", headers: { Authorization: `OAuth ${token}`, file_offset: "0" }, body: bytes, signal: AbortSignal.timeout(30_000),
  }).then((r) => r.json());
  if (!u?.h) throw new Error(u?.error?.message ?? "העלאת התמונה נכשלה");
  return u.h as string;
}

// ---------- shared store data ----------
const PRODUCT_COLS = "id,name,description,category,features,specs,sort_order,image_url,images,product_variants(id,option,price,compare_at_price,active,sort_order,image_url)";
async function storeData() {
  const [{ data: botRow }, { data: cfgRows }, { data: products }] = await Promise.all([
    admin.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle(),
    admin.from("site_config").select("key,value").in("key", ["settings", "faq", "policies"]),
    admin.from("products").select(PRODUCT_COLS).eq("active", true).order("sort_order"),
  ]);
  const cfg: BotConfig = { ...DEFAULT_CONFIG, ...(botRow?.value ?? {}) };
  const m = Object.fromEntries((cfgRows ?? []).map((r: any) => [r.key, r.value]));
  const settings = m.settings ?? {};
  const site = String(settings.siteUrl || "https://www.elyashop.net").replace(/\/$/, "");
  return { cfg, m, settings, site, products: (products ?? []) as Product[], productUrl: cfg.productUrl || `${site}/products/{id}/` };
}

// ---------- consult the AI about what to answer (nothing is sent) ----------
async function assist(b: any) {
  const phone = String(b.phone ?? "");
  if (!phone) throw new Error("חסרה שיחה");
  const question = String(b.question ?? "").trim().slice(0, 600);
  const [{ cfg, m, settings, products }, { data: conv }, { data: hist }, orders] = await Promise.all([
    storeData(),
    admin.from("wa_conversations").select("name,contact_phone").eq("phone", phone).maybeSingle(),
    admin.from("wa_messages").select("direction,body,created_at").eq("phone", phone).order("id", { ascending: false }).limit(30),
    /^\d+$/.test(phone) ? admin.rpc("_wa_customer_orders", { p_wa_id: phone }) : Promise.resolve({ data: [] }),
  ]);
  const nowText = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "long", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date());
  const store = buildSystemPrompt({
    cfg, settings, products, faq: m.faq ?? [], policies: m.policies ?? [],
    orders: (orders as any).data ?? [], customerName: String(conv?.name ?? ""), nowText,
  });
  const chat = ((hist ?? []) as any[]).reverse()
    .map((h) => `${h.direction === "in" ? "לקוח" : h.direction === "out_bot" ? "בוט" : "בעל החנות"}: ${String(h.body ?? "").slice(0, 700)}`).join("\n");
  const system = `אתה יועץ של בעל החנות Elyashop. בעל החנות מנהל שיחת ווטסאפ עם לקוח ומתייעץ איתך מה לענות.
הנה כל המידע שהבוט של החנות מכיר (מוצרים, מחירים, מדיניות, ההזמנות של הלקוח הזה). השתמש רק בו, ואל תמציא מחירים, הנחות, מלאי או מועדים:
---
${store}
---
מזהי מוצרים (product_id = שם):
${products.map((p) => `${p.id} = ${p.name}`).join("\n")}

החזר JSON: {"reply": "...", "note": "...", "show": ["product_id", ...]}
- reply: טיוטת הודעה ללקוח, בשמו של בעל החנות, בגוף ראשון, קצרה וחמה כמו הודעת ווטסאפ, בשפה שבה הלקוח כותב. בלי קישורים למוצרים שמופיעים ב-show.
- note: עצה קצרה לבעל החנות (עד 2 משפטים, בעברית): מה הלקוח רוצה, ומה כדאי לשים לב אליו. אם בעל החנות שאל שאלה, ענה עליה כאן.
- show: עד 3 מוצרים שכדאי לשלוח ללקוח ככרטיס עם כפתור "הוספה לסל", אם זה עוזר. אחרת רשימה ריקה.`;
  const ask = `השיחה עד עכשיו:\n${chat || "(אין הודעות)"}\n\n${question ? `השאלה של בעל החנות: ${question}` : "מה לענות ללקוח עכשיו?"}`;
  const r = await callGemini(env("GEMINI_API_KEY"), [cfg.model, cfg.fallbackModel], {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: ask }] }],
    generationConfig: {
      temperature: 0.4, maxOutputTokens: 1024, responseMimeType: "application/json",
      responseSchema: { type: "OBJECT", properties: { reply: { type: "STRING" }, note: { type: "STRING" }, show: { type: "ARRAY", items: { type: "STRING" } } }, required: ["reply"] },
    },
  }, { deadlineMs: 60_000 });
  if (!r.ok) throw new Error(/quota|RESOURCE_EXHAUSTED|429/i.test(r.error) ? "נגמרה המכסה החינמית של ה-AI להיום" : "ה-AI עמוס כרגע, נסה שוב עוד רגע");
  try {
    const out = JSON.parse((r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""));
    const ids = new Set(products.map((p) => String(p.id)));
    return { reply: String(out.reply ?? ""), note: String(out.note ?? ""), show: (out.show ?? []).map(String).filter((id: string) => ids.has(id)).slice(0, 3) };
  } catch { throw new Error("תשובה לא תקינה מה-AI, נסה שוב"); }
}

// ---------- send what the bot sends: product cards, a product list, a ready cart, the menu, the site ----------
// Sent as the store, but the bot is NOT paused: the buttons in these messages are answered by the bot.
async function sendRich(b: any) {
  const phone = String(b.phone ?? "");
  if (!phone) throw new Error("חסרה שיחה");
  const { settings, site, products, productUrl } = await storeData();
  const known = indexVariants(products);
  const byId = new Map(products.map((p) => [String(p.id), p]));
  const { data: conv } = await admin.from("wa_conversations").select("last_customer_at").eq("phone", phone).maybeSingle();
  if (!conv?.last_customer_at || Date.now() - new Date(conv.last_customer_at).getTime() > 24 * 3600_000)
    throw new Error("עברו יותר מ-24 שעות מההודעה האחרונה של הלקוח, ו-WhatsApp לא מאפשר לשלוח לו עכשיו.");
  const { data: last } = await admin.from("wa_messages").select("meta").eq("phone", phone).not("meta->wa_cart", "is", null)
    .gte("created_at", new Date(Date.now() - 7 * 86400_000).toISOString()).order("id", { ascending: false }).limit(1).maybeSingle();
  const hasCart = Array.isArray(last?.meta?.wa_cart) && last.meta.wa_cart.length > 0;

  const out: { interactive: any; cart?: CartItem[] }[] = [];
  const kind = String(b.kind ?? "");
  if (kind === "products") {
    const ids: string[] = (Array.isArray(b.productIds) ? b.productIds : []).map(String).filter((id: string) => byId.has(id));
    if (!ids.length) throw new Error("לא נבחרו מוצרים");
    if (ids.length <= 3) for (const id of ids) out.push({ interactive: productCard(byId.get(id)!, site, productUrl, hasCart) });
    else out.push({ interactive: productList(ids.slice(0, 10).map((id) => byId.get(id)!), String(b.text ?? "")) });
  } else if (kind === "cart") {
    const items: CartItem[] = (Array.isArray(b.items) ? b.items : [])
      .map((x: any) => ({ variant_id: String(x.variant_id), qty: Math.max(1, Math.min(MAX_QTY, Math.round(Number(x.qty) || 1))) }))
      .filter((x: CartItem) => known.has(x.variant_id)).slice(0, MAX_LINES);
    if (!items.length) throw new Error("הסל ריק");
    const cart = addToCart([], items, known);
    out.push({ interactive: checkoutMessage(cart, known, site, shipFrom(settings), "הכנתי לך סל 🙂\n"), cart });
  } else if (kind === "menu") {
    const { data: orders } = /^\d+$/.test(phone) ? await admin.rpc("_wa_customer_orders", { p_wa_id: phone }) : { data: [] };
    out.push({ interactive: menuMessage(site, ((orders as any[]) ?? []).length > 0, false) });
  } else if (kind === "site") {
    out.push({ interactive: siteMessage(site) });
  } else throw new Error("סוג הודעה לא מוכר");

  let sent = 0, err = "";
  for (const o of out) {
    const res = await fetch(`${GRAPH}/${env("WA_PHONE_NUMBER_ID")}/messages`, {
      method: "POST", signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${env("WA_ACCESS_TOKEN")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...(/^\d+$/.test(phone) ? { to: phone } : { recipient: phone }), type: "interactive", interactive: o.interactive }),
    });
    const j = await res.json().catch(() => ({}));
    const wamid = j?.messages?.[0]?.id ?? null;
    const meta: Record<string, unknown> = { via: "dashboard", wa: o.interactive, ...(wamid ? {} : { send_error: j?.error ?? true }) };
    if (o.cart) meta.wa_cart = o.cart;
    await admin.from("wa_messages").insert({ phone, direction: "out_owner", body: logLine(o.interactive), wa_message_id: wamid, meta });
    if (wamid) sent++; else err = j?.error?.message ?? "השליחה נכשלה";
  }
  await admin.from("wa_conversations").update({ updated_at: new Date().toISOString() }).eq("phone", phone);
  if (!sent) throw new Error(err);
  return { ok: true, sent };
}

// A list of chosen products; a tap on a row makes the bot send that product's card.
function productList(list: Product[], text: string) {
  const cut = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1) + "…");
  return {
    type: "list",
    body: { text: cut(text.trim() || "בחרתי בשבילך כמה מוצרים. על איזה לספר לך?", 1024) },
    action: {
      button: "המוצרים",
      sections: [{
        title: "Elyashop",
        rows: list.map((p) => {
          const vs = activeVariants(p), min = Math.min(...vs.map((v) => Number(v.price)));
          return { id: `prod:${p.id}`, title: cut(p.name, 24), description: cut(`${vs.length > 1 ? "החל מ-" : ""}${money(min)}`, 72) };
        }),
      }],
    },
  };
}

// ---------- what customers asked in a date range (nothing is sent) ----------
async function insights(b: any) {
  const from = new Date(String(b.from ?? "")), to = new Date(String(b.to ?? ""));
  if (isNaN(+from) || isNaN(+to)) throw new Error("טווח תאריכים לא תקין");
  const [{ cfg, m, products }, { data: msgs }, { data: handoffs }] = await Promise.all([
    storeData(),
    admin.from("wa_messages").select("phone,direction,body").gte("created_at", from.toISOString()).lt("created_at", to.toISOString())
      .in("direction", ["in", "out_bot"]).order("id", { ascending: true }).limit(1500),
    admin.from("wa_conversations").select("handoff_reason").not("handoff_reason", "is", null).gte("updated_at", from.toISOString()).lt("updated_at", to.toISOString()).limit(100),
  ]);
  const rows = (msgs ?? []) as any[];
  const asked = rows.filter((r) => r.direction === "in" && r.body && !String(r.body).startsWith("[")).length;
  if (!asked) return { asked: 0, questions: [], products: [], blockers: [], unknown: [] };
  // One block per chat, so the AI sees questions in context; phone numbers are replaced by a running number.
  const byChat = new Map<string, string[]>();
  for (const r of rows) {
    const k = String(r.phone);
    if (!byChat.has(k)) byChat.set(k, []);
    byChat.get(k)!.push(`${r.direction === "in" ? "לקוח" : "בוט"}: ${String(r.body).slice(0, 300)}`);
  }
  const text = [...byChat.values()].map((lines, i) => `שיחה ${i + 1}:\n${lines.slice(-24).join("\n")}`).join("\n\n").slice(0, 60_000);
  const system = `אתה מנתח שיחות ווטסאפ של חנות בית חכם בשם Elyashop עבור בעל החנות. כתוב בעברית פשוטה וקצרה.
מה שהבוט יודע (מוצרים, שאלות נפוצות, ידע נוסף):
${products.map((p) => `- ${p.name}`).join("\n")}
${(m.faq ?? []).map((f: any) => `- ${f.q}`).join("\n")}
${cfg.extraKnowledge ? `ידע נוסף: ${String(cfg.extraKnowledge).slice(0, 3000)}` : ""}
סיבות שבהן הבוט העביר שיחה לבעל החנות:
${((handoffs ?? []) as any[]).map((h) => `- ${h.handoff_reason}`).join("\n") || "(אין)"}

החזר JSON:
- questions: עד 6 השאלות שהלקוחות שאלו הכי הרבה, כל אחת עם count (בכמה שיחות).
- products: עד 5 מוצרים שהתעניינו בהם הכי הרבה, עם count.
- blockers: עד 4 דברים שעיכבו לקוחות מלקנות (מחיר, משלוח, התאמה, אמון וכו'), משפט קצר כל אחד.
- unknown: עד 6 שאלות שהבוט לא ידע לענות עליהן או ענה בחוסר ודאות. לכל אחת q (השאלה) ו-draft: הצעה קצרה לתשובה שבעל החנות יוכל לבדוק ולתקן. אם התשובה תלויה בעובדה שאינך יודע, כתוב בטיוטה [להשלים] במקום להמציא.`;
  const r = await callGemini(env("GEMINI_API_KEY"), [cfg.model, cfg.fallbackModel], {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text }] }],
    generationConfig: {
      temperature: 0.2, maxOutputTokens: 2048, responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          questions: { type: "ARRAY", items: { type: "OBJECT", properties: { q: { type: "STRING" }, count: { type: "NUMBER" } }, required: ["q"] } },
          products: { type: "ARRAY", items: { type: "OBJECT", properties: { name: { type: "STRING" }, count: { type: "NUMBER" } }, required: ["name"] } },
          blockers: { type: "ARRAY", items: { type: "STRING" } },
          unknown: { type: "ARRAY", items: { type: "OBJECT", properties: { q: { type: "STRING" }, draft: { type: "STRING" } }, required: ["q"] } },
        },
      },
    },
  }, { deadlineMs: 90_000 });
  if (!r.ok) throw new Error(/quota|RESOURCE_EXHAUSTED|429/i.test(r.error) ? "נגמרה המכסה החינמית של ה-AI להיום" : "ה-AI עמוס כרגע, נסה שוב עוד רגע");
  try {
    const out = JSON.parse((r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""));
    return { asked, chats: byChat.size, questions: out.questions ?? [], products: out.products ?? [], blockers: out.blockers ?? [], unknown: out.unknown ?? [] };
  } catch { throw new Error("תשובה לא תקינה מה-AI, נסה שוב"); }
}

// Which ads brought customers to WhatsApp in a date range: chats per ad, and the orders those customers placed.
async function ads(b: any) {
  const from = new Date(String(b.from ?? "")), to = new Date(String(b.to ?? ""));
  if (isNaN(+from) || isNaN(+to)) throw new Error("טווח תאריכים לא תקין");
  const [{ data: refRows }, { data: tplRows }, { data: orders }, { data: tplCfg }] = await Promise.all([
    admin.from("wa_messages").select("id,phone,meta,created_at").eq("direction", "in").not("meta->referral", "is", null)
      .gte("created_at", from.toISOString()).lt("created_at", to.toISOString()).order("id", { ascending: true }).limit(2000),
    admin.from("wa_messages").select("id,phone,meta,created_at").eq("direction", "in").not("meta->ad_template", "is", null)
      .gte("created_at", from.toISOString()).lt("created_at", to.toISOString()).order("id", { ascending: true }).limit(2000),
    admin.from("orders").select("phone,total,created_at").gte("created_at", from.toISOString()).limit(2000),
    admin.from("site_config").select("value").eq("key", "wa_ad_templates").maybeSingle(),
  ]);
  const tpls = new Map<string, any>(((tplCfg?.value?.list ?? []) as any[]).map((t) => [String(t.id), t]));
  const seen = new Set<number>();
  const rows = [...(tplRows ?? []), ...(refRows ?? [])].filter((r: any) => !seen.has(r.id) && seen.add(r.id))
    .sort((a: any, b: any) => a.id - b.id);
  const norm = (p: string) => String(p ?? "").replace(/[^0-9]/g, "").replace(/^0/, "972");
  const byAd = new Map<string, { id: string; headline: string; url: string; phones: Map<string, string> }>();
  for (const r of rows as any[]) {
    const ref = r.meta?.referral ?? {};
    const tpl = r.meta?.ad_template ? tpls.get(String(r.meta.ad_template)) : null;
    const id = tpl ? `tpl:${tpl.id}` : String(ref.source_id || ref.source_url || ref.headline || "?");
    if (!byAd.has(id)) byAd.set(id, { id, headline: String(tpl ? (tpl.name || tpl.headline) : (ref.headline || ref.body || "מודעה בלי כותרת")), url: String(ref.source_url || ""), phones: new Map() });
    const ad = byAd.get(id)!;
    if (!ad.phones.has(r.phone)) ad.phones.set(r.phone, r.created_at);
  }
  const list = [...byAd.values()].map((ad) => {
    let n = 0, sum = 0;
    for (const o of (orders ?? []) as any[]) {
      const at = ad.phones.get(norm(o.phone));
      if (at && o.created_at >= at) { n++; sum += Number(o.total) || 0; }
    }
    return { id: ad.id, headline: ad.headline.slice(0, 120), url: ad.url, chats: ad.phones.size, orders: n, revenue: Math.round(sum) };
  }).sort((a, b) => b.chats - a.chats);
  return { ads: list };
}
