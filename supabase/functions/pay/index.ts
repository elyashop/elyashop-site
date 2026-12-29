// Elyashop card payments through SUMIT (clearing by Upay).
// POST { action: "start",  order }               -> opens a SUMIT payment page for the order, returns { url }
// POST { action: "verify", order, payment_id }   -> asks SUMIT whether the payment is real and marks the order paid
// POST { action: "link",   order } (store admin)  -> payment link for an order, to send the customer by WhatsApp
// POST { action: "receipt", order, via } (admin)   -> SUMIT receipt for a payment received outside the site (Bit, PayBox, cash...)
// POST { action: "manual", mode, customer, lines, custom, shipping, via } (admin) -> new order from the panel, then a link or a receipt
// From the day the store's own receipts are switched on (own_receipts_active in the DB), receipts are issued by issue_receipt and not by SUMIT.
// The amount always comes from the order in the database, never from the browser.
// Secrets (Supabase > Edge Functions > Secrets): SUMIT_COMPANY_ID, SUMIT_API_KEY. Optional: SUMIT_DOCUMENT_TYPE.
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const API = "https://api.sumit.co.il";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const fail = (msg: string, status = 400) => json({ error: msg }, status);

// SUMIT answers in PascalCase and nests things in Data. Find a key anywhere, ignoring case.
function pick(obj: any, key: string, depth = 0): any {
  if (!obj || typeof obj !== "object" || depth > 5) return undefined;
  for (const [k, v] of Object.entries(obj)) if (k.toLowerCase() === key.toLowerCase()) return v;
  for (const v of Object.values(obj)) { const r = pick(v, key, depth + 1); if (r !== undefined) return r; }
  return undefined;
}

async function sumit(path: string, body: Record<string, unknown>) {
  const companyId = Number(env("SUMIT_COMPANY_ID")), apiKey = env("SUMIT_API_KEY");
  if (!companyId || !apiKey) throw new Error("התשלום באשראי עוד לא הוגדר");
  const res = await fetch(API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Credentials: { CompanyID: companyId, APIKey: apiKey }, ...body }),
  });
  const out = await res.json().catch(() => ({}));
  const status = pick(out, "Status");
  if (!res.ok || (status !== undefined && Number(status) !== 0)) {
    console.log("[pay] sumit error", path, res.status, JSON.stringify(out).slice(0, 500));
    throw new Error(pick(out, "UserErrorMessage") || "שירות התשלום לא זמין כרגע");
  }
  return out;
}

async function settings() {
  const { data } = await db.from("site_config").select("value").eq("key", "settings").maybeSingle();
  return (data?.value ?? {}) as Record<string, any>;
}
async function loadOrder(orderNumber: string) {
  if (!/^E\d{3,9}$/.test(orderNumber)) return null;
  const { data } = await db.from("orders").select("*").eq("order_number", orderNumber).maybeSingle();
  return data;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

async function isAdmin(req: Request) {
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  let anonKey = env("SUPABASE_ANON_KEY");
  if (!anonKey) { try { anonKey = Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string; } catch { /* ignore */ } }
  const asUser = createClient(env("SUPABASE_URL"), anonKey, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data } = await asUser.rpc("is_admin");
  return data === true;
}

type Line = { Item: { Name: string }; Quantity: number; UnitPrice: number };
function itemsFor(o: any): Line[] {
  const total = round2(Number(o.total));
  if ((Number(o.discount) || 0) > 0) return [{ Item: { Name: `הזמנה ${o.order_number} (כולל הנחה ומשלוח)` }, Quantity: 1, UnitPrice: total }];
  const items: Line[] = (o.items as any[]).map((i) => ({ Item: { Name: i.option ? `${i.name} · ${i.option}` : i.name }, Quantity: Number(i.qty), UnitPrice: round2(Number(i.price)) }));
  if (Number(o.shipping) > 0) items.push({ Item: { Name: "משלוח" }, Quantity: 1, UnitPrice: round2(Number(o.shipping)) });
  const sum = round2(items.reduce((a, i) => a + i.Quantity * i.UnitPrice, 0));
  return sum === total ? items : [{ Item: { Name: `הזמנה ${o.order_number}` }, Quantity: 1, UnitPrice: total }];
}

const VIA: Record<string, { label: string; payment: (amount: number) => Record<string, unknown> }> = {
  bit: { label: "ביט", payment: (a) => ({ Amount: a, Type: 6, Details_Digital: { Type: "Bit" } }) },
  paybox: { label: "פייבוקס", payment: (a) => ({ Amount: a, Type: 6, Details_Digital: { Type: "PayBox" } }) },
  cash: { label: "מזומן", payment: (a) => ({ Amount: a, Type: 2, Details_Cash: {} }) },
  transfer: { label: "העברה בנקאית", payment: (a) => ({ Amount: a, Type: 3, Details_BankTransfer: {} }) },
  card_phone: { label: "אשראי בטלפון", payment: (a) => ({ Amount: a, Type: 1, Details_General: {} }) },
};

async function ownActive() {
  const { data, error } = await db.rpc("own_receipts_active");
  if (error) throw new Error("בדיקת הגדרות הקבלות נכשלה: " + error.message);
  return data === true;
}
async function ownReceipt(orderNumber: string, via: string) {
  const { data, error } = await db.rpc("issue_receipt", { p_order: orderNumber, p_via: via });
  if (error) throw new Error(error.message);
  return { ok: true, own: true, order: orderNumber, document_number: data.number, url: `receipt?n=${data.number}` };
}

async function receipt(orderNumber: string, via: string) {
  if (await ownActive()) {
    const paid = await loadOrder(orderNumber);
    if (!paid) return fail("ההזמנה לא נמצאה", 404);
    if (via === "sumit" && !paid.payment_id) return fail("לא נמצא תשלום באשראי להזמנה הזו");
    return json(await ownReceipt(orderNumber, via));
  }
  const v = VIA[via];
  if (!v) return fail("אמצעי תשלום לא מוכר");
  const o = await loadOrder(orderNumber);
  if (!o) return fail("ההזמנה לא נמצאה", 404);
  if (o.payment_status === "paid") return fail("ההזמנה כבר סומנה כשולמה");
  const total = round2(Number(o.total));
  const out = await sumit("/accounting/documents/create/", {
    Details: {
      Type: Number(env("SUMIT_RECEIPT_TYPE") || 2), // 2 = קבלה (עוסק פטור)
      Customer: { Name: o.customer_name, Phone: o.phone || undefined, EmailAddress: o.email || undefined, SearchMode: 0 },
      SendByEmail: o.email ? { EmailAddress: o.email, Original: true } : undefined,
      Language: 0, Currency: "ILS",
      Description: `הזמנה ${o.order_number}`, ExternalReference: o.order_number,
    },
    Items: itemsFor(o),
    Payments: [v.payment(total)],
    VATIncluded: true,
  });
  const info = {
    via, document_id: pick(out, "DocumentID") ?? null, document_number: pick(out, "DocumentNumber") ?? null,
    receipt_url: pick(out, "DocumentDownloadURL") ?? null, by: "admin",
  };
  const { error } = await db.from("orders").update({
    payment_status: "paid", paid_at: new Date().toISOString(), payment_info: info,
    ...(["new", "confirmed"].includes(o.status) ? { status: "paid" } : {}),
  }).eq("id", o.id);
  if (error) throw new Error("הקבלה הופקה אבל ההזמנה לא עודכנה: " + error.message);
  return json({ ok: true, order: o.order_number, document_number: info.document_number, url: info.receipt_url });
}

async function manual(body: any) {
  const c = body.customer ?? {};
  const name = String(c.name ?? "").trim().slice(0, 100), phone = String(c.phone ?? "").replace(/[^\d+]/g, "").slice(0, 20);
  const email = String(c.email ?? "").trim().slice(0, 200) || null;
  if (!name) return fail("חסר שם לקוח");
  const lines = Array.isArray(body.lines) ? body.lines : [];
  const ids = lines.map((l: any) => String(l.variant_id)).filter(Boolean);
  const items: any[] = [];
  if (ids.length) {
    const { data, error } = await db.from("product_variants").select("id,option,price,sku,products(name)").in("id", ids);
    if (error) throw new Error(error.message);
    for (const l of lines) {
      const v = (data ?? []).find((x: any) => x.id === l.variant_id);
      const qty = Math.max(1, Math.min(99, parseInt(l.qty, 10) || 1));
      if (v) items.push({ variant_id: v.id, sku: v.sku, name: (v as any).products?.name ?? "", option: v.option, qty, price: Number(v.price) });
    }
  }
  for (const x of Array.isArray(body.custom) ? body.custom : []) {
    const price = round2(Number(x.price)), qty = Math.max(1, Math.min(99, parseInt(x.qty, 10) || 1));
    const nm = String(x.name ?? "").trim().slice(0, 120);
    if (nm && price > 0) items.push({ name: nm, option: "", qty, price });
  }
  if (!items.length) return fail("לא נבחרו מוצרים");
  const shipping = Math.max(0, round2(Number(body.shipping) || 0));
  const itemsTotal = round2(items.reduce((a, i) => a + i.qty * i.price, 0));
  const { data: ins, error } = await db.from("orders").insert({
    customer_name: name, phone, email, delivery: "pickup", address: "הזמנה ידנית מהפאנל",
    notes: String(body.notes ?? "").slice(0, 500) || null, items, items_total: itemsTotal, discount: 0,
    shipping, total: round2(itemsTotal + shipping), status: "new",
  }).select("id").single();
  if (error) throw new Error("יצירת ההזמנה נכשלה: " + error.message);
  const orderNumber = "E" + (1000 + Number(ins.id));
  await db.from("orders").update({ order_number: orderNumber }).eq("id", ins.id);
  if (body.mode === "receipt") return await receipt(orderNumber, String(body.via ?? ""));
  const res = await start(orderNumber, true);
  const out = await res.json();
  return json({ ...out, order: orderNumber, total: round2(itemsTotal + shipping) }, res.status);
}

async function start(orderNumber: string, admin = false) {
  const s = await settings();
  if (!s.cardPayments && !admin) return fail("תשלום באשראי באתר עוד לא פעיל. ניצור איתך קשר לתשלום.");
  const o = await loadOrder(orderNumber);
  if (!o) return fail("ההזמנה לא נמצאה", 404);
  if (o.payment_status === "paid") return fail("ההזמנה כבר שולמה");
  if (o.status === "cancelled") return fail("ההזמנה בוטלה");
  if (!admin && Date.now() - new Date(o.created_at).getTime() > 3 * 24 * 3600e3) return fail("עבר זמן רב מדי מההזמנה. כתבו לנו בוואטסאפ.");

  const items = itemsFor(o);

  const site = String(s.siteUrl || "https://www.elyashop.net").replace(/\/$/, "");
  const back = `${site}/paid?o=${encodeURIComponent(o.order_number)}`;
  const body: Record<string, unknown> = {
    Customer: {
      Name: o.customer_name, Phone: o.phone, EmailAddress: o.email || undefined,
      City: o.delivery === "pickup" ? undefined : o.city || undefined,
      Address: o.delivery === "pickup" ? undefined : o.street || undefined,
    },
    Items: items,
    VATIncluded: true,
    ExternalIdentifier: o.order_number,
    RedirectURL: back,
    CancelRedirectURL: back + "&cancel=1",
    MaximumPayments: Math.max(1, Math.min(12, Number(s.maxPayments) || 1)),
    ExpirationHours: admin ? 72 : 24,
    SendUpdateByEmailAddress: o.email || undefined,
  };
  if (env("SUMIT_DOCUMENT_TYPE")) body.DocumentType = Number(env("SUMIT_DOCUMENT_TYPE"));

  const out = await sumit("/billing/payments/beginredirect/", body);
  const url = pick(out, "RedirectURL");
  if (!url) throw new Error("לא התקבל דף תשלום");
  await db.from("orders").update({ payment_method: "card", payment_status: "pending" }).eq("id", o.id).neq("payment_status", "paid");
  return json({ url });
}

async function verify(orderNumber: string, paymentId: string) {
  const o = await loadOrder(orderNumber);
  if (!o) return fail("ההזמנה לא נמצאה", 404);
  if (o.payment_status === "paid") return json({ paid: true, order: o.order_number, total: o.total });
  if (!/^\d{1,20}$/.test(paymentId)) return json({ paid: false });

  const out = await sumit("/billing/payments/get/", { PaymentID: Number(paymentId) });
  const valid = pick(out, "ValidPayment") === true;
  const amount = round2(Number(pick(out, "Amount")));
  const ext = pick(out, "ExternalIdentifier");
  const okOrder = !ext || String(ext) === o.order_number;
  const okAmount = Math.abs(amount - round2(Number(o.total))) < 0.01;
  if (!valid || !okOrder || !okAmount) {
    console.log("[pay] not accepted", o.order_number, { valid, amount, ext });
    return json({ paid: false });
  }
  const own = await ownActive().catch(() => false);
  const info = {
    via: "sumit", ...(own ? { no_receipt: true } : {}), amount, payments: pick(out, "Payments_Count") ?? pick(out, "NumberOfPayments") ?? null,
    document_id: pick(out, "DocumentID") ?? null, last4: pick(out, "CreditCard_LastDigits") ?? null,
  };
  const { data: marked, error } = await db.from("orders").update({
    payment_method: "card", payment_status: "paid", payment_id: paymentId, paid_at: new Date().toISOString(), payment_info: info,
    ...(["new", "confirmed"].includes(o.status) ? { status: "paid" } : {}),
  }).eq("id", o.id).neq("payment_status", "paid").select("id");
  if (error) { console.log("[pay] update failed", error.message); throw new Error("התשלום התקבל אבל לא נשמר. נבדוק ונחזור אליך."); }
  // the payment is already saved; if the receipt fails, the panel shows "no receipt" with a button to issue it
  if (own && marked?.length) {
    try { await ownReceipt(o.order_number, "sumit"); } catch (err) { console.log("[pay] own receipt failed", o.order_number, String(err)); }
  }
  return json({ paid: true, order: o.order_number, total: o.total, own_receipt: own });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("method not allowed", 405);
  let body: any;
  try { body = await req.json(); } catch { return fail("bad json"); }
  try {
    const order = String(body.order ?? "").trim();
    if (body.action === "start") return await start(order);
    if (body.action === "link") {
      if (!(await isAdmin(req))) return fail("רק מנהל החנות יכול ליצור קישור לתשלום", 403);
      return await start(order, true);
    }
    if (body.action === "receipt" || body.action === "manual") {
      if (!(await isAdmin(req))) return fail("רק מנהל החנות יכול לבצע פעולה זו", 403);
      return body.action === "receipt" ? await receipt(order, String(body.via ?? "")) : await manual(body);
    }
    if (body.action === "verify") return await verify(order, String(body.payment_id ?? "").trim());
    return fail("unknown action");
  } catch (err) {
    console.log("[pay] error", String(err));
    return fail(String((err as Error)?.message ?? err), 502);
  }
});
