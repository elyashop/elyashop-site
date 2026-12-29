// Elyashop: signed PDF receipts by email (section 18ב: "מסמך ממוחשב", digitally signed, only to customers who agreed).
// Stays idle until receipt_email_ready() is true in the database.
// POST from the database (header x-push-key): { number }           -> after a receipt was issued
// POST from a signed-in admin: { action: "create_key" }            -> creates the store's signing key (once)
//                              { action: "preview" }                -> a signed sample PDF, base64
//                              { action: "send", number, consent } -> sends an existing receipt
import { Buffer } from "node:buffer";
import { buildPdf, loadFonts } from "./pdf.ts";
import { makeKey, sign } from "./sign.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const secret = async (name: string) => (await db.rpc("_receipt_secret", { p_name: name })).data as string | null;

async function isAdmin(req: Request) {
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const anon = env("SUPABASE_ANON_KEY") || Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string;
  const asUser = createClient(env("SUPABASE_URL"), anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  return (await asUser.rpc("is_admin")).data === true;
}
async function config(key: string) {
  return ((await db.from("site_config").select("value").eq("key", key).maybeSingle()).data?.value ?? {}) as Record<string, any>;
}

async function send(number: number) {
  // the database checks everything: switched on, letter sent, key exists, customer agreed, allowed payment method, not sent yet
  const { data: ok, error } = await db.rpc("receipt_mail_check", { p_number: number });
  if (error) throw new Error(error.message);
  const { data: r } = await db.from("receipts").select("*").eq("number", number).single();
  const p12 = await secret("receipt_sign_p12"), apiKey = await secret("resend_api_key");
  if (!p12 || !apiKey) throw new Error("חסר מפתח חתימה או מפתח מייל");
  const file = await sign(await buildPdf(r, await loadFonts()), p12);
  const path = `${number}.pdf`;
  const up = await db.storage.from("customer-receipts").upload(path, file, { contentType: "application/pdf", upsert: true });
  if (up.error) throw new Error("שמירת הקבלה נכשלה: " + up.error.message);
  const s = await config("settings");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json", "Idempotency-Key": `receipt-${number}` },
    body: JSON.stringify({
      from: s.mailFrom || "Elyashop <orders@elyashop.net>", to: [ok.email], reply_to: s.email || "elyashop.service@gmail.com",
      subject: `קבלה ${number} · הזמנה ${r.order_number}`,
      html: `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;color:#24323A"><p>שלום,</p><p>מצורפת קבלה ${number} על הזמנה ${r.order_number} ב-Elyashop.</p><p>הקובץ הוא מסמך ממוחשב וחתום אלקטרונית.</p></div>`,
      attachments: [{ filename: `receipt-${number}.pdf`, content: Buffer.from(file).toString("base64") }],
    }),
  });
  if (!res.ok) { console.log("[receipt-mail] resend", res.status, (await res.text()).slice(0, 300)); throw new Error("שליחת המייל נכשלה"); }
  const m = await db.rpc("receipt_mailed", { p_number: number, p_email: ok.email, p_path: path });
  if (m.error) throw new Error("המייל נשלח אבל לא נרשם: " + m.error.message);
  return { ok: true, email: ok.email };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  try {
    const b = await req.json();
    const key = req.headers.get("x-push-key");
    if (key) {
      if (key !== await secret("push_key")) return json({ error: "forbidden" }, 403);
      return json(await send(Number(b.number)));
    }
    if (!(await isAdmin(req))) return json({ error: "רק מנהל החנות" }, 403);
    if (b.action === "create_key" || b.action === "preview") {
      const p = await config("receipts_private");
      if (!p.issuerName || !p.businessId) return json({ error: "קודם ממלאים ושומרים שם ומספר עוסק" }, 400);
      if (b.action === "create_key") {
        const { error } = await db.rpc("_receipt_key_set", { p_p12: await makeKey(p.businessId) });
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }
      const p12 = await secret("receipt_sign_p12");
      if (!p12) return json({ error: "קודם יוצרים חתימה דיגיטלית" }, 400);
      const sample = { number: 0, issued_at: new Date().toISOString(), order_number: "E0000", customer_name: "ישראל ישראלי", customer_address: "הרצל 1, תל אביב", via: "transfer", amount: 257, shipping: 5, discount: 28, items: [{ name: "מתג תאורה חכם", option: "לבן, 2 לחצנים", qty: 2, price: 140 }], issuer: { name: p.issuerName, businessId: p.businessId, address: p.address } };
      return json({ ok: true, pdf: Buffer.from(await sign(await buildPdf(sample, await loadFonts(), true), p12)).toString("base64") });
    }
    if (b.action === "send") {
      if (b.consent === true) {
        const { error } = await db.rpc("receipt_consent_admin", { p_number: Number(b.number) });
        if (error) return json({ error: error.message }, 400);
      }
      return json(await send(Number(b.number)));
    }
    return json({ error: "unknown action" }, 400);
  } catch (err) {
    console.log("[receipt-mail] error", String(err));
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});
