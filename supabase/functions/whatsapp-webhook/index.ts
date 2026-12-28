// Elyashop WhatsApp AI bot — Meta Cloud API webhook.
// Secrets (Supabase → Edge Functions → Secrets): WA_ACCESS_TOKEN, WA_PHONE_NUMBER_ID, WA_APP_SECRET, GEMINI_API_KEY
// Optional: WA_GRAPH_VERSION (default v23.0). The webhook verify token lives in vault as "wa_verify_token".
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  buildSystemPrompt, callGemini, DEFAULT_CONFIG, digits, hmacHex, isPhoneId, isShabbat, lastShabbat, matchAdTemplate, parseModelJson, parseWebhook, safeEqual,
  shabbatNow, type ShabbatWindow,
  toGeminiContents, verifySignatureInput, type AdTemplate, type BotConfig, type Echo, type Event, type HistoryRow, type Incoming,
} from "./logic.ts";
import {
  addToCart, activeVariants, cartMessage, categoryList, checkoutMessage, indexVariants, logLine, menuMessage, optionList, parseTap,
  pickOption, productCard, quizStep, reminderDue, reminderMessage, shipFrom, siteMessage, trackText, withHumanButton,
  type CartItem, type Found, type Product, type Ship, type Tap,
} from "./cart.ts";
import {
  adsText, insideWindow, MENU_TEXT, orderDetailText, orderNoticeInteractive, ordersListText, ordersSummaryText, OWNER_SCHEMA,
  ownerSystemPrompt, parseOwnerAsk, questionsText, rangeOf, STATUS, waitingText, type OwnerAsk,
} from "./owner.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const GRAPH = `https://graph.facebook.com/${env("WA_GRAPH_VERSION") || "v23.0"}`;
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const log = (...a: unknown[]) => console.log("[wa]", ...a);

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // Meta webhook verification handshake
  if (req.method === "GET") {
    if (url.searchParams.get("hub.mode") === "subscribe") {
      const { data: token } = await db.rpc("_wa_secret", { p_name: "wa_verify_token" });
      if (token && url.searchParams.get("hub.verify_token") === token) {
        return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
      }
      return new Response("forbidden", { status: 403 });
    }
    return new Response("ok", { status: 200 });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  // The morning cart reminder: called by the database's scheduler with the shared push key, not by Meta.
  const pushKey = req.headers.get("x-push-key");
  if (pushKey) {
    const { data: key } = await db.rpc("_push_secret", { p_name: "push_key" });
    if (!key || !safeEqual(String(key), pushKey)) return new Response("forbidden", { status: 403 });
    let job = "", jobBody: any = {};
    try { jobBody = (await req.json()) ?? {}; job = String(jobBody.job ?? ""); } catch { /* empty body = the cart reminder */ }
    const run = job === "after_shabbat" ? afterShabbat
      : job === "order_notice" ? () => orderNotice(Number(jobBody.order_id))
      : job === "owner_alert" ? () => ownerAlert(String(jobBody.text ?? ""), String(jobBody.key ?? ""))
      : job === "owner_keepalive" ? ownerKeepAlive
      : sendCartReminders;
    const sent = await run().catch((err) => { log(job || "reminders", "failed", String(err?.stack ?? err)); return -1; });
    return new Response(JSON.stringify({ job: job || "cart_reminders", sent }), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  const raw = await req.text();
  const secret = env("WA_APP_SECRET");
  const sig = verifySignatureInput(req.headers.get("x-hub-signature-256"));
  if (!secret || !sig || !safeEqual(await hmacHex(secret, raw), sig)) {
    log("bad or missing signature");
    return new Response("unauthorized", { status: 401 });
  }

  let events: Event[] = [];
  try { events = parseWebhook(JSON.parse(raw)); } catch { return new Response("bad json", { status: 400 }); }
  log("events", events.length, events.map((e) => e.kind + (e.kind === "message" ? ":" + e.type : "")).join(","));
  await recordStatuses(raw);

  // Finish the work before answering: background tasks get dropped early on this runtime.
  // Meta may retry a slow delivery; duplicates are ignored by the unique message id.
  await Promise.all(events.map((e) => handle(e).catch((err) => log("handle error", String(err?.stack ?? err)))));
  return new Response("ok", { status: 200 });
});

// Delivery receipts from Meta: keep failures (with Meta's reason) on the message so they show in the admin page.
async function recordStatuses(raw: string) {
  try {
    const b = JSON.parse(raw);
    const changes: any[] = b?.entry ? b.entry.flatMap((e: any) => e?.changes ?? []) : b?.field ? [b] : [];
    for (const c of changes) {
      for (const s of c?.value?.statuses ?? []) {
        log("status", s.status, s.id, s.errors ? JSON.stringify(s.errors).slice(0, 500) : "");
        if (s.status === "failed") {
          // Keep what the message already carries (its cart, buttons) and add the failure to it.
          const { data: row } = await db.from("wa_messages").select("meta").eq("wa_message_id", s.id).maybeSingle();
          await db.from("wa_messages").update({ meta: { ...(row?.meta ?? {}), status: "failed", send_error: s.errors?.[0] ?? true } }).eq("wa_message_id", s.id);
        }
      }
    }
  } catch (err) { log("status parse failed", String(err)); }
}

async function handle(e: Event) {
  if (e.kind === "echo") return handleEcho(e);
  return handleMessage(e);
}

async function loadConfig(): Promise<BotConfig> {
  const { data } = await db.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle();
  return { ...DEFAULT_CONFIG, ...(data?.value ?? {}) };
}

// The owner answered from the WhatsApp Business app: log it and keep the bot quiet in this chat for a while.
async function handleEcho(e: Echo) {
  if (!e.waId) return;
  const cfg = await loadConfig();
  await db.from("wa_conversations").upsert({ phone: e.waId, updated_at: new Date().toISOString() }, { onConflict: "phone", ignoreDuplicates: true });
  const { error } = await db.from("wa_messages").insert({ phone: e.waId, direction: "out_owner", body: e.text, wa_message_id: e.messageId });
  if (error) return; // duplicate, or the bot's own message echoed back
  await db.from("wa_conversations").update({ mode: "human", human_until: hoursFromNow(cfg.humanPauseHours), updated_at: new Date().toISOString() }).eq("phone", e.waId);
}

async function handleMessage(m: Incoming) {
  if (!m.waId || !m.messageId) return;
  const t0 = Date.now();
  const now = new Date().toISOString();

  const [{ data: conv }, cfg, { data: adRow }] = await Promise.all([
    db.from("wa_conversations").select("*").eq("phone", m.waId).maybeSingle(),
    loadConfig(),
    db.from("site_config").select("value").eq("key", "wa_ad_templates").maybeSingle(),
  ]);
  // Did an ad the owner made in the chats app bring this customer? (by the ad itself, or its ready message)
  const adTpl = m.type === "text" || m.referral ? matchAdTemplate(adRow?.value?.list ?? [], m.text, m.referral) : null;
  await db.from("wa_conversations").upsert({ phone: m.waId, name: m.name || conv?.name || null, last_customer_at: now, updated_at: now }, { onConflict: "phone" });

  if (m.type === "reaction") return; // a 👍 on a message needs no answer

  const bodyForLog = m.text || (m.type === "audio" ? "[הודעה קולית]" : m.type === "image" ? "[תמונה]" : `[${m.type}]`);
  const { data: inserted, error } = await db.from("wa_messages")
    .insert({ phone: m.waId, direction: "in", body: bodyForLog, wa_message_id: m.messageId, meta: { type: m.type, ...(m.referral ? { referral: m.referral } : {}), ...(adTpl ? { ad_template: adTpl.id } : {}) } })
    .select("id").single();
  if (error || !inserted) { if (error?.code !== "23505") log("insert failed", JSON.stringify(error)); return; } // 23505 = Meta retried a message we already have

  if (!cfg.enabled) return;
  // The store owner writing from his own number gets owner mode, not the customer bot.
  if (ownerPhonesOf(cfg).includes(m.waId)) {
    if (cfg.pauseOnShabbat && shabbatNow(new Date())) return; // no answers on Shabbat, to him either
    await handleOwner(m, cfg).catch(async (err) => { log("owner failed", String(err?.stack ?? err)); await reply(m.waId, "משהו השתבש אצלי, נסה שוב עוד רגע 🙏", { owner: true }); });
    return;
  }
  // מצב בדיקה: כשיש רשימת מספרי בדיקה, הבוט עונה רק להם. כל השאר נשמרים במערכת ובעל החנות עונה בעצמו.
  const testPhones = (cfg.testPhones ?? []).map((x) => digits(String(x)));
  if (testPhones.length && !testPhones.includes(m.waId)) { log("test mode: not answering", m.waId); return; }

  if (conv?.mode === "human") {
    if (conv.human_until && new Date(conv.human_until) > new Date()) return; // owner is handling this chat
    await db.from("wa_conversations").update({ mode: "bot", human_until: null, handoff_reason: null }).eq("phone", m.waId);
  }
  // Shabbat: the bot rests. The customer gets one short notice, and the bot answers after Shabbat.
  if (cfg.pauseOnShabbat) {
    const w = shabbatNow(new Date());
    if (w) { await shabbatNotice(m.waId, cfg, w); return; }
  }
  await answer(m, conv, cfg, bodyForLog, inserted.id, t0, { adTpl });
}

// Answer the customer's latest message: a button tap right away, anything else through the AI.
async function answer(m: Incoming, conv: any, cfg: BotConfig, bodyForLog: string, insertedId: number, t0: number, opts: { afterShabbat?: boolean; adTpl?: AdTemplate | null }) {
  // A tap on one of the bot's buttons is answered right away, without the AI.
  const tap = parseTap(m.replyId);
  // Show "read" + "typing…" right away (not awaited here, so it doesn't delay the answer).
  const typing = markReadAndType(m.messageId).catch(() => {});

  // People often send several short messages in a row: wait a moment, and answer only the last one.
  if (!tap && !opts.afterShabbat) {
    await sleep(1500);
    const { data: latest } = await db.from("wa_messages").select("id").eq("phone", m.waId).eq("direction", "in")
      .order("id", { ascending: false }).limit(1).single();
    if (latest && latest.id !== insertedId) { await typing; return; }
  }

  // Load everything the answer needs in one go (this used to run one after the other).
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const capQuery = () => db.from("wa_messages").select("id", { count: "exact", head: true }).eq("direction", "out_bot").gte("created_at", monthStart.toISOString());
  if (tap) {
    const { count } = await capQuery();
    if ((count ?? 0) >= cfg.monthlyReplyCap) {
      log("monthly cap reached", count);
      await reply(m.waId, cfg.capReachedMessage);
      await handoff(m, cfg, "הבוט הגיע למכסת ההודעות החודשית שהוגדרה, צריך לענות ידנית", bodyForLog);
    } else {
      await handleTap(m, tap, cfg);
    }
    await typing;
    return;
  }

  const [capRes, settingsRes, productsRes, ordersRes, historyRes] = await Promise.all([
    capQuery(),
    db.from("site_config").select("key,value").in("key", ["settings", "faq", "policies"]),
    db.from("products").select(PRODUCT_COLS).eq("active", true).order("sort_order"),
    isPhoneId(m.waId) ? db.rpc("_wa_customer_orders", { p_wa_id: m.waId }) : Promise.resolve({ data: [] }),
    db.from("wa_messages").select("direction,body,created_at").eq("phone", m.waId)
      .gte("created_at", new Date(Date.now() - 7 * 86400_000).toISOString()).order("id", { ascending: false }).limit(20),
  ]);
  // Stay inside Meta's free monthly allowance.
  if ((capRes.count ?? 0) >= cfg.monthlyReplyCap) {
    log("monthly cap reached", capRes.count);
    await reply(m.waId, cfg.capReachedMessage);
    await handoff(m, cfg, "הבוט הגיע למכסת ההודעות החודשית שהוגדרה, צריך לענות ידנית", bodyForLog);
    await typing;
    return;
  }
  const cfgMap = Object.fromEntries((settingsRes.data ?? []).map((r: any) => [r.key, r.value]));
  const nowText = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "long", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date());

  const system = buildSystemPrompt({
    cfg,
    settings: cfgMap.settings ?? {},
    products: productsRes.data ?? [],
    faq: cfgMap.faq ?? [],
    policies: cfgMap.policies ?? [],
    orders: ordersRes.data ?? [],
    customerName: m.name || conv?.name || "",
    nowText,
  });
  const products = (productsRes.data ?? []) as Product[];
  const site = siteOf(cfgMap.settings);
  const ship = shipFrom(cfgMap.settings);
  const history = ((historyRes.data ?? []) as HistoryRow[]).reverse();
  const firstContact = history.filter((h) => h.direction === "in").length <= 1;
  const shopping = `

כפתורים, כרטיסי מוצר וסל קניות בוואטסאפ:
- כרטיסי מוצר: כשאתה ממליץ על מוצר אחד או כמה (או כשהלקוח מבקש לראות מוצרים), החזר בשדה show את מזהי המוצרים (product_id) מהרשימה למטה, עד 3, לפי סדר ההתאמה. הלקוח יקבל אחרי התשובה שלך כרטיס לכל מוצר, עם תמונה, מחיר, קישור וכפתור "הוספה לסל" — לכן כשיש show אל תכתוב בטקסט את קישורי המוצרים.
- סל קניות: אתה יכול להוסיף מוצרים לסל של הלקוח. עשה זאת רק כשהלקוח ביקש או אישר מפורשות ("תוסיף לי", "אני רוצה לקנות", "כן"), וכשברור איזו אפשרות וכמה. אם חסר משהו (למשל צבע או מספר מתגים) — שאל קודם. החזר בשדה cart את המזהים מהרשימה למטה בלבד. אחרי התשובה שלך הלקוח יקבל את סיכום הסל עם כפתור לסיום ההזמנה, לכן אל תכתוב קישור לעמוד התשלום ואל תחשב סכומים בעצמך.
- הלקוח משלים את ההזמנה ואת הפרטים בעצמו באתר. אל תבקש כתובת או פרטי תשלום.
- menu: החזר true כשהלקוח מבקש תפריט, אפשרויות, או לא יודע ממה להתחיל. הוא יקבל אחרי התשובה שלך תפריט עם כפתורים.
- quiz: החזר true כשהלקוח רוצה עזרה לבחור מתג או מוצר ולא ברור מה מתאים לו. הוא יקבל שאלון קצר עם כפתורים (מה רוצים לשלוט, כמה לחצנים, צבע).
- offer_human: החזר true רק כשאתה לא בטוח שעזרת: שאלה שאין לך עליה מידע, תלונה, בעיה בהתקנה או במוצר שכבר נקנה, או כשהלקוח נשמע מתוסכל. אז תופיע מתחת לתשובה שלך כפתור "לדבר עם נציג". בכל מקרה אחר החזר false. אם ברור שצריך נציג עכשיו, השתמש ב-handoff כרגיל.
- השדות show, cart, menu, quiz ו-offer_human הם נוספים ל-JSON; אם אין צורך, החזר אותם ריקים או false.

מזהי מוצרים לכרטיסים (product_id = שם):
${products.map((p) => `${p.id} = ${p.name}`).join("\n")}

מזהים לסל (variant_id = מוצר · אפשרות · מחיר):
${products.flatMap((p) => activeVariants(p).map((v) => `${v.id} = ${p.name} · ${v.option} · ₪${v.price}`)).join("\n")}`;

  const ad = m.referral?.headline || m.referral?.body;
  const tpl = opts.adTpl;
  const tplProducts = tpl ? products.filter((p: any) => (tpl.productIds ?? []).includes(String(p.id))) : [];
  const extra = (tpl
      ? `\n\nהלקוח הגיע עכשיו ממודעה של החנות. כותרת המודעה: "${String(tpl.headline ?? "").slice(0, 80)}". טקסט המודעה: "${String(tpl.text ?? "").slice(0, 400)}".${tplProducts.length ? ` המודעה הייתה על: ${tplProducts.map((p: any) => p.name).join(", ")}. אם מתאים, הצג לו את כרטיסי המוצרים האלה (show: ${tplProducts.map((p: any) => p.id).join(", ")}).` : ""}${tpl.hint ? ` מה לומר ללקוח קודם: ${String(tpl.hint).slice(0, 300)}` : ""} ענה בהתאם למה שהמודעה הציעה, ואל תבטיח דבר שלא מופיע בה או במידע שלמעלה.`
      : ad ? `\n\nהלקוח הגיע עכשיו ממודעה בפייסבוק/אינסטגרם: "${ad}". ענה בהתאם למה שהמודעה הציעה.` : "")
    + (opts.afterShabbat ? `\n\nחשוב: הלקוח כתב בשבת, כשהחנות הייתה סגורה, וקיבל הודעה שנחזור אליו במוצאי שבת. עכשיו מוצאי שבת. פתח את התשובה ב"שבוע טוב" ותודה קצרה על הסבלנות, ואז ענה על מה שביקש.` : "");
  const contents: any[] = toGeminiContents(history);

  // Voice notes and photos: hand the media itself to the model.
  if (m.mediaId && (m.type === "audio" || m.type === "image") && contents.length) {
    const media = await downloadMedia(m.mediaId);
    if (media) contents[contents.length - 1].parts.push({ inlineData: { mimeType: (m.mimeType || media.mime).split(";")[0], data: media.b64 } });
  }

  log("asking AI", m.messageId, "history", contents.length, "after", Date.now() - t0, "ms");
  const ai = await askGemini(cfg, system + shopping + extra, contents);
  if (ai?.reply && opts.afterShabbat && !ai.reply.includes("שבוע טוב")) ai.reply = `שבוע טוב! ${ai.reply}`;
  log("AI answered", !!ai, ai?.handoff ?? "");
  if (!ai || !ai.reply) {
    await reply(m.waId, cfg.handoffMessage);
    await handoff(m, cfg, "הבוט לא הצליח לענות (תקלה בחיבור ל-AI)", bodyForLog);
    await typing;
    return;
  }
  if (ai.transcript && !m.text) {
    await db.from("wa_messages").update({ body: `${bodyForLog} ${ai.transcript}` }).eq("id", insertedId);
  }
  // The customer wrote again while the AI was thinking: that newer message gets one answer to both, so this one stays quiet.
  if (!opts.afterShabbat) {
    const { data: newer } = await db.from("wa_messages").select("id").eq("phone", m.waId).eq("direction", "in").gt("id", insertedId).limit(1);
    if (newer?.length) { log("newer message arrived, skipping this answer", m.waId); await typing; return; }
  }
  if (ai.handoff) {
    await reply(m.waId, ai.reply);
    await handoff(m, cfg, ai.reason || "הבוט ביקש עזרה", ai.transcript || bodyForLog);
    await typing;
    return;
  }
  // "Talk to a person" only when the bot isn't sure it helped, never on every message.
  if (ai.offer_human) await sendInteractive(m.waId, withHumanButton(ai.reply));
  else await reply(m.waId, ai.reply);
  log("answered in", Date.now() - t0, "ms");

  // The AI may add to the cart (when the customer asked) or show product cards.
  const known = indexVariants(products);
  const adds: CartItem[] = (ai.cart ?? []).filter((c) => known.has(String(c.variant_id)));
  if (adds.length) {
    const before = await loadCart(m.waId);
    const cart = addToCart(before, adds, known);
    await sendInteractive(m.waId, cartMessage(cart, known, ship, adds.length === 1 ? known.get(String(adds[0].variant_id)) : undefined), cart);
    await typing;
    return;
  }
  if (ai.quiz) { await sendInteractive(m.waId, (quizStep("") as any).interactive); await typing; return; }
  const ids = new Set(products.map((p) => String(p.id)));
  const show = [...new Set((ai.show ?? []).map(String))].filter((id) => ids.has(id)).slice(0, 3);
  if (show.length) {
    const hasCart = (await loadCart(m.waId)).length > 0;
    for (const id of show) await sendInteractive(m.waId, productCard(products.find((p) => String(p.id) === id)!, site, productUrlOf(cfg, site), hasCart));
    await typing;
    return;
  }
  // First message in a week, or the customer asked for options: the menu (tracking only for existing customers).
  if (firstContact || ai.menu) {
    const hasOrders = Array.isArray(ordersRes.data) && ordersRes.data.length > 0;
    await sendInteractive(m.waId, menuMessage(site, hasOrders, firstContact));
  }
  await typing; // let the "typing…" call finish before the function ends (it is never waited on before answering)
}

// ---------- shopping by buttons ----------

const PRODUCT_COLS = "id,name,description,category,features,specs,sort_order,image_url,images,product_variants(id,option,price,compare_at_price,active,sort_order,image_url)";
const siteOf = (settings: any) => String(settings?.siteUrl || "https://www.elyashop.net").replace(/\/$/, "");
const productUrlOf = (cfg: BotConfig, site: string) => cfg.productUrl || `${site}/products/{id}/`;

// The cart lives on the bot's messages: the newest one that carries wa_cart is the current cart (last 7 days).
async function loadCart(waId: string): Promise<CartItem[]> {
  const { data } = await db.from("wa_messages").select("meta").eq("phone", waId).eq("direction", "out_bot")
    .not("meta->wa_cart", "is", null).gte("created_at", new Date(Date.now() - 7 * 86400_000).toISOString())
    .order("id", { ascending: false }).limit(1).maybeSingle();
  return Array.isArray(data?.meta?.wa_cart) ? data.meta.wa_cart : [];
}

async function handleTap(m: Incoming, tap: Tap, cfg: BotConfig) {
  const waId = m.waId;
  const [{ data: s }, { data: rows }] = await Promise.all([
    db.from("site_config").select("value").eq("key", "settings").maybeSingle(),
    db.from("products").select(PRODUCT_COLS).eq("active", true).order("sort_order"),
  ]);
  const site = siteOf(s?.value);
  const ship = shipFrom(s?.value);
  const products = (rows ?? []) as Product[];
  const known = indexVariants(products);
  const cart = await loadCart(waId);
  const hasCart = cart.some((c) => known.has(c.variant_id));
  const card = (p: Product, v?: Found["v"]) => sendInteractive(waId, productCard(p, site, productUrlOf(cfg, site), hasCart, v));
  const add = async (f: Found) => {
    const next = addToCart(cart, [{ variant_id: String(f.v.id), qty: 1 }], known);
    await sendInteractive(waId, cartMessage(next, known, ship, f), next);
  };
  const gone = () => reply(waId, "המוצר הזה כבר לא זמין באתר. אפשר לשאול אותי על מוצר אחר 🙂");
  const empty = () => reply(waId, "הסל שלך ריק כרגע. אפשר לשאול אותי על כל מוצר, ואשלח לך כרטיס עם כפתור הוספה לסל 🙂");
  const orders = async () => isPhoneId(waId) ? ((await db.rpc("_wa_customer_orders", { p_wa_id: waId })).data ?? []) as any[] : [];

  switch (tap.action) {
    case "add": {
      const p = products.find((x) => String(x.id) === tap.arg);
      const vars = p ? activeVariants(p) : [];
      if (!p || !vars.length) return gone();
      if (vars.length === 1) return add(known.get(String(vars[0].id))!);
      return sendInteractive(waId, optionList(p));
    }
    case "var": {
      const f = known.get(tap.arg);
      return f ? add(f) : gone();
    }
    case "prod": {
      const p = products.find((x) => String(x.id) === tap.arg);
      return p && activeVariants(p).length ? card(p) : gone();
    }
    case "cat": {
      const list = categoryList(products, tap.arg);
      return list ? sendInteractive(waId, list) : gone();
    }
    case "q": {
      const step = quizStep(tap.arg);
      if (step.kind === "ask") return sendInteractive(waId, step.interactive);
      const found = step.items
        .map((it) => ({ p: products.find((x) => String(x.id) === it.productId), option: it.option }))
        .filter((x) => x.p && activeVariants(x.p).length) as { p: Product; option?: string }[];
      if (!found.length) {
        const list = categoryList(products, step.fallbackCategory);
        return list ? sendInteractive(waId, list) : gone();
      }
      if (step.note) await reply(waId, step.note);
      for (const f of found) await card(f.p, pickOption(f.p, f.option));
      return;
    }
    case "menu": {
      return sendInteractive(waId, menuMessage(site, (await orders()).length > 0, false));
    }
    case "site": {
      return sendInteractive(waId, siteMessage(site));
    }
    case "track": {
      return reply(waId, trackText(await orders(), site));
    }
    case "human": {
      await reply(waId, cfg.handoffMessage);
      return handoff(m, cfg, "הלקוח לחץ על הכפתור לדבר עם נציג", "[לחץ: לדבר עם נציג]");
    }
    case "cart": {
      const c = cart.filter((x) => known.has(x.variant_id));
      return c.length ? sendInteractive(waId, cartMessage(c, known, ship), c) : empty();
    }
    case "checkout": {
      const c = cart.filter((x) => known.has(x.variant_id));
      return c.length ? sendInteractive(waId, checkoutMessage(c, known, site, ship)) : empty();
    }
    case "clear":
      await db.from("wa_messages").insert({ phone: waId, direction: "out_bot", body: "[הסל רוקן]", meta: { wa_cart: [] } });
      return reply(waId, "רוקנתי את הסל 👍");
  }
}

// ---------- the next-morning cart reminder ----------
// Called once or twice each morning by the database scheduler. It sends only at 10:00 Israel time, never on Shabbat,
// only inside WhatsApp's free 24-hour window, once per cart, and only if no order came in since the cart was made.
function israelClock(now: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  const offset = asUtc - Math.floor(now.getTime() / 60_000) * 60_000;
  return { hour: +parts.hour, dayStart: new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset) };
}

const normPhone = (p: string) => digits(String(p ?? "")).replace(/^0/, "972");

// One short notice per customer per Shabbat; every other message waits for after Shabbat.
async function shabbatNotice(waId: string, cfg: BotConfig, w: ShabbatWindow) {
  const { count } = await db.from("wa_messages").select("id", { count: "exact", head: true })
    .eq("phone", waId).eq("direction", "out_bot").eq("meta->>shabbat", w.key);
  if ((count ?? 0) > 0) return;
  const text = (cfg.shabbatMessage || DEFAULT_CONFIG.shabbatMessage).trim();
  if (!text) return;
  await reply(waId, text, { shabbat: w.key });
}

// After Shabbat (the scheduler calls this every few minutes on Saturday evening): answer everyone who wrote
// during Shabbat and is still inside WhatsApp's 24-hour window. The others show in the app as "wrote on Shabbat".
async function afterShabbat(): Promise<number> {
  const now = new Date();
  const cfg = await loadConfig();
  if (!cfg.enabled || !cfg.pauseOnShabbat) return 0;
  const w = lastShabbat(now);
  if (now < w.end || now.getTime() - w.end.getTime() > 6 * 3600_000) return 0; // only in the hours right after Shabbat

  const { data: rows } = await db.from("wa_messages").select("id,phone,body,wa_message_id,meta,created_at")
    .eq("direction", "in").gte("created_at", w.start.toISOString()).lt("created_at", w.end.toISOString())
    .order("id", { ascending: false }).limit(500);
  const lastIn = new Map<string, any>();
  for (const r of rows ?? []) if (!lastIn.has(r.phone)) lastIn.set(r.phone, r);
  if (!lastIn.size) return 0;

  const testPhones = (cfg.testPhones ?? []).map((x) => digits(String(x)));
  const windowStart = new Date(now.getTime() - 23.5 * 3600_000); // a little margin inside the 24 hours
  let sent = 0;
  for (const [phone, msg] of lastIn) {
    if (testPhones.length && !testPhones.includes(phone)) continue;
    const { data: conv } = await db.from("wa_conversations").select("*").eq("phone", phone).maybeSingle();
    if (!conv) continue;
    if (conv.mode === "human" && conv.human_until && new Date(conv.human_until) > now) continue; // the owner is on it
    if (!conv.last_customer_at || new Date(conv.last_customer_at) < windowStart) continue;
    // Already answered after their last message (by the owner, or by an earlier run of this job)?
    const { data: after } = await db.from("wa_messages").select("id,direction,meta").eq("phone", phone)
      .in("direction", ["out_bot", "out_owner"]).gt("id", msg.id).limit(5);
    if ((after ?? []).some((a: any) => a.direction === "out_owner" || !a.meta?.shabbat)) continue;
    // A newer message of theirs after Shabbat is answered by the normal flow.
    const { count: newer } = await db.from("wa_messages").select("id", { count: "exact", head: true })
      .eq("phone", phone).eq("direction", "in").gt("id", msg.id);
    if ((newer ?? 0) > 0) continue;

    const m: Incoming = {
      kind: "message", waId: phone, name: conv.name ?? "", messageId: msg.wa_message_id ?? "", type: msg.meta?.type ?? "text",
      text: String(msg.body ?? ""), ...(msg.meta?.referral ? { referral: msg.meta.referral } : {}),
    };
    try {
      await answer(m, conv, cfg, String(msg.body ?? ""), msg.id, Date.now(), { afterShabbat: true });
      sent++;
    } catch (err) { log("after shabbat answer failed", phone, String(err)); }
  }
  log("after shabbat answered", sent);
  return sent;
}

async function sendCartReminders(): Promise<number> {
  const now = new Date();
  const cfg = await loadConfig();
  if (!cfg.enabled || isShabbat(now)) return 0;
  const { hour, dayStart } = israelClock(now);
  if (hour !== 10) return 0;

  const { data: convs } = await db.from("wa_conversations").select("phone,name,mode,human_until,last_customer_at")
    .gte("last_customer_at", new Date(now.getTime() - 24 * 3600_000).toISOString());
  if (!convs?.length) return 0;

  const testPhones = (cfg.testPhones ?? []).map((x) => digits(String(x)));
  const [{ data: s }, { data: rows }] = await Promise.all([
    db.from("site_config").select("value").eq("key", "settings").maybeSingle(),
    db.from("products").select(PRODUCT_COLS).eq("active", true).order("sort_order"),
  ]);
  const site = siteOf(s?.value);
  const ship: Ship = shipFrom(s?.value);
  const known = indexVariants((rows ?? []) as Product[]);
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  let sent = 0;

  for (const c of convs) {
    if (testPhones.length && !testPhones.includes(c.phone)) continue;
    if (c.mode === "human" && c.human_until && new Date(c.human_until) > now) continue;

    const { data: last } = await db.from("wa_messages").select("meta,created_at").eq("phone", c.phone).eq("direction", "out_bot")
      .not("meta->wa_cart", "is", null).order("id", { ascending: false }).limit(1).maybeSingle();
    const cart = (Array.isArray(last?.meta?.wa_cart) ? last.meta.wa_cart : []).filter((x: CartItem) => known.has(x.variant_id));
    if (!cart.length) continue;
    const cartAt = new Date(last!.created_at);
    if (!reminderDue({ now, cartAt, lastCustomerAt: c.last_customer_at ? new Date(c.last_customer_at) : null, localHour: hour, localDayStart: dayStart })) continue;

    const { count: reminded } = await db.from("wa_messages").select("id", { count: "exact", head: true })
      .eq("phone", c.phone).eq("direction", "out_bot").eq("meta->>reminder", "true").gte("created_at", cartAt.toISOString());
    if ((reminded ?? 0) > 0) continue;

    const { data: ordersSince } = await db.from("orders").select("phone").gte("created_at", cartAt.toISOString());
    if ((ordersSince ?? []).some((o: any) => normPhone(o.phone) === c.phone)) continue;

    const { count } = await db.from("wa_messages").select("id", { count: "exact", head: true })
      .eq("direction", "out_bot").gte("created_at", monthStart.toISOString());
    if ((count ?? 0) >= cfg.monthlyReplyCap) { log("monthly cap reached, reminders stopped", count); break; }

    await sendInteractive(c.phone, reminderMessage(cart, known, site, ship, c.name ?? ""), undefined, { reminder: true });
    sent++;
  }
  log("cart reminders sent", sent);
  return sent;
}

// Send an interactive message (buttons, list or link button). When `cart` is given, it becomes the chat's cart.
async function sendInteractive(waId: string, interactive: any, cart?: CartItem[], extraMeta: Record<string, unknown> = {}) {
  const j = await graph(`${env("WA_PHONE_NUMBER_ID")}/messages`, {
    messaging_product: "whatsapp",
    ...(isPhoneId(waId) ? { to: waId } : { recipient: waId }),
    type: "interactive", interactive,
  });
  const wamid = j?.messages?.[0]?.id ?? null;
  log("sent interactive", interactive?.type, waId, wamid ? "ok" : "failed");
  // `wa` keeps the whole message so the admin can show the picture, buttons and list as the customer sees them.
  const meta: Record<string, unknown> = { ...extraMeta, wa: interactive, ...(wamid ? {} : { send_error: j?.error ?? true }) };
  if (cart) meta.wa_cart = cart;
  await db.from("wa_messages").insert({ phone: waId, direction: "out_bot", body: logLine(interactive), wa_message_id: wamid, meta });
}

async function handoff(m: Incoming, cfg: BotConfig, reason: string, lastText: string) {
  await db.from("wa_conversations").update({
    mode: "human", human_until: hoursFromNow(cfg.humanPauseHours), handoff_reason: reason, updated_at: new Date().toISOString(),
  }).eq("phone", m.waId);
  await db.rpc("_wa_notify_handoff", { p_phone: m.waId, p_name: m.name, p_reason: reason, p_last: lastText });
}

async function askGemini(cfg: BotConfig, system: string, contents: any[]) {
  const key = env("GEMINI_API_KEY");
  if (!key) { log("GEMINI_API_KEY missing"); return null; }
  const r = await callGemini(key, [cfg.model, cfg.fallbackModel], {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: 1024,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          reply: { type: "STRING" }, handoff: { type: "BOOLEAN" }, reason: { type: "STRING" }, transcript: { type: "STRING" },
          show: { type: "ARRAY", items: { type: "STRING" } },
          menu: { type: "BOOLEAN" }, quiz: { type: "BOOLEAN" }, offer_human: { type: "BOOLEAN" },
          cart: { type: "ARRAY", items: { type: "OBJECT", properties: { variant_id: { type: "STRING" }, qty: { type: "INTEGER" } }, required: ["variant_id", "qty"] } },
        },
        required: ["reply", "handoff"],
      },
    },
  }, { deadlineMs: 60_000, log });
  if (!r.ok) { log("gemini gave up", r.error.slice(0, 200)); return null; }
  const text = (r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
  const parsed = parseModelJson(text);
  if (!parsed) { log("gemini bad json", r.model, text.slice(0, 300)); return null; }
  // show / cart are extra fields the shared parser doesn't keep.
  let extra: any = {};
  try { extra = JSON.parse(text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim()); } catch { /* keep the basics */ }
  return {
    ...parsed,
    show: Array.isArray(extra.show) ? extra.show.map(String) as string[] : [],
    cart: Array.isArray(extra.cart) ? extra.cart as CartItem[] : [],
    menu: extra.menu === true,
    quiz: extra.quiz === true,
    offer_human: extra.offer_human === true,
  };
}

async function graph(path: string, body: unknown) {
  const res = await fetch(`${GRAPH}/${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${env("WA_ACCESS_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) log("graph error", path, res.status, JSON.stringify(j).slice(0, 400));
  return j;
}

async function markReadAndType(messageId: string) {
  await graph(`${env("WA_PHONE_NUMBER_ID")}/messages`, {
    messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" },
  });
}

async function reply(waId: string, text: string, extraMeta: Record<string, unknown> = {}) {
  const j = await graph(`${env("WA_PHONE_NUMBER_ID")}/messages`, {
    messaging_product: "whatsapp",
    ...(isPhoneId(waId) ? { to: waId } : { recipient: waId }),
    type: "text", text: { body: text.slice(0, 4000), preview_url: true },
  });
  const wamid = j?.messages?.[0]?.id ?? null;
  log("sent reply", waId, wamid ? "ok" : "failed");
  await db.from("wa_messages").insert({ phone: waId, direction: "out_bot", body: text, wa_message_id: wamid, meta: { ...extraMeta, ...(wamid ? {} : { send_error: j?.error ?? true }) } });
}

async function downloadMedia(id: string): Promise<{ b64: string; mime: string } | null> {
  try {
    const token = env("WA_ACCESS_TOKEN");
    const info = await (await fetch(`${GRAPH}/${id}`, { headers: { Authorization: `Bearer ${token}` } })).json();
    if (!info?.url || (info.file_size ?? 0) > 8_000_000) return null;
    const bin = new Uint8Array(await (await fetch(info.url, { headers: { Authorization: `Bearer ${token}` } })).arrayBuffer());
    let s = "";
    for (let i = 0; i < bin.length; i += 0x8000) s += String.fromCharCode(...bin.subarray(i, i + 0x8000));
    return { b64: btoa(s), mime: info.mime_type ?? "application/octet-stream" };
  } catch (err) {
    log("media download failed", String(err));
    return null;
  }
}

// ---------- owner mode ----------

const ownerPhonesOf = (cfg: BotConfig) => (cfg.ownerPhones ?? []).map((x) => normPhone(String(x))).filter(Boolean);
const ORDER_COLS = "id,order_number,created_at,customer_name,phone,total,status,items,payment_status,delivery,city,address,tracking_number,notes";

async function handleOwner(m: Incoming, cfg: BotConfig) {
  const typing = markReadAndType(m.messageId).catch(() => {});
  // A tap on "לאשר" / "לבטל" under an action the bot asked about.
  const tap = /^own:(ok|no):([a-z0-9]{6,20})$/.exec(m.replyId ?? "");
  if (tap) { await ownerConfirm(m.waId, tap[1] === "ok", tap[2]); await typing; return; }
  // A dot (or 👍) just keeps WhatsApp's 24-hour window open for alerts: nothing to answer.
  if (!m.replyId && /^\s*(\.+|·|👍|🙏|ok|אוקי)\s*$/iu.test(m.text ?? "") && (m.text ?? "").trim()) { await typing; return; }
  const quick = /^own:q:(\w+)$/.exec(m.replyId ?? "");
  let ask: OwnerAsk;
  if (quick) {
    ask = quick[1] === "waiting" ? { tool: "waiting" } : { tool: "orders_summary", ...(quick[1] === "week" ? weekRange() : {}) };
  } else if (/^\s*(תפריט|עזרה|menu|\?)\s*$/i.test(m.text ?? "")) {
    ask = { tool: "menu" };
  } else {
    if (!m.text?.trim()) { await reply(m.waId, "במצב בעל חנות אני מבין רק טקסט כרגע. כתוב לי מה לבדוק 🙂", { owner: true }); await typing; return; }
    ask = await askOwnerAi(cfg, m.text);
  }
  await runOwnerAsk(m.waId, ask);
  await typing;
}

function weekRange() {
  const now = new Date();
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short" }).format(now);
  const back = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd);
  const d = new Date(now.getTime() - Math.max(0, back) * 86400_000);
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(x);
  return { from: day(d), to: day(now) };
}

async function askOwnerAi(cfg: BotConfig, text: string): Promise<OwnerAsk> {
  const key = env("GEMINI_API_KEY");
  if (!key) return { tool: "none", reply: "ה-AI לא מחובר כרגע." };
  const r = await callGemini(key, [cfg.model, cfg.fallbackModel], {
    systemInstruction: { parts: [{ text: ownerSystemPrompt(new Date()) }] },
    contents: [{ role: "user", parts: [{ text: text.slice(0, 2000) }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 512, responseMimeType: "application/json", responseSchema: OWNER_SCHEMA },
  }, { deadlineMs: 45_000, log });
  if (!r.ok) return { tool: "none", reply: "ה-AI עמוס כרגע, נסה שוב עוד רגע 🙏" };
  try { return parseOwnerAsk(JSON.parse((r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""))); }
  catch { return { tool: "none", reply: "לא הבנתי, אפשר לנסח אחרת? כתוב \"תפריט\" לדוגמאות." }; }
}

async function runOwnerAsk(waId: string, ask: OwnerAsk) {
  const say = (text: string) => reply(waId, text, { owner: true, tool: ask.tool });
  const now = new Date();
  switch (ask.tool) {
    case "menu":
      return sendInteractive(waId, {
        type: "button", body: { text: MENU_TEXT },
        action: { buttons: [
          { type: "reply", reply: { id: "own:q:today", title: "הזמנות היום" } },
          { type: "reply", reply: { id: "own:q:week", title: "הזמנות השבוע" } },
          { type: "reply", reply: { id: "own:q:waiting", title: "מה מחכה לי" } },
        ] },
      }, undefined, { owner: true, tool: "menu" });
    case "orders_summary":
    case "orders_list": {
      const r = rangeOf(ask, now);
      let q = db.from("orders").select(ORDER_COLS).not("order_number", "is", null)
        .gte("created_at", r.from.toISOString()).lt("created_at", r.to.toISOString()).order("created_at", { ascending: false }).limit(500);
      if (ask.tool === "orders_list" && ask.status && STATUS[ask.status]) q = q.eq("status", ask.status);
      const { data, error } = await q;
      if (error) throw error;
      return say(ask.tool === "orders_summary" ? ordersSummaryText(data as any[], r.label) : ordersListText(data as any[], r.label, ask.status));
    }
    case "order_detail": {
      const o = await findOrder(ask.order);
      return say(o ? orderDetailText(o) : `לא מצאתי הזמנה ${ask.order ?? ""}.`);
    }
    case "ads_report":
    case "questions": {
      const r = rangeOf(ask.from || ask.to ? ask : { ...ask, from: dayShift(-29) }, now);
      const out = await waAdmin(ask.tool === "ads_report" ? "ads" : "insights", { from: r.from.toISOString(), to: r.to.toISOString() });
      if (out?.error) return say(String(out.error));
      return say(ask.tool === "ads_report" ? adsText(out?.ads ?? [], r.label) : questionsText(out, r.label));
    }
    case "waiting": {
      const [{ data: convs }, { data: open }] = await Promise.all([
        db.from("wa_conversations").select("phone,name,handoff_reason,human_until").eq("mode", "human").not("handoff_reason", "is", null).limit(20),
        db.from("orders").select(ORDER_COLS).not("order_number", "is", null).in("status", ["new", "confirmed", "paid"]).order("created_at", { ascending: true }).limit(20),
      ]);
      return say(waitingText(((convs ?? []) as any[]).filter((c) => !c.human_until || new Date(c.human_until) > now), (open ?? []) as any[]));
    }
    case "mark_shipped": {
      const o = await findOrder(ask.order);
      if (!o) return say(`לא מצאתי הזמנה ${ask.order ?? ""}. מה מספר ההזמנה?`);
      if (o.status === "shipped" || o.status === "delivered") return say(`הזמנה ${o.order_number} כבר מסומנת כ${STATUS[o.status]}.`);
      return ownerPropose(waId, `לסמן את הזמנה ${o.order_number} (${o.customer_name ?? ""}) כנשלחה${ask.tracking ? ` עם מספר מעקב ${ask.tracking}` : ""}?\nאם מוגדר מייל ללקוח על משלוח, הוא יישלח כמו מהניהול.`,
        { tool: "mark_shipped", order_id: o.id, order_number: o.order_number, tracking: ask.tracking ?? null });
    }
    case "reply_customer": {
      const c = await findCustomer(ask.customer);
      if (!c) return say(`לא מצאתי לקוח בשם "${ask.customer ?? ""}" בשיחות הווטסאפ. אפשר לכתוב טלפון או מספר הזמנה.`);
      if (!ask.text) return say("מה לכתוב לו?");
      if (!insideWindow(c.last_customer_at, now)) return say(`${c.name || c.phone} לא כתב בווטסאפ ב-24 השעות האחרונות, ולכן ווטסאפ לא מאפשרת לי לשלוח לו עכשיו. אפשר לענות לו ישירות מהאפליקציה של ווטסאפ ביזנס.`);
      return ownerPropose(waId, `לשלוח ל${c.name || c.phone}:\n"${ask.text}"`, { tool: "reply_customer", phone: c.phone, name: c.name ?? null, text: ask.text });
    }
    default:
      return say(ask.reply || "לא הבנתי. כתוב \"תפריט\" לדוגמאות של מה אפשר לשאול.");
  }
}

const dayShift = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(Date.now() + n * 86400_000));

async function findOrder(num?: string) {
  if (!num) return null;
  const { data } = await db.from("orders").select(ORDER_COLS).eq("order_number", num).maybeSingle();
  return data as any;
}

async function findCustomer(who?: string): Promise<{ phone: string; name?: string; last_customer_at?: string } | null> {
  const w = String(who ?? "").trim();
  if (!w) return null;
  const d = digits(w);
  if (d.length >= 9) {
    const { data } = await db.from("wa_conversations").select("phone,name,last_customer_at").eq("phone", normPhone(d)).maybeSingle();
    if (data) return data as any;
  }
  if (d && d.length < 9) { // an order number
    const o = await findOrder(d);
    if (o?.phone) {
      const { data } = await db.from("wa_conversations").select("phone,name,last_customer_at").eq("phone", normPhone(o.phone)).maybeSingle();
      if (data) return data as any;
    }
  }
  const { data } = await db.from("wa_conversations").select("phone,name,last_customer_at").ilike("name", `%${w.replace(/[%_]/g, "")}%`)
    .order("last_customer_at", { ascending: false }).limit(2);
  // Two customers with the same name: don't guess.
  return data && data.length === 1 ? data[0] as any : null;
}

// Ask the owner to confirm an action. The action waits on the question's own message, by a one-time token.
async function ownerPropose(waId: string, text: string, action: Record<string, unknown>) {
  const token = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  await sendInteractive(waId, {
    type: "button", body: { text: text.slice(0, 1000) },
    action: { buttons: [
      { type: "reply", reply: { id: `own:ok:${token}`, title: "לאשר" } },
      { type: "reply", reply: { id: `own:no:${token}`, title: "לבטל" } },
    ] },
  }, undefined, { owner: true, owner_pending: { token, ...action, expires: hoursFromNow(2) } });
}

async function ownerConfirm(waId: string, ok: boolean, token: string) {
  const { data: row } = await db.from("wa_messages").select("id,meta").eq("phone", waId).eq("direction", "out_bot")
    .eq("meta->owner_pending->>token", token).maybeSingle();
  const p = (row as any)?.meta?.owner_pending;
  const say = (t: string) => reply(waId, t, { owner: true });
  if (!row || !p) return say("לא מצאתי את הפעולה הזאת.");
  if ((row as any).meta.owner_done) return say("הפעולה הזאת כבר טופלה.");
  const done = (result: string) => db.from("wa_messages").update({ meta: { ...(row as any).meta, owner_done: { result, at: new Date().toISOString() } } }).eq("id", (row as any).id);
  if (!ok) { await done("cancelled"); return say("בוטל, לא עשיתי כלום."); }
  if (new Date(p.expires) < new Date()) { await done("expired"); return say("האישור פג תוקף (שעתיים). בקש שוב ואשאל מחדש."); }
  await done("running"); // mark first, so a double tap can't run it twice
  if (p.tool === "mark_shipped") {
    const patch: Record<string, unknown> = { status: "shipped" };
    if (p.tracking) patch.tracking_number = p.tracking;
    const { error } = await db.from("orders").update(patch).eq("id", p.order_id);
    await done(error ? "failed" : "ok");
    return say(error ? `לא הצלחתי לעדכן את הזמנה ${p.order_number}.` : `✅ הזמנה ${p.order_number} סומנה כנשלחה${p.tracking ? ` (מעקב ${p.tracking})` : ""}.`);
  }
  if (p.tool === "reply_customer") {
    const { data: c } = await db.from("wa_conversations").select("last_customer_at").eq("phone", p.phone).maybeSingle();
    if (!insideWindow((c as any)?.last_customer_at, new Date())) { await done("window_closed"); return say("עברו 24 שעות מההודעה האחרונה שלו, אז ווטסאפ כבר לא מאפשרת לשלוח. אפשר לענות מהאפליקציה של ווטסאפ ביזנס."); }
    await reply(p.phone, String(p.text), { sent_by: "owner_whatsapp" });
    // The owner is now talking to this customer: keep the bot quiet in that chat for a while, like a reply from the app.
    const cfg = await loadConfig();
    await db.from("wa_conversations").update({ mode: "human", human_until: hoursFromNow(cfg.humanPauseHours), updated_at: new Date().toISOString() }).eq("phone", p.phone);
    await done("ok");
    return say(`✅ נשלח ל${p.name || p.phone}.`);
  }
  await done("unknown");
  return say("לא מכיר את הפעולה הזאת.");
}

// Reads that already exist in the chats app's server function (ads, questions), with the maintenance key.
async function waAdmin(action: string, body: Record<string, unknown>) {
  const { data: key } = await db.rpc("_wa_secret", { p_name: "wa_verify_token" });
  const res = await fetch(`${env("SUPABASE_URL")}/functions/v1/wa-admin`, {
    method: "POST", signal: AbortSignal.timeout(100_000),
    headers: { "Content-Type": "application/json", "x-maint-key": String(key ?? "") },
    body: JSON.stringify({ action, ...body }),
  });
  return await res.json().catch(() => ({ error: "לא הצלחתי לקרוא את הנתונים" }));
}

// A new order: tell the owner in WhatsApp, only while WhatsApp lets the bot write to him (24 hours from his
// last message to it) and not on Shabbat. The push alert in the admin app is separate and always goes out.
async function orderNotice(orderId: number): Promise<number> {
  if (!orderId) return 0;
  const cfg = await loadConfig();
  const owners = ownerPhonesOf(cfg);
  if (!cfg.enabled || !owners.length) return 0;
  if (shabbatNow(new Date())) return 0;
  const [{ data: o }, { data: settings }] = await Promise.all([
    db.from("orders").select(ORDER_COLS).eq("id", orderId).maybeSingle(),
    db.from("site_config").select("value").eq("key", "settings").maybeSingle(),
  ]);
  if (!o || !(o as any).order_number) return 0;
  let sent = 0;
  for (const phone of owners) {
    const { data: last } = await db.from("wa_messages").select("created_at").eq("phone", phone).eq("direction", "in")
      .order("id", { ascending: false }).limit(1).maybeSingle();
    if (!insideWindow((last as any)?.created_at, new Date())) { log("order notice: window closed", phone); continue; }
    const { count } = await db.from("wa_messages").select("id", { count: "exact", head: true }).eq("phone", phone).eq("meta->>order_notice", String(orderId));
    if ((count ?? 0) > 0) continue; // already told
    await sendInteractive(phone, orderNoticeInteractive(o as any, siteOf(settings?.value)), undefined, { owner: true, order_notice: String(orderId) });
    sent++;
  }
  return sent;
}

// ---------- alerts to the owner in WhatsApp ----------
// WhatsApp lets the bot write to the owner only within 24 hours of his last message to it. Messages the bot sends
// do not extend that window; only a message from him does. So: alerts go out while the window is open, and about an
// hour before it closes the bot asks him to send anything (a dot is enough) to keep alerts coming.
async function ownerWindow(phone: string) {
  const { data: last } = await db.from("wa_messages").select("id,created_at").eq("phone", phone).eq("direction", "in")
    .order("id", { ascending: false }).limit(1).maybeSingle();
  return last as { id: number; created_at: string } | null;
}

// A critical alert from the site (customer waiting, payment, stock). `key` stops the same alert going out twice.
async function ownerAlert(text: string, key: string): Promise<number> {
  text = text.trim().slice(0, 1000);
  if (!text) return 0;
  const cfg = await loadConfig();
  const owners = ownerPhonesOf(cfg);
  if (!cfg.enabled || !owners.length) return 0;
  if (cfg.pauseOnShabbat && shabbatNow(new Date())) return 0; // the push alert in the admin app still goes out
  let sent = 0;
  for (const phone of owners) {
    const last = await ownerWindow(phone);
    if (!insideWindow(last?.created_at, new Date())) { log("owner alert: window closed", phone); continue; }
    if (key) {
      const { count } = await db.from("wa_messages").select("id", { count: "exact", head: true }).eq("phone", phone).eq("meta->>alert_key", key);
      if ((count ?? 0) > 0) continue;
    }
    await reply(phone, text, { owner: true, alert_key: key || undefined });
    sent++;
  }
  return sent;
}

// Hourly: when the owner's window closes within the next ~90 minutes, ask him once to send a dot.
async function ownerKeepAlive(): Promise<number> {
  const cfg = await loadConfig();
  const owners = ownerPhonesOf(cfg);
  if (!cfg.enabled || !owners.length) return 0;
  if (cfg.pauseOnShabbat && shabbatNow(new Date())) return 0;
  let sent = 0;
  for (const phone of owners) {
    const last = await ownerWindow(phone);
    if (!last) continue;
    const age = Date.now() - new Date(last.created_at).getTime();
    if (age < 22.5 * 3600_000 || age > 24 * 3600_000 - 5 * 60_000) continue;
    const { count } = await db.from("wa_messages").select("id", { count: "exact", head: true }).eq("phone", phone)
      .gt("id", last.id).eq("meta->>keepalive", "1");
    if ((count ?? 0) > 0) continue;
    await reply(phone, "🔔 כדי שאמשיך לשלוח לך התראות כאן בוואטסאפ, שלח לי משהו (גם נקודה מספיקה).", { owner: true, keepalive: "1" });
    sent++;
  }
  return sent;
}
