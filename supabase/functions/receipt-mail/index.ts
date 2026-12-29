// Elyashop: signed PDF receipts by email (section 18ב: "מסמך ממוחשב", digitally signed, only to customers who agreed).
// Stays idle until receipt_email_ready() is true in the database.
// POST from the database (header x-push-key): { number }           -> after a receipt was issued
// POST from a signed-in admin: { action: "create_key" }            -> creates the store's signing key (once)
//                              { action: "preview" }                -> a signed sample PDF, base64
//                              { action: "send", number, consent } -> sends an existing receipt
import { Buffer } from "node:buffer";
import { createClient } from "npm:@supabase/supabase-js@2";
import { PDFDocument, rgb } from "npm:pdf-lib@1.17.1";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";
import bidiFactory from "npm:bidi-js@1.0.3";
import forge from "npm:node-forge@1.3.1";
import { pdflibAddPlaceholder } from "npm:@signpdf/placeholder-pdf-lib@3.2.4";
import { SignPdf } from "npm:@signpdf/signpdf@3.2.4";
import { P12Signer } from "npm:@signpdf/signer-p12@3.2.4";

const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const secret = async (name: string) => (await db.rpc("_receipt_secret", { p_name: name })).data as string | null;

const VIA: Record<string, string> = { sumit: "כרטיס אשראי", max: "כרטיס אשראי", card_phone: "כרטיס אשראי", bit: "ביט", paybox: "פייבוקס", transfer: "העברה בנקאית", cash: "מזומן" };
const money = (n: unknown) => "₪" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: string) => new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" });

const bidi = bidiFactory();
// PDF text is drawn left to right, so Hebrew lines are reordered for display first
const visual = (s: string) => bidi.getReorderedString(s, bidi.getEmbeddingLevels(s, "rtl"));

let fonts: Promise<Uint8Array[]> | null = null;
const loadFonts = () => fonts ??= Promise.all(["regular", "bold"].map(async (n) => {
  const r = await fetch(`https://www.elyashop.net/fonts/receipt-${n}.ttf`);
  if (!r.ok) throw new Error("טעינת הגופן נכשלה");
  return new Uint8Array(await r.arrayBuffer());
})).catch((e) => { fonts = null; throw e; });

export async function buildPdf(r: any, files: Uint8Array[], sample = false) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [reg, bold] = await Promise.all(files.map((f) => pdf.embedFont(f, { subset: false })));
  // the lines are already in display order; stop fontkit from reversing Hebrew a second time
  for (const f of [reg, bold]) {
    const k = (f as any).embedder.font, layout = k.layout.bind(k);
    k.layout = (t: string, feats?: any) => layout(t, feats, undefined, undefined, "ltr");
  }
  const known = new Set(reg.getCharacterSet());
  const clean = (s: unknown) => [...String(s ?? "").replace(/\s+/g, " ")].filter((c) => known.has(c.codePointAt(0)!)).join("");
  let page = pdf.addPage([595.28, 841.89]);
  const R = 545, L = 50, ink = rgb(0.14, 0.2, 0.23);
  let y = 790;
  const text = (s: unknown, o: { x?: number; size?: number; b?: boolean; left?: boolean; color?: any } = {}) => {
    const f = o.b ? bold : reg, size = o.size ?? 12, v = visual(clean(s));
    page.drawText(v, { x: o.left ? (o.x ?? L) : (o.x ?? R) - f.widthOfTextAtSize(v, size), y, size, font: f, color: o.color ?? ink });
  };
  const wrap = (s: string, width: number, size: number) => {
    const out: string[] = []; let line = "";
    for (const w of clean(s).split(" ")) {
      const t = line ? line + " " + w : w;
      if (line && reg.widthOfTextAtSize(t, size) > width) { out.push(line); line = w; } else line = t;
    }
    return [...out, line];
  };
  const rule = (w = 0.7) => page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: w, color: ink });
  const room = (h: number) => { if (y < h) { page = pdf.addPage([595.28, 841.89]); y = 790; } };

  text(r.issuer.name, { size: 18, b: true }); text(`קבלה ${r.number}`, { size: 20, b: true, left: true }); y -= 20;
  text("Elyashop"); text(`תאריך: ${day(r.issued_at)}`, { left: true }); y -= 16;
  text(`עוסק פטור ${r.issuer.businessId}`); text(sample ? "דוגמה, לא קבלה" : r.printed_at ? "העתק" : "מקור", { left: true, b: true }); y -= 16;
  if (r.issuer.address) text(r.issuer.address);
  text("מסמך ממוחשב", { left: true, b: true, size: 14 }); y -= 14; rule(1.5); y -= 28;
  text(`התקבל מאת: ${r.customer_name}`, { b: true }); y -= 17;
  if (r.customer_address) for (const l of wrap(`כתובת: ${r.customer_address}`, 480, 12)) { text(l); y -= 17; }
  text(`עבור: הזמנה ${r.order_number}`); y -= 32;
  text("פירוט", { b: true }); text("כמות", { b: true, x: 175 }); text("סכום", { b: true, left: true }); y -= 7; rule(); y -= 18;
  const row = (name: string, qty: string, sum: string) => {
    const lines = wrap(name, 340, 12); room(90 + lines.length * 16);
    text(qty, { x: 175 }); text(sum, { left: true });
    for (const l of lines) { text(l); y -= 16; }
    y -= 4;
  };
  for (const i of r.items ?? []) row(`${i.name}${i.option ? " · " + i.option : ""}`, String(i.qty), money(i.price * i.qty));
  if (Number(r.shipping)) row("משלוח", "1", money(r.shipping));
  if (Number(r.discount)) row("הנחה", "", "-" + money(r.discount));
  y += 8; rule(); y -= 22;
  text('סה"כ התקבל', { size: 15, b: true }); text(money(r.amount), { size: 15, b: true, left: true }); y -= 30;
  text(`אמצעי תשלום: ${VIA[r.via] ?? r.via}`); y -= 40;
  text("המסמך חתום בחתימה אלקטרונית. החתימה מאפשרת לזהות כל שינוי בקובץ.", { size: 10 });
  pdf.setTitle(sample ? "דוגמה" : `קבלה ${r.number}`); pdf.setAuthor(r.issuer.name); pdf.setCreator("Elyashop");
  return pdf;
}

export async function makeKey(businessId: string) {
  // WebCrypto makes the key quickly; forge only wraps it in a certificate
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const pem = (label: string, b: ArrayBuffer) => `-----BEGIN ${label}-----\n${Buffer.from(b).toString("base64").replace(/(.{64})/g, "$1\n").trimEnd()}\n-----END ${label}-----`;
  const priv = forge.pki.privateKeyFromPem(pem("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(pem("PUBLIC KEY", await crypto.subtle.exportKey("spki", pair.publicKey)));
  cert.serialNumber = "01" + forge.util.bytesToHex(forge.random.getBytesSync(8));
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 864e5);
  // Latin letters only: Hebrew in the certificate name breaks verification in some PDF readers. The Hebrew name is on the receipt itself.
  const attrs = [{ name: "commonName", value: `Elyashop ${businessId}` }, { name: "organizationName", value: "Elyashop" }, { type: "2.5.4.5", value: businessId }] as any;
  cert.setSubject(attrs); cert.setIssuer(attrs);
  cert.setExtensions([{ name: "basicConstraints", cA: false }, { name: "keyUsage", digitalSignature: true, nonRepudiation: true, critical: true }]);
  cert.sign(priv, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(priv, [cert], "elyashop", { algorithm: "aes256", count: 2048 });
  return forge.util.encode64(forge.asn1.toDer(p12).getBytes());
}

export async function sign(pdf: any, p12: string) {
  pdflibAddPlaceholder({ pdfDoc: pdf, reason: "Receipt", contactInfo: "elyashop.service@gmail.com", name: "Elyashop", location: "Israel", signatureLength: 8192 });
  const bytes = await pdf.save({ useObjectStreams: false });
  return await new SignPdf().sign(Buffer.from(bytes), new P12Signer(Buffer.from(p12, "base64"), { passphrase: "elyashop" }));
}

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

if (import.meta.main) Deno.serve(async (req) => {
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
