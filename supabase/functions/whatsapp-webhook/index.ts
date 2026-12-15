// Elyashop WhatsApp AI bot — Meta Cloud API webhook.
// Secrets (Supabase → Edge Functions → Secrets): WA_ACCESS_TOKEN, WA_PHONE_NUMBER_ID, WA_APP_SECRET, GEMINI_API_KEY
// Optional: WA_GRAPH_VERSION (default v23.0). The webhook verify token lives in vault as "wa_verify_token".
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  buildSystemPrompt, callGemini, DEFAULT_CONFIG, digits, hmacHex, isPhoneId, isShabbat, parseModelJson, parseWebhook, safeEqual,
  toGeminiContents, verifySignatureInput, type BotConfig, type Echo, type Event, type HistoryRow, type Incoming,
} from "./logic.ts";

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
          await db.from("wa_messages").update({ meta: { status: "failed", send_error: s.errors?.[0] ?? true } }).eq("wa_message_id", s.id);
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

  const [{ data: conv }, cfg] = await Promise.all([
    db.from("wa_conversations").select("*").eq("phone", m.waId).maybeSingle(),
    loadConfig(),
  ]);
  await db.from("wa_conversations").upsert({ phone: m.waId, name: m.name || conv?.name || null, last_customer_at: now, updated_at: now }, { onConflict: "phone" });

  if (m.type === "reaction") return; // a 👍 on a message needs no answer

  const bodyForLog = m.text || (m.type === "audio" ? "[הודעה קולית]" : m.type === "image" ? "[תמונה]" : `[${m.type}]`);
  const { data: inserted, error } = await db.from("wa_messages")
    .insert({ phone: m.waId, direction: "in", body: bodyForLog, wa_message_id: m.messageId, meta: { type: m.type } })
    .select("id").single();
  if (error || !inserted) { if (error?.code !== "23505") log("insert failed", JSON.stringify(error)); return; } // 23505 = Meta retried a message we already have

  if (!cfg.enabled) return;
  // מצב בדיקה: כשיש רשימת מספרי בדיקה, הבוט עונה רק להם. כל השאר נשמרים במערכת ובעל החנות עונה בעצמו.
  const testPhones = (cfg.testPhones ?? []).map((x) => digits(String(x)));
  if (testPhones.length && !testPhones.includes(m.waId)) { log("test mode: not answering", m.waId); return; }

  if (conv?.mode === "human") {
    if (conv.human_until && new Date(conv.human_until) > new Date()) return; // owner is handling this chat
    await db.from("wa_conversations").update({ mode: "bot", human_until: null, handoff_reason: null }).eq("phone", m.waId);
  }
  if (cfg.pauseOnShabbat && isShabbat(new Date())) return;

  // People often send several short messages in a row: wait a moment, and answer only the last one.
  // Meanwhile show "read" + "typing…" right away (not awaited here, so it doesn't delay the answer).
  const typing = markReadAndType(m.messageId).catch(() => {});
  await sleep(1500);
  const { data: latest } = await db.from("wa_messages").select("id").eq("phone", m.waId).eq("direction", "in")
    .order("id", { ascending: false }).limit(1).single();
  if (latest && latest.id !== inserted.id) { await typing; return; }

  // Load everything the answer needs in one go (this used to run one after the other).
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const [capRes, settingsRes, productsRes, ordersRes, historyRes] = await Promise.all([
    db.from("wa_messages").select("id", { count: "exact", head: true }).eq("direction", "out_bot").gte("created_at", monthStart.toISOString()),
    db.from("site_config").select("key,value").in("key", ["settings", "faq", "policies"]),
    db.from("products").select("id,name,description,features,specs,sort_order,product_variants(option,price,compare_at_price,active,sort_order)").eq("active", true).order("sort_order"),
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
  const history = ((historyRes.data ?? []) as HistoryRow[]).reverse();
  const contents: any[] = toGeminiContents(history);

  // Voice notes and photos: hand the media itself to the model.
  if (m.mediaId && (m.type === "audio" || m.type === "image") && contents.length) {
    const media = await downloadMedia(m.mediaId);
    if (media) contents[contents.length - 1].parts.push({ inlineData: { mimeType: (m.mimeType || media.mime).split(";")[0], data: media.b64 } });
  }

  log("asking AI", m.messageId, "history", contents.length, "after", Date.now() - t0, "ms");
  const ai = await askGemini(cfg, system, contents);
  log("AI answered", !!ai, ai?.handoff ?? "");
  if (!ai || !ai.reply) {
    await reply(m.waId, cfg.handoffMessage);
    await handoff(m, cfg, "הבוט לא הצליח לענות (תקלה בחיבור ל-AI)", bodyForLog);
    await typing;
    return;
  }
  if (ai.transcript && !m.text) {
    await db.from("wa_messages").update({ body: `${bodyForLog} ${ai.transcript}` }).eq("id", inserted.id);
  }
  await reply(m.waId, ai.reply);
  log("answered in", Date.now() - t0, "ms");
  if (ai.handoff) await handoff(m, cfg, ai.reason || "הבוט ביקש עזרה", ai.transcript || bodyForLog);
  await typing; // let the "typing…" call finish before the function ends (it is never waited on before answering)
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
        properties: { reply: { type: "STRING" }, handoff: { type: "BOOLEAN" }, reason: { type: "STRING" }, transcript: { type: "STRING" } },
        required: ["reply", "handoff"],
      },
    },
  }, { deadlineMs: 60_000, log });
  if (!r.ok) { log("gemini gave up", r.error.slice(0, 200)); return null; }
  const text = (r.json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
  const parsed = parseModelJson(text);
  if (!parsed) log("gemini bad json", r.model, text.slice(0, 300));
  return parsed;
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

async function reply(waId: string, text: string) {
  const j = await graph(`${env("WA_PHONE_NUMBER_ID")}/messages`, {
    messaging_product: "whatsapp",
    ...(isPhoneId(waId) ? { to: waId } : { recipient: waId }),
    type: "text", text: { body: text.slice(0, 4000), preview_url: true },
  });
  const wamid = j?.messages?.[0]?.id ?? null;
  log("sent reply", waId, wamid ? "ok" : "failed");
  await db.from("wa_messages").insert({ phone: waId, direction: "out_bot", body: text, wa_message_id: wamid, meta: wamid ? {} : { send_error: j?.error ?? true } });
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
