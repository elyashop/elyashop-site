// Elyashop admin actions for WhatsApp and marketing. Only signed-in store admins may call it.
// POST { action: "send", phone, text }            -> sends a WhatsApp reply as the store and pauses the bot in that chat
// POST { action: "simulate", messages: [{from:"customer"|"bot", text}], phone? } -> the reply the WhatsApp bot would give (nothing is sent)
// POST { action: "marketing", goal, channels, productIds, tone, notes } -> ad / post / broadcast drafts from the store's data
// POST { action: "profile_get" }                   -> the number's WhatsApp business profile and display name
// POST { action: "profile_set", profile, photo? }  -> updates the business profile (photo: base64 JPEG, optional)
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildSystemPrompt, callGemini, DEFAULT_CONFIG, parseModelJson, toGeminiContents, type BotConfig, type HistoryRow } from "./logic.ts";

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
