// Elyashop: reads a receipt (image or PDF) the owner uploaded to the private "receipts" bucket,
// and returns the date, vendor, total and items so the expenses form can fill itself.
// Store admins only. POST { path } -> { date, vendor, currency, total, total_ils, items: [{name, qty, price, list_price}] }
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const MODELS = ["gemini-3.6-flash", "gemini-flash-lite-latest", "gemini-3.5-flash", "gemini-3.7-flash", "gemini-flash-latest"];

const PROMPT = `זו קבלה או אישור הזמנה (לרוב מעלי אקספרס, או חשבונית פרסום מגוגל/מטא, או קבלה של דואר ישראל).
החזר JSON בלבד:
- date: תאריך התשלום בפורמט YYYY-MM-DD (אם לא ברור — מחרוזת ריקה)
- vendor: שם הספק/החנות (למשל "AliExpress" או שם החנות שם, "Google Ads", "Meta", "דואר ישראל")
- category: אחד מ: supplier (קניית סחורה), ads (פרסום), shipping (משלוחים/דואר), tools (תוכנה/שירותים), other
- currency: קוד המטבע של הסכום הסופי ששולם (ILS, USD, EUR...)
- total: הסכום הסופי ששולם בפועל, כולל משלוח ומיסים, אחרי הנחות (מספר)
- total_ils: אם מופיע גם סכום בשקלים — הסכום בשקלים; אחרת null
- items: רשימת הפריטים: name (שם קצר בעברית אם אפשר, למשל "מתג חכם לדוד"), qty (כמות), price (מחיר ליחידה ששולם בפועל, אחרי הנחות, במטבע הקבלה), list_price (מחיר ליחידה לפני הנחה/קופון, כפי שמופיע מחוק או כמחיר המקורי; אם אין הנחה — כמו price)
אל תמציא נתונים. אם משהו לא מופיע — השאר ריק או null.`;

function b64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return json({ error: "צריך להתחבר" }, 401);
  let anonKey = env("SUPABASE_ANON_KEY");
  if (!anonKey) { try { anonKey = Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string; } catch { /* ignore */ } }
  const asUser = createClient(env("SUPABASE_URL"), anonKey, {
    global: { headers: { Authorization: auth } }, auth: { persistSession: false },
  });
  const { data: isAdmin } = await asUser.rpc("is_admin");
  if (isAdmin !== true) return json({ error: "אין הרשאה" }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const path = String(body.path ?? "");
  if (!/^[\w\-\/\.]+$/.test(path) || path.includes("..")) return json({ error: "bad path" }, 400);

  const { data: file, error } = await admin.storage.from("receipts").download(path);
  if (error || !file) return json({ error: "הקבלה לא נמצאה" }, 404);
  if (file.size > 12_000_000) return json({ error: "הקובץ גדול מדי" }, 400);
  const mime = file.type || (path.endsWith(".pdf") ? "application/pdf" : "image/jpeg");
  const data = b64(new Uint8Array(await file.arrayBuffer()));

  const req2 = {
    contents: [{ role: "user", parts: [{ text: PROMPT }, { inlineData: { mimeType: mime, data } }] }],
    generationConfig: {
      temperature: 0, maxOutputTokens: 2048, responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          date: { type: "STRING" }, vendor: { type: "STRING" }, category: { type: "STRING" }, currency: { type: "STRING" },
          total: { type: "NUMBER" }, total_ils: { type: "NUMBER", nullable: true },
          items: { type: "ARRAY", items: { type: "OBJECT", properties: { name: { type: "STRING" }, qty: { type: "NUMBER" }, price: { type: "NUMBER" }, list_price: { type: "NUMBER", nullable: true } } } },
        },
        required: ["total"],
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
      const text = (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "");
      const out = JSON.parse(text);
      return json({ ...out, model });
    } catch (e) { last = String(e); }
  }
  console.log("[receipt-read] failed", last.slice(0, 200));
  return json({ error: "לא הצלחתי לקרוא את הקבלה. אפשר למלא את הפרטים ידנית." }, 502);
});
