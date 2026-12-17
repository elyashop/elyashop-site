// Elyashop: the owner pastes a customer's WhatsApp reply (text or screenshot) for a contact in the
// follow-up list, and gets back a suggested answer in his tone, a suggested stage and a one-line note.
// Store admins only. POST { phone, text?, image?: { data: base64, mime } }
//   -> { customer_said, reply, stage, note, model }
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const MODELS = ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-flash-latest", "gemini-flash-lite-latest"];
const STAGES = ["urgent", "hot", "one", "wait", "done", "skip"];

const RULES = `אתה עוזר לאליסף, בעל החנות Elyashop (elyashop.net) שמוכרת מתגים חכמים ומוצרי בית חכם, לענות ללקוחות בוואטסאפ.
כתוב תשובה אחת, בעברית, בשמו של אליסף, בטון אישי וטבעי של בן אדם — לא של בוט ולא של שירות לקוחות:
- קצר: 1–4 משפטים. בלי כותרות, בלי רשימות ארוכות, לכל היותר אימוג'י אחד.
- לא לפתוח ב"היי, כאן אליסף מ-Elyashop" — השיחה כבר פתוחה והלקוח יודע מי כותב.
- לענות בדיוק על מה שהלקוח כתב, ולקדם צעד אחד קדימה (שאלה אחת ברורה, או הצעה).
- התמיכה וההתקנה רק בוואטסאפ. אסור להבטיח שיחת טלפון, הגעה הביתה או התקנה.
- אין תשלום במזומן. תשלום דרך האתר.
- מחירים ומלאי: רק לפי רשימת המוצרים שלמטה. אל תמציא מחיר, מוצר או הנחה. מה שלא במלאי — אפשר להזמין במיוחד, מגיע תוך 2–3 שבועות.
- זמן אספקה למוצר במלאי: 3–7 ימי עסקים.
- אם הלקוח לא מעוניין או ביקש שלא יפנו אליו — תודה קצרה ומכבדת, בלי לשכנע.
- אם הלקוח אמר שזה בהמתנה — לענות בקצרה ולהשאיר דלת פתוחה, בלי לחץ.
בחר גם stage — לאן להעביר את הלקוח במעקב:
urgent = יש בעיה פתוחה שצריך לטפל בה (תקלה, תשלום, תלונה); hot = מעוניין ומתקדם עכשיו; one = עוד הודעה אחת ואם אין תשובה לעזוב;
wait = אמר שבהמתנה / יחזור בעצמו; done = נסגר (קנה, קיבל, טופל); skip = לא מעוניין / ביקש לא לפנות.
note = משפט קצר אחד: מה הלקוח אמר ומה הצעד הבא.
customer_said = מה הלקוח כתב (אם קיבלת צילום מסך — רק ההודעות האחרונות של הלקוח, מילה במילה).`;

function b64ok(s: string) { return /^[A-Za-z0-9+/=\s]+$/.test(s); }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return json({ error: "צריך להתחבר" }, 401);
  let anonKey = env("SUPABASE_ANON_KEY");
  if (!anonKey) { try { anonKey = Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string; } catch { /* ignore */ } }
  const asUser = createClient(env("SUPABASE_URL"), anonKey, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: isAdmin } = await asUser.rpc("is_admin");
  if (isAdmin !== true) return json({ error: "אין הרשאה" }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const phone = String(body.phone ?? "");
  if (!/^972\d{8,9}$/.test(phone)) return json({ error: "מספר לא תקין" }, 400);
  const text = String(body.text ?? "").slice(0, 4000).trim();
  const img = body.image && typeof body.image.data === "string" && b64ok(body.image.data) && body.image.data.length < 7_000_000 ? body.image : null;
  if (!text && !img) return json({ error: "צריך להדביק את מה שהלקוח כתב או לצרף צילום מסך" }, 400);

  const { data: c } = await admin.from("contacts").select("name,status,consent,topics,notes,followup_stage,followup_note,followup_msg,followup_sent_at,purchases,last_contact").eq("phone", phone).maybeSingle();
  if (!c) return json({ error: "איש הקשר לא נמצא" }, 404);
  const [{ data: prods }, { data: vars }] = await Promise.all([
    admin.from("products").select("id,name,active").eq("active", true),
    admin.from("product_variants").select("product_id,option,price,stock,active").eq("active", true),
  ]);
  const names: Record<string, string> = Object.fromEntries((prods ?? []).map((p: any) => [p.id, p.name]));
  const catalog = (vars ?? []).filter((v: any) => names[v.product_id])
    .map((v: any) => `- ${names[v.product_id]}${v.option && v.option !== "דגם סטנדרטי" ? " · " + v.option : ""}: ₪${Number(v.price)} · ${Number(v.stock) > 0 ? `במלאי ${v.stock}` : "לא במלאי (הזמנה מיוחדת)"} · https://www.elyashop.net/products/${v.product_id}/`)
    .join("\n");
  const purchases = (c.purchases ?? []).map((p: any) => `${p.date} ${p.item}${p.price ? " ₪" + p.price : ""}`).join("; ");
  const ctx = `מה ידוע על הלקוח:
שם: ${c.name || "לא ידוע"} · ${c.status === "buyer" ? "קנה בעבר" : "מתעניין, עוד לא קנה"}${c.consent === "optout" ? " · ביקש לא לפנות אליו!" : ""}
שאל בעבר על: ${c.topics || "-"}
${purchases ? "רכישות: " + purchases + "\n" : ""}${c.notes ? "הערות של אליסף: " + c.notes + "\n" : ""}סיכום השיחה עד עכשיו: ${c.followup_note || "-"}
${c.followup_msg ? `ההודעה האחרונה שאליסף שלח לו${c.followup_sent_at ? "" : " (אולי עוד לא נשלחה)"}:\n${c.followup_msg}\n` : ""}
מוצרים באתר (מחיר ומלאי עדכניים):
${catalog || "-"}

${text ? "מה הלקוח כתב עכשיו:\n" + text : "מה הלקוח כתב עכשיו: בצילום המסך המצורף (ההודעות האחרונות למטה)."}`;

  const parts: any[] = [{ text: RULES + "\n\n" + ctx }];
  if (img) parts.push({ inlineData: { mimeType: String(img.mime || "image/jpeg"), data: img.data } });
  const req2 = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0.4, maxOutputTokens: 1024, responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: { customer_said: { type: "STRING" }, reply: { type: "STRING" }, stage: { type: "STRING", enum: STAGES }, note: { type: "STRING" } },
        required: ["reply", "stage", "note"],
      },
    },
  };
  let last = "";
  for (const model of MODELS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST", signal: AbortSignal.timeout(40_000),
        headers: { "Content-Type": "application/json", "x-goog-api-key": env("GEMINI_API_KEY") },
        body: JSON.stringify(req2),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { last = j?.error?.message ?? `HTTP ${r.status}`; continue; }
      const raw = (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "");
      const out = JSON.parse(raw);
      if (!STAGES.includes(out.stage)) out.stage = c.followup_stage || "one";
      return json({ customer_said: String(out.customer_said ?? text).slice(0, 2000), reply: String(out.reply ?? "").slice(0, 2000), stage: out.stage, note: String(out.note ?? "").slice(0, 300), model });
    } catch (e) { last = String(e); }
  }
  console.log("[followup-reply] failed", last.slice(0, 200));
  return json({ error: "לא הצלחתי להציע תשובה עכשיו. נסה שוב בעוד רגע." }, 502);
});
