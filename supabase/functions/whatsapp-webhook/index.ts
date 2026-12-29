// Elyashop WhatsApp AI bot — Meta Cloud API webhook.
// Settings and keys are read in net.ts.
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
  catalogLines, couponCode, couponLabel, ilDate, ilDayStart, money, morningText, newProductId, parsePhoto, PHOTO_SCHEMA, photoPrompt,
  pickVariants, quickOwnerAsk, variantLabel, type CatProduct,
} from "./owner.ts";
import { callWaAdmin, db, fetchMedia, geminiKey, graphPost, handshake, maintKey, pushKeyOk, signedByMeta } from "./net.ts";

const env = (k: string) => Deno.env.get(k) ?? "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const log = (...a: unknown[]) => console.log("[wa]", ...a);

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // Meta webhook verification handshake
  if (req.method === "GET") return await handshake(url);
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  // The morning cart reminder: called by the database's scheduler with the shared push key, not by Meta.
  const job0 = await pushKeyOk(req);
  if (job0 !== null) {
    if (!job0) return new Response("forbidden", { status: 403 });
    let job = "", jobBody: any = {};
    try { jobBody = (await req.json()) ?? {}; job = String(jobBody.job ?? ""); } catch { /* empty body = the cart reminder */ }
    const run = job === "after_shabbat" ? afterShabbat
      : job === "order_notice" ? () => orderNotice(Number(jobBody.order_id))
      : job === "owner_alert" ? () => ownerAlert(String(jobBody.text ?? ""), String(jobBody.key ?? ""))
      : job === "owner_keepalive" ? ownerKeepAlive
      : job === "morning_summary" ? () => morningSummary(!!jobBody.force)
      : job === "ai_retry" ? runAiRetries
      // A dry run for checks: what owner mode would do with this text, without sending anything.
      : job === "owner_dry_run" ? async () => ({ ask: await askOwnerAi(await loadConfig(), String(jobBody.text ?? "")), morning: jobBody.morning ? await buildMorning(new Date()) : undefined })
      : sendCartReminders;
    const sent = await run().catch((err) => { log(job || "reminders", "failed", String(err?.stack ?? err)); return -1; });
    return new Response(JSON.stringify({ job: job || "cart_reminders", sent }), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  const raw = await req.text();
  if (!(await signedByMeta(req, raw))) {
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
  // The owner asked to pause the bot: messages are kept, he answers himself.
  if (cfg.pausedUntil && new Date(cfg.pausedUntil) > new Date()) { log("bot paused until", cfg.pausedUntil); return; }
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
async function answer(m: Incoming, conv: any, cfg: BotConfig, bodyForLog: string, insertedId: number, t0: number, opts: { afterShabbat?: boolean; adTpl?: AdTemplate | null; retry?: number }) {
  // A tap on one of the bot's buttons is answered right away, without the AI.
  const tap = parseTap(m.replyId);
  // Show "read" + "typing…" right away (not awaited here, so it doesn't delay the answer).
  const typing = markReadAndType(m.messageId).catch(() => {});

  // People often send several short messages in a row: wait a moment, and answer only the last one.
  if (!tap && !opts.afterShabbat && !opts.retry) {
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
    db.from("wa_messages").select("direction,body,created_at,meta").eq("phone", m.waId)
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
  // The bot's "one moment, checking" note (sent when the AI didn't answer) is not part of the conversation.
  const history = ((historyRes.data ?? []) as any[]).filter((h) => !h.meta?.hold).reverse() as HistoryRow[];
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
    // Google's AI didn't answer. Instead of handing the chat over at once: a short "one moment" note, and the
    // scheduler tries again in a minute and in two. Only if those fail too does the chat go to the owner.
    const tries = opts.retry ?? 0;
    if (tries < 2 && !opts.afterShabbat) {
      await markAiRetry(insertedId, tries + 1, m, opts.adTpl?.id);
      if (tries === 0) await reply(m.waId, HOLD_TEXT, { hold: true });
      await noteAiFailure();
      await typing;
      return;
    }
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
  if (cfg.pausedUntil && new Date(cfg.pausedUntil) > now) return 0;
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
  const key = geminiKey();
  if (!key) { log("Gemini key missing"); return null; }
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

const graph = (path: string, body: unknown) => graphPost(path, body, log);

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

const downloadMedia = (id: string) => fetchMedia(id, log);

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
  if (m.type === "image" && m.mediaId) { await handleOwnerPhoto(m, cfg); await typing; return; }
  const quick = /^own:q:(\w+)$/.exec(m.replyId ?? "");
  let ask: OwnerAsk;
  if (quick) {
    ask = quick[1] === "waiting" ? { tool: "waiting" } : { tool: "orders_summary", ...(quick[1] === "week" ? weekRange() : {}) };
  } else if (/^\s*(תפריט|עזרה|menu|\?)\s*$/i.test(m.text ?? "")) {
    ask = { tool: "menu" };
  } else {
    if (!m.text?.trim()) { await reply(m.waId, "במצב בעל חנות אני מבין רק טקסט כרגע. כתוב לי מה לבדוק 🙂", { owner: true }); await typing; return; }
    ask = quickOwnerAsk(m.text, new Date()) ?? await askOwnerAi(cfg, m.text);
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
  const key = geminiKey();
  if (!key) return { tool: "none", reply: "ה-AI לא מחובר כרגע." };
  const products = await loadCatalog();
  const body = {
    systemInstruction: { parts: [{ text: ownerSystemPrompt(new Date(), catalogLines(products)) }] },
    contents: [{ role: "user", parts: [{ text: text.slice(0, 2000) }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 512, responseMimeType: "application/json", responseSchema: OWNER_SCHEMA },
  };
  let r = await callGemini(key, [cfg.model, cfg.fallbackModel], body, { deadlineMs: 45_000, log });
  // Busy: one more round after a short pause, before telling him to try again.
  if (!r.ok) { await sleep(3000); r = await callGemini(key, [cfg.model, cfg.fallbackModel], body, { deadlineMs: 40_000, log }); }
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
    case "daily_summary":
      return say(await buildMorning(new Date()));
    case "set_stock":
    case "set_price": {
      const picked = pickVariants(await loadCatalog(), ask.variant_ids);
      if (!picked.length) return say("לא הבנתי לאיזה מוצר. כתוב את שם המוצר והאפשרות (למשל \"מתג תאורה שחור 2 לחצנים\").");
      const list = picked.map((x) => `• ${variantLabel(x)}${ask.tool === "set_price" ? ` (עכשיו ₪${x.v.price})` : ` (עכשיו ${x.v.stock ?? "?"})`}`).join("\n");
      if (ask.tool === "set_stock") {
        if (ask.qty === undefined) return say("כמה יש במלאי עכשיו?");
        return ownerPropose(waId, `לעדכן מלאי ל-${ask.qty}${ask.qty === 0 ? " (אזל)" : ""}:\n${list}`, { tool: "set_stock", ids: picked.map((x) => x.v.id), qty: ask.qty });
      }
      if (!ask.price) return say("מה המחיר החדש?");
      return ownerPropose(waId, `לשנות מחיר ל-₪${ask.price}:\n${list}`, { tool: "set_price", ids: picked.map((x) => x.v.id), price: ask.price });
    }
    case "create_coupon": {
      if (!ask.amount) return say("כמה הנחה? (למשל 10% או 20 ש\"ח)");
      const kind = ask.kind ?? "percent";
      if (kind === "percent" && ask.amount > 90) return say("אחוז ההנחה גבוה מדי. עד 90%.");
      const code = couponCode(ask);
      const days = Math.round(ask.days ?? 7);
      const expires = new Date(ilDayStart(ilDate(new Date(Date.now() + days * 86400_000)))!.getTime() + 86400_000 - 60_000).toISOString();
      return ownerPropose(waId, `ליצור קופון *${code}*: ${couponLabel(kind, ask.amount)} הנחה, ל-${days} ימים${ask.min_order ? `, בהזמנה מעל ${money(ask.min_order)}` : ""}${ask.max_uses ? `, עד ${ask.max_uses} שימושים` : ""}?`,
        { tool: "create_coupon", code, kind, amount: ask.amount, min_order: ask.min_order ?? 0, max_uses: ask.max_uses ?? null, expires });
    }
    case "bot_pause": {
      const hours = ask.hours ?? 12;
      const until = new Date(Date.now() + hours * 3600_000);
      const when = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "long", hour: "2-digit", minute: "2-digit" }).format(until);
      return ownerPropose(waId, `להשתיק את הבוט ללקוחות עד ${when}? ההודעות שלהם יישמרו בצ'אטים ותענה בעצמך.`, { tool: "bot_pause", until: until.toISOString() });
    }
    case "bot_resume":
      return ownerPropose(waId, "להחזיר את הבוט לענות ללקוחות?", { tool: "bot_resume" });
    case "bot_note": {
      if (!ask.text) return say("מה להוסיף לבוט?");
      return ownerPropose(waId, `להוסיף לבוט את המידע הזה (הוא יגיד אותו ללקוחות):\n"${ask.text}"`, { tool: "bot_note", text: ask.text });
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
  if (p.tool === "set_stock" || p.tool === "set_price") {
    const ids = (Array.isArray(p.ids) ? p.ids : []).map(String);
    const patch = p.tool === "set_stock" ? { stock: Number(p.qty) } : { price: Number(p.price) };
    const { error } = await db.from("product_variants").update(patch).in("id", ids);
    await done(error ? "failed" : "ok");
    return say(error ? "לא הצלחתי לעדכן, נסה מהניהול." : p.tool === "set_stock" ? `✅ המלאי עודכן ל-${p.qty} (${ids.length} אפשרויות).` : `✅ המחיר עודכן ל-₪${p.price} (${ids.length} אפשרויות). באתר זה מתעדכן מיד.`);
  }
  if (p.tool === "create_coupon") {
    const { error } = await db.from("coupons").insert({ code: p.code, kind: p.kind, amount: p.amount, min_order: p.min_order ?? 0, max_uses: p.max_uses ?? null, expires_at: p.expires, active: true });
    await done(error ? "failed" : "ok");
    return say(error ? (String(error.message).includes("duplicate") ? `הקוד ${p.code} כבר קיים. בקש קוד אחר.` : "לא הצלחתי ליצור את הקופון.") : `✅ הקופון *${p.code}* פעיל. אפשר להעביר אותו ללקוחות.`);
  }
  if (p.tool === "bot_pause" || p.tool === "bot_resume" || p.tool === "bot_note") {
    const { data: row2 } = await db.from("site_config").select("value").eq("key", "whatsapp_bot").maybeSingle();
    const v: Record<string, any> = { ...(row2?.value ?? {}) };
    if (p.tool === "bot_pause") v.pausedUntil = p.until;
    if (p.tool === "bot_resume") delete v.pausedUntil;
    if (p.tool === "bot_note") v.extraKnowledge = `${String(v.extraKnowledge ?? "").trim()}\n- ${String(p.text).trim()}`.trim();
    const { error } = await db.from("site_config").update({ value: v }).eq("key", "whatsapp_bot");
    await done(error ? "failed" : "ok");
    if (error) return say("לא הצלחתי לשמור.");
    return say(p.tool === "bot_pause" ? "🤫 הבוט בשקט. כתוב \"תחזיר את הבוט\" כדי להחזיר אותו קודם." : p.tool === "bot_resume" ? "🤖 הבוט חזר לענות ללקוחות." : "✅ נוסף. מעכשיו הבוט יודע את זה.");
  }
  if (p.tool === "create_product") {
    const { error } = await db.from("products").insert({
      id: p.id, name: p.name, description: p.description ?? "", category: p.category ?? "other", image_url: p.image_url, images: [p.image_url],
      active: false, sort_order: 999, features: [], specs: [],
    });
    let err = error;
    if (!err) {
      const opts = (Array.isArray(p.options) && p.options.length ? p.options : [{ option: "רגיל", price: p.price }]) as any[];
      ({ error: err } = await db.from("product_variants").insert(opts.map((o, i) => ({ product_id: p.id, option: o.option, price: Number(o.price ?? p.price), stock: 0, sort_order: i, active: true }))));
    }
    await done(err ? "failed" : "ok");
    return say(err ? `לא הצלחתי ליצור את המוצר (${String(err.message).slice(0, 80)}).` : `✅ המוצר נוצר *מוסתר* באתר, כדי שתבדוק לפני שהוא עולה. בניהול: מוצרים ← "${p.name}" ← הצגה באתר. המלאי שלו 0, עדכן כשיש.`);
  }
  if (p.tool === "set_image") {
    const { data: prod } = await db.from("products").select("images").eq("id", p.product_id).maybeSingle();
    const images = [p.url, ...((prod?.images ?? []) as string[]).filter((x) => x !== p.url)].slice(0, 12);
    const { error } = await db.from("products").update({ image_url: p.url, images }).eq("id", p.product_id);
    await done(error ? "failed" : "ok");
    return say(error ? "לא הצלחתי להחליף את התמונה." : "✅ התמונה הוחלפה. היא הראשית עכשיו, והתמונות הקודמות נשארו בגלריה.");
  }
  await done("unknown");
  return say("לא מכיר את הפעולה הזאת.");
}

// Reads that already exist in the chats app's server function (ads, questions), with the maintenance key.
async function waAdmin(action: string, body: Record<string, unknown>) {
  return callWaAdmin(await maintKey(), action, body);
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

// ---------- the catalog, photos and the morning summary ----------

async function loadCatalog(): Promise<CatProduct[]> {
  const { data } = await db.from("products").select("id,name,active,image_url,images,sort_order,product_variants(id,option,price,stock,active,sku)").order("sort_order");
  return (data ?? []) as CatProduct[];
}

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function uploadOwnerImage(b64: string, mime: string): Promise<string | null> {
  const ext = /png/.test(mime) ? "png" : /webp/.test(mime) ? "webp" : "jpg";
  const path = `products/wa-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.${ext}`;
  const { error } = await db.storage.from("product-images").upload(path, b64ToBytes(b64), { contentType: mime || "image/jpeg", cacheControl: "31536000" });
  if (error) { log("owner image upload failed", error.message); return null; }
  return db.storage.from("product-images").getPublicUrl(path).data.publicUrl;
}

// The owner sent a photo: a shipping label, a new product, or a new picture for a product.
async function handleOwnerPhoto(m: Incoming, cfg: BotConfig) {
  const say = (t: string) => reply(m.waId, t, { owner: true });
  const media = await downloadMedia(m.mediaId!);
  if (!media) return say("לא הצלחתי לפתוח את התמונה, נסה לשלוח שוב.");
  const mime = (m.mimeType || media.mime).split(";")[0];
  const products = await loadCatalog();
  const key = geminiKey();
  const r = await callGemini(key, [cfg.model, cfg.fallbackModel], {
    systemInstruction: { parts: [{ text: photoPrompt(products) }] },
    contents: [{ role: "user", parts: [{ text: m.text?.trim() ? `הכיתוב שלו: ${m.text.slice(0, 500)}` : "(בלי כיתוב)" }, { inlineData: { mimeType: mime, data: media.b64 } }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 700, responseMimeType: "application/json", responseSchema: PHOTO_SCHEMA },
  }, { deadlineMs: 50_000, log });
  if (!r.ok) return say("ה-AI עמוס כרגע, נסה שוב עוד רגע 🙏");
  let ph;
  try { ph = parsePhoto(JSON.parse((r.json.candidates?.[0]?.content?.parts ?? []).map((x: any) => x.text ?? "").join(""))); }
  catch { return say("לא הבנתי מה לעשות עם התמונה. כתוב כיתוב קצר, למשל \"תווית משלוח\" או \"מוצר חדש, 150\"."); }

  if (ph.kind === "shipping_label") {
    if (!ph.tracking) return say("לא הצלחתי לקרוא מספר מעקב בתמונה. אפשר לצלם קרוב יותר, או לכתוב: \"תסמן את <הזמנה> כנשלחה, מעקב <מספר>\".");
    const o = await findOrderForLabel(ph);
    if (!o) return say(`קראתי מספר מעקב *${ph.tracking}*${ph.recipient ? ` לנמען ${ph.recipient}` : ""}, אבל לא מצאתי הזמנה פתוחה שמתאימה. כתוב: \"תסמן את <מספר הזמנה> כנשלחה, מעקב ${ph.tracking}\".`);
    return ownerPropose(m.waId, `לסמן את הזמנה ${o.order_number} (${o.customer_name ?? ""}) כנשלחה, מעקב ${ph.tracking}?\nאם מוגדר מייל ללקוח על משלוח, הוא יישלח כמו מהניהול.`,
      { tool: "mark_shipped", order_id: o.id, order_number: o.order_number, tracking: ph.tracking });
  }
  if (ph.kind === "new_product") {
    if (!ph.name) return say("איך לקרוא למוצר? שלח שוב עם כיתוב, למשל \"מוצר חדש: מתג 4 לחצנים אפור, 150\".");
    const opts = ph.options?.length ? ph.options.map((o) => ({ option: o.option, price: o.price ?? ph.price })) : [{ option: "רגיל", price: ph.price }];
    if (opts.some((o) => !o.price)) return say(`מה המחיר של "${ph.name}"? שלח שוב את התמונה עם המחיר בכיתוב.`);
    const url = await uploadOwnerImage(media.b64, mime);
    if (!url) return say("לא הצלחתי לשמור את התמונה, נסה שוב.");
    const cat = ["lighting", "shutters", "boiler", "sensors", "other"].includes(ph.category ?? "") ? ph.category : "other";
    return ownerPropose(m.waId, `להוסיף מוצר חדש (מוסתר עד שתאשר בניהול)?\n*${ph.name}*\n${opts.map((o) => `• ${o.option}: ₪${o.price}`).join("\n")}${ph.description ? `\n${ph.description}` : ""}`,
      { tool: "create_product", id: newProductId(new Date()), name: ph.name, description: ph.description ?? "", category: cat, image_url: url, options: opts, price: opts[0].price });
  }
  if (ph.kind === "product_image") {
    const prod = products.find((x) => x.id === ph.product_id);
    if (!prod) return say("לאיזה מוצר התמונה? שלח שוב עם שם המוצר בכיתוב.");
    const url = await uploadOwnerImage(media.b64, mime);
    if (!url) return say("לא הצלחתי לשמור את התמונה, נסה שוב.");
    return ownerPropose(m.waId, `להחליף את התמונה הראשית של *${prod.name}* לתמונה הזאת?`, { tool: "set_image", product_id: prod.id, url });
  }
  return say(ph.reply || "מה לעשות עם התמונה? אפשר: תווית משלוח, מוצר חדש, או תמונה חדשה למוצר קיים.");
}

// A shipping label: by order number, then the recipient's phone, then the name, among orders not shipped yet.
async function findOrderForLabel(ph: { order?: string; phone?: string; recipient?: string }) {
  if (ph.order) { const o = await findOrder(ph.order); if (o) return o; }
  const { data } = await db.from("orders").select(ORDER_COLS).not("order_number", "is", null).in("status", ["new", "confirmed", "paid"])
    .order("created_at", { ascending: false }).limit(100);
  const open = (data ?? []) as any[];
  const ph9 = digits(ph.phone ?? "").slice(-9);
  if (ph9.length === 9) { const hit = open.filter((o) => digits(o.phone ?? "").slice(-9) === ph9); if (hit.length === 1) return hit[0]; }
  const name = (ph.recipient ?? "").replace(/\s+/g, " ").trim();
  if (name.length >= 2) {
    const hit = open.filter((o) => { const n = String(o.customer_name ?? "").replace(/\s+/g, " ").trim(); return n && (n.includes(name) || name.includes(n)); });
    if (hit.length === 1) return hit[0];
  }
  return null;
}

async function buildMorning(now: Date): Promise<string> {
  // Since yesterday morning; on Sunday since Friday (Shabbat has no summary).
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short" }).format(now);
  const back = wd === "Sun" ? 2 : 1;
  const fromDay = ilDate(new Date(now.getTime() - back * 86400_000));
  const from = ilDayStart(fromDay)!;
  const [{ data: orders }, { data: convs }, { data: open }, products, { count: aiFails }] = await Promise.all([
    db.from("orders").select(ORDER_COLS).not("order_number", "is", null).gte("created_at", from.toISOString()).limit(500),
    db.from("wa_conversations").select("phone,name,handoff_reason,human_until").eq("mode", "human").not("handoff_reason", "is", null).limit(20),
    db.from("orders").select(ORDER_COLS).not("order_number", "is", null).in("status", ["new", "confirmed", "paid"]).order("created_at", { ascending: true }).limit(50),
    loadCatalog(),
    db.from("wa_messages").select("id", { count: "exact", head: true }).eq("direction", "in").eq("meta->>ai_fail", "true").gte("created_at", from.toISOString()),
  ]);
  let ads: any[] = [];
  try {
    const out = await Promise.race([waAdmin("ads", { from: from.toISOString(), to: now.toISOString() }), sleep(20_000).then(() => null)]);
    ads = (out as any)?.ads ?? [];
  } catch { /* the summary goes out without ads */ }
  const low = products.filter((p) => p.active).flatMap((p) => (p.product_variants ?? []).filter((v) => v.active && v.stock !== null && v.stock <= 0).map((v) => `${p.name} · ${v.option}`));
  return morningText({
    label: back === 2 ? "מיום שישי" : "מאתמול",
    orders: (orders ?? []) as any[],
    handoffs: ((convs ?? []) as any[]).filter((c) => !c.human_until || new Date(c.human_until) > now),
    open: (open ?? []) as any[], ads, low, aiFails: aiFails ?? 0,
  });
}

// Every morning at 09:00 Israel time (not on Shabbat), inside the owner's 24-hour window, once a day.
async function morningSummary(force = false): Promise<number> {
  const now = new Date();
  const cfg = await loadConfig();
  const owners = ownerPhonesOf(cfg);
  if (!cfg.enabled || !owners.length || shabbatNow(now)) return 0;
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", hour: "2-digit", hourCycle: "h23" }).format(now));
  if (!force && hour !== 9) return 0;
  const today = ilDate(now);
  const text = await buildMorning(now);
  let sent = 0;
  for (const phone of owners) {
    const last = await ownerWindow(phone);
    if (!insideWindow(last?.created_at, now)) { log("morning summary: window closed", phone); continue; }
    const { count } = await db.from("wa_messages").select("id", { count: "exact", head: true }).eq("phone", phone).eq("meta->>morning", today);
    if ((count ?? 0) > 0) continue;
    await reply(phone, text, { owner: true, morning: today });
    sent++;
  }
  return sent;
}

// ---------- when Google's AI doesn't answer ----------

const HOLD_TEXT = "שנייה, אני בודק לך 🙂";

// Mark a customer's message to be answered again by the scheduler (attempt 1 in a minute, attempt 2 a minute later).
// It keeps what the first try had (the text, the voice note or photo, the ad), so the retry answers the same way.
async function markAiRetry(messageId: number, attempt: number, m: Incoming, adTplId?: string) {
  const { data: row } = await db.from("wa_messages").select("meta").eq("id", messageId).maybeSingle();
  const meta = { ...((row as any)?.meta ?? {}), ai_fail: true, ai_retry: {
    n: attempt, next_at: new Date(Date.now() + 55_000).toISOString(),
    text: m.text ?? "", media_id: m.mediaId ?? null, mime: m.mimeType ?? null, ad_tpl: adTplId ?? null,
  } };
  await db.from("wa_messages").update({ meta }).eq("id", messageId);
}

// Three failures in an hour: tell the owner once that hour (only while WhatsApp lets the bot write to him).
async function noteAiFailure() {
  try {
    const { count } = await db.from("wa_messages").select("id", { count: "exact", head: true }).eq("direction", "in")
      .eq("meta->>ai_fail", "true").gte("created_at", new Date(Date.now() - 3600_000).toISOString());
    if ((count ?? 0) < 3) return;
    const hour = new Date().toISOString().slice(0, 13);
    await ownerAlert("⚠️ ה-AI של גוגל לא עונה כרגע (3 פעמים בשעה האחרונה). הבוט אומר ללקוחות \"שנייה, אני בודק\" ומנסה שוב לבד; אם זה לא מסתדר תוך 2 דקות, השיחה עוברת אליך כרגיל.", `ai-fail-${hour}`);
  } catch (err) { log("ai failure note failed", String(err)); }
}

// Called every minute by the scheduler, only when something is waiting. Each message is taken by one run only.
async function runAiRetries(): Promise<number> {
  const { data: rows, error } = await db.rpc("_wa_claim_ai_retries");
  if (error) { log("claim retries failed", error.message); return 0; }
  const cfg = await loadConfig();
  let done = 0;
  // Up to 5 per run, side by side, so a run never outlives the function's time limit.
  await Promise.all(((rows ?? []) as any[]).map(async (msg) => {
    const phone = String(msg.phone);
    const attempt = Number(msg.attempt) || 1;
    const saved = msg.retry ?? {};
    const m: Incoming = {
      kind: "message", waId: phone, name: "", messageId: msg.wa_message_id ?? "", type: msg.meta?.type ?? "text",
      text: String(saved.text ?? ""), ...(saved.media_id ? { mediaId: String(saved.media_id), mimeType: saved.mime ?? undefined } : {}),
      ...(msg.meta?.referral ? { referral: msg.meta.referral } : {}),
    };
    try {
      const [{ data: conv }, { count: newer }] = await Promise.all([
        db.from("wa_conversations").select("*").eq("phone", phone).maybeSingle(),
        db.from("wa_messages").select("id", { count: "exact", head: true }).eq("phone", phone).eq("direction", "in").gt("id", msg.id),
      ]);
      if ((newer ?? 0) > 0) return;                                                    // a newer message is answered on its own
      if (!cfg.enabled) return;
      if (conv?.mode === "human" && conv.human_until && new Date(conv.human_until) > new Date()) return; // the owner took over
      if (cfg.pausedUntil && new Date(cfg.pausedUntil) > new Date()) return;           // he paused the bot
      m.name = conv?.name ?? "";
      if (cfg.pauseOnShabbat && shabbatNow(new Date())) {                                // Shabbat started meanwhile: as before
        await reply(phone, cfg.handoffMessage);
        await handoff(m, cfg, "הבוט לא הצליח לענות (תקלה בחיבור ל-AI)", String(msg.body ?? ""));
        return;
      }
      let adTpl: AdTemplate | null = null;
      if (saved.ad_tpl) {
        const { data: adRow } = await db.from("site_config").select("value").eq("key", "wa_ad_templates").maybeSingle();
        adTpl = ((adRow?.value?.list ?? []) as AdTemplate[]).find((t) => t.id === saved.ad_tpl) ?? null;
      }
      await answer(m, conv, cfg, String(msg.body ?? ""), msg.id, Date.now(), { retry: attempt, adTpl });
      done++;
    } catch (err: any) {
      log("ai retry failed", phone, String(err?.stack ?? err));
      // Something broke: never leave the customer without an answer.
      await reply(phone, cfg.handoffMessage).catch(() => {});
      await handoff(m, cfg, "הבוט לא הצליח לענות (תקלה בחיבור ל-AI)", String(msg.body ?? "")).catch(() => {});
    }
  }));
  if ((rows ?? []).length) log("ai retries", (rows ?? []).length, "answered", done);
  return done;
}
