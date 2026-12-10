// Elyashop: weekly summary email for the store owner.
// Called by pg_cron (header x-push-key) every Sunday morning, or by a signed-in admin ("send me now").
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const h = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const money = (n: number) => "₪" + Math.round(n).toLocaleString("he-IL");
const MODELS = ["gemini-3.6-flash", "gemini-flash-lite-latest", "gemini-3.5-flash", "gemini-flash-latest", "gemini-3.7-flash", "gemini-3.5-flash-lite"];

async function gemini(prompt: string, schema: unknown) {
  const deadline = Date.now() + 60_000;
  for (let round = 0; round < 2; round++) {
    for (const m of MODELS) {
      if (Date.now() > deadline) return null;
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: "POST", signal: AbortSignal.timeout(30_000),
          headers: { "Content-Type": "application/json", "x-goog-api-key": env("GEMINI_API_KEY") },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 2048, responseMimeType: "application/json", responseSchema: schema } }),
        });
        if (!r.ok) continue;
        const j = await r.json();
        return JSON.parse((j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""));
      } catch { /* next */ }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const key = req.headers.get("x-push-key");
  if (key) {
    const { data: k } = await db.rpc("_push_secret", { p_name: "push_key" });
    if (!k || k !== key) return json({ error: "forbidden" }, 403);
  } else {
    const auth = req.headers.get("Authorization") ?? "";
    const anon = env("SUPABASE_ANON_KEY") || (Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string);
    const asUser = createClient(env("SUPABASE_URL"), anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: isAdmin } = await asUser.rpc("is_admin");
    if (isAdmin !== true) return json({ error: "רק מנהל החנות" }, 403);
  }

  const now = Date.now();
  const from = new Date(now - 7 * 864e5).toISOString();
  const prevFrom = new Date(now - 14 * 864e5).toISOString();

  const [{ data: msgs }, { data: convs }, { data: orders }, { data: prevOrders }] = await Promise.all([
    db.from("wa_messages").select("phone,direction,body,meta,created_at").gte("created_at", from).order("id").limit(3000),
    db.from("wa_conversations").select("phone,name,handoff_reason,contact_phone,cart_at,updated_at").gte("updated_at", from),
    db.from("orders").select("order_number,total,status,created_at").gte("created_at", from).not("order_number", "is", null),
    db.from("orders").select("total,status").gte("created_at", prevFrom).lt("created_at", from).not("order_number", "is", null),
  ]);
  const M = msgs ?? [];
  const isWeb = (p: string) => p.startsWith("web:");
  const inbound = M.filter((m: any) => m.direction === "in");
  const waChats = new Set(inbound.filter((m: any) => !isWeb(m.phone)).map((m: any) => m.phone)).size;
  const webChats = new Set(inbound.filter((m: any) => isWeb(m.phone)).map((m: any) => m.phone)).size;
  const botReplies = M.filter((m: any) => m.direction === "out_bot").length;
  const ownerReplies = M.filter((m: any) => m.direction === "out_owner").length;
  const carts = M.filter((m: any) => m.direction === "out_bot" && Array.isArray(m.meta?.cart) && m.meta.cart.length);
  const cartChats = new Set(carts.map((m: any) => m.phone)).size;
  const handoffs = (convs ?? []).filter((c: any) => c.handoff_reason);
  const phones = (convs ?? []).filter((c: any) => c.contact_phone).length;
  const live = (o: any[]) => (o ?? []).filter((x) => x.status !== "cancelled");
  const ord = live(orders ?? []), prev = live(prevOrders ?? []);
  const rev = ord.reduce((s, o) => s + Number(o.total || 0), 0), prevRev = prev.reduce((s, o) => s + Number(o.total || 0), 0);
  const trend = (a: number, b: number) => !b ? "" : a >= b ? ` <span style="color:#2E6B4A">▲ ${Math.round((a - b) / b * 100)}%</span>` : ` <span style="color:#B42318">▼ ${Math.round((b - a) / b * 100)}%</span>`;

  // What customers asked: let the AI group it.
  let ai: any = null;
  const sample = inbound.map((m: any) => String(m.body ?? "").slice(0, 200)).filter((t: string) => t && !t.startsWith("[")).slice(-250);
  if (sample.length >= 3) {
    const { data: faqRow } = await db.from("site_config").select("value").eq("key", "faq").maybeSingle();
    const faqQs = (faqRow?.value ?? []).map((f: any) => f.q).join(" | ");
    ai = await gemini(
      `אתה מנתח שיחות שירות של חנות אונליין ישראלית למתגים ומוצרי בית חכם (Elyashop). לפניך הודעות לקוחות מהשבוע האחרון (וואטסאפ וצ'אט באתר), וסיבות שבהן הבוט העביר שיחה לבעל החנות.
כתוב בעברית פשוטה וקצרה, לבעל החנות.
- topics: עד 6 נושאים שלקוחות שאלו הכי הרבה, עם הערכת כמות.
- stuck: עד 5 דברים שהבוט לא ידע או נתקע בהם (לפי סיבות ההעברה וההודעות).
- faq: עד 4 שאלות חדשות שכדאי להוסיף לשאלות הנפוצות באתר / למידע של הבוט — רק כאלה שלא מופיעות ברשימה הקיימת. לכל אחת הצעה מה לכתוב בתשובה, או "צריך את התשובה שלך" אם אין לך מידע.
- tip: המלצה אחת קצרה ומעשית לשבוע הבא.
שאלות נפוצות קיימות: ${faqQs || "(אין)"}
סיבות העברה: ${handoffs.map((c: any) => c.handoff_reason).join(" | ") || "(אין)"}
הודעות לקוחות:
${sample.join("\n")}`,
      {
        type: "OBJECT",
        properties: {
          topics: { type: "ARRAY", items: { type: "OBJECT", properties: { topic: { type: "STRING" }, count: { type: "INTEGER" } }, required: ["topic"] } },
          stuck: { type: "ARRAY", items: { type: "STRING" } },
          faq: { type: "ARRAY", items: { type: "OBJECT", properties: { q: { type: "STRING" }, a: { type: "STRING" } }, required: ["q", "a"] } },
          tip: { type: "STRING" },
        },
      },
    );
  }

  const stat = (label: string, value: string, sub = "") =>
    `<td style="padding:10px;background:#F6FBF8;border-radius:10px;text-align:center;width:33%"><div style="font-size:22px;font-weight:700;color:#1F4D35">${value}</div><div style="font-size:12.5px;color:#5B6A71">${label}${sub}</div></td>`;
  const list = (items: string[]) => items.length ? `<ul style="margin:6px 0 0;padding-inline-start:20px">${items.map((i) => `<li style="margin:4px 0">${i}</li>`).join("")}</ul>` : `<p style="color:#5B6A71;margin:6px 0 0">אין</p>`;
  const section = (title: string, body: string) => `<h3 style="margin:22px 0 4px;font-size:16px;color:#24323A">${title}</h3>${body}`;
  const d = (x: number) => new Date(x).toLocaleDateString("he-IL", { day: "numeric", month: "numeric", timeZone: "Asia/Jerusalem" });

  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;color:#24323A;max-width:600px">
<h2 style="color:#2E6B4A;margin:0 0 4px">📊 הסיכום השבועי של Elyashop</h2>
<p style="color:#5B6A71;margin:0 0 14px">${d(now - 7 * 864e5)}–${d(now)}</p>
<table style="width:100%;border-spacing:6px"><tr>
${stat("הזמנות", String(ord.length), trend(ord.length, prev.length))}${stat("מכירות", money(rev), trend(rev, prevRev))}${stat("ממוצע להזמנה", ord.length ? money(rev / ord.length) : "—")}
</tr><tr>
${stat("שיחות בוואטסאפ", String(waChats))}${stat("שיחות בצ'אט באתר", String(webChats))}${stat("סלים שהבוט מילא", String(cartChats))}
</tr></table>
<p style="color:#5B6A71;font-size:13.5px;margin:6px 6px 0">הבוט ענה ${botReplies} פעמים · אתה ענית ${ownerReplies} פעמים · הבוט העביר אליך ${handoffs.length} שיחות · ${phones} לקוחות השאירו טלפון</p>
${ai ? section("💬 על מה שאלו הכי הרבה", list((ai.topics ?? []).map((t: any) => `${h(t.topic)}${t.count ? ` <span style="color:#5B6A71">(~${t.count})</span>` : ""}`))) : ""}
${ai ? section("🤔 איפה הבוט נתקע", list((ai.stuck ?? []).map(h))) : section("🙋 שיחות שהועברו אליך", list(handoffs.slice(0, 8).map((c: any) => h(c.handoff_reason))))}
${ai && ai.faq?.length ? section("➕ כדאי להוסיף לשאלות הנפוצות", list(ai.faq.map((f: any) => `<b>${h(f.q)}</b><br><span style="color:#5B6A71">${h(f.a)}</span>`)) + `<p style="font-size:13px;color:#5B6A71">מוסיפים בניהול ← תוכן האתר ← שאלות נפוצות, או ב"מה עוד הבוט צריך לדעת". הבוט לומד מזה מיד.</p>`) : ""}
${ai?.tip ? section("💡 טיפ לשבוע הבא", `<p style="margin:6px 0 0">${h(ai.tip)}</p>`) : ""}
${!sample.length ? `<p style="color:#5B6A71;margin-top:18px">השבוע עוד לא היו שיחות עם לקוחות.</p>` : ""}
<p style="margin:24px 0 0"><a href="https://www.elyashop.net/inbox" style="background:#2E6B4A;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">לשיחות</a> &nbsp; <a href="https://www.elyashop.net/admin#orders" style="color:#2E6B4A">להזמנות</a></p>
</div>`;

  const subject = `📊 Elyashop השבוע: ${ord.length} הזמנות · ${waChats + webChats} שיחות`;
  const { error } = await db.rpc("_send_email", { p_subject: subject, p_html: html });
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true, orders: ord.length, chats: waChats + webChats, ai: !!ai });
});
