// Elyashop card payments through MAX (terminal on Hyp Pay, formerly YaadPay). Ready, NOT connected to the checkout.
// POST { action: "start", order }  -> { url } of the payment page. For customers only when settings.payProvider = "max"; an admin can always try it.
// POST { action: "status" } (admin) -> are the keys in place, and which address to enter at Hyp
// POST { action: "test" } (admin)   -> a payment page for 1 ₪
// GET  ?...                         -> Hyp sends the customer back here (set as success AND error page). Verified with Hyp, then on to /paid.
// Secrets: MAX_MASOF (terminal number), MAX_KEY (API key), MAX_PASSP (API password).
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const HYP = "https://pay.hyp.co.il/p/";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const configured = () => !!(env("MAX_MASOF") && env("MAX_KEY") && env("MAX_PASSP"));
const creds = () => `Masof=${encodeURIComponent(env("MAX_MASOF"))}&KEY=${encodeURIComponent(env("MAX_KEY"))}&PassP=${encodeURIComponent(env("MAX_PASSP"))}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

async function settings() {
  return ((await db.from("site_config").select("value").eq("key", "settings").maybeSingle()).data?.value ?? {}) as Record<string, any>;
}
async function isAdmin(req: Request) {
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const anon = env("SUPABASE_ANON_KEY") || Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string;
  const asUser = createClient(env("SUPABASE_URL"), anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  return (await asUser.rpc("is_admin")).data === true;
}

async function page(fields: Record<string, string>) {
  if (!configured()) throw new Error("המפתחות של MAX עוד לא הוזנו");
  const q = Object.entries({ ...fields, Coin: "1", PageLang: "HEB", UTF8: "True", UTF8out: "True", Sign: "True", MoreData: "True" })
    .filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  const out = (await (await fetch(`${HYP}?action=APISign&What=SIGN&${creds()}&${q}`)).text()).trim();
  const p = new URLSearchParams(out);
  if (p.get("action") !== "pay" || !p.get("signature")) {
    console.log("[pay-max] sign failed, CCode", p.get("CCode"));
    throw new Error(p.get("CCode") === "902" ? "סיסמת ה-API של MAX שגויה" : "MAX לא פתח דף תשלום");
  }
  return `${HYP}?${out}`;
}

async function start(orderNumber: string, admin: boolean) {
  const s = await settings();
  if (s.payProvider !== "max" && !admin) return json({ error: "התשלום דרך MAX לא פעיל" }, 403);
  const o = /^E\d{3,9}$/.test(orderNumber) ? (await db.from("orders").select("*").eq("order_number", orderNumber).maybeSingle()).data : null;
  if (!o) return json({ error: "ההזמנה לא נמצאה" }, 404);
  if (o.payment_status === "paid") return json({ error: "ההזמנה כבר שולמה" }, 400);
  if (o.status === "cancelled") return json({ error: "ההזמנה בוטלה" }, 400);
  if (!admin && Date.now() - new Date(o.created_at).getTime() > 3 * 864e5) return json({ error: "עבר זמן רב מדי מההזמנה. כתבו לנו בוואטסאפ." }, 400);
  const url = await page({
    Amount: String(round2(Number(o.total))), Order: o.order_number, Info: `Elyashop ${o.order_number}`,
    Tash: String(Math.max(1, Math.min(12, Number(s.maxPayments) || 1))),
    ClientName: o.customer_name ?? "", cell: o.phone ?? "", email: o.email ?? "",
  });
  await db.from("orders").update({ payment_method: "card", payment_status: "pending" }).eq("id", o.id).neq("payment_status", "paid");
  return json({ url });
}

async function back(req: Request) {
  const raw = new URL(req.url).search.replace(/^\?/, ""), q = new URLSearchParams(raw);
  const site = String((await settings()).siteUrl || "https://www.elyashop.net").replace(/\/$/, "");
  const go = (path: string) => new Response(null, { status: 302, headers: { Location: site + path } });
  const order = q.get("Order") ?? "", id = q.get("Id") ?? "", test = order.startsWith("TEST");
  const failed = go(test ? "/admin?max=failed" : `/paid?o=${encodeURIComponent(order)}&cancel=1`);
  if (!configured() || q.get("CCode") !== "0" || !/^\d{1,20}$/.test(id) || !q.get("Sign")) return failed;
  // exactly what the customer brought back, in the same order: Hyp says whether it is genuine
  const out = new URLSearchParams((await (await fetch(`${HYP}?action=APISign&What=VERIFY&${creds()}&${raw}`)).text()).trim());
  if (out.get("CCode") !== "0") { console.log("[pay-max] not verified", order, out.get("CCode")); return failed; }
  if (test) return go("/admin?max=ok");
  const o = /^E\d{3,9}$/.test(order) ? (await db.from("orders").select("*").eq("order_number", order).maybeSingle()).data : null;
  const amount = round2(Number(q.get("Amount")));
  if (!o || Math.abs(amount - round2(Number(o.total))) >= 0.01) { console.log("[pay-max] amount or order mismatch", order, amount); return failed; }
  if (o.payment_status !== "paid") {
    const { data: marked, error } = await db.from("orders").update({
      payment_method: "card", payment_status: "paid", payment_id: id, paid_at: new Date().toISOString(),
      payment_info: { via: "max", no_receipt: true, amount, last4: q.get("L4digit") || null, approval: q.get("ACode") || null },
      ...(["new", "confirmed"].includes(o.status) ? { status: "paid" } : {}),
    }).eq("id", o.id).neq("payment_status", "paid").select("id");
    if (error) { console.log("[pay-max] update failed", order, error.message); return go(`/paid?o=${encodeURIComponent(order)}&OG-PaymentID=x`); }
    if (marked?.length && (await db.rpc("own_receipts_active")).data === true) {
      const r = await db.rpc("issue_receipt", { p_order: order, p_via: "max" });
      if (r.error) console.log("[pay-max] receipt failed", order, r.error.message);
    }
  }
  return go(`/paid?o=${encodeURIComponent(order)}&OG-PaymentID=${id}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.method === "GET") return await back(req);
    const b = await req.json(), admin = await isAdmin(req);
    if (b.action === "start") return await start(String(b.order ?? "").trim(), admin);
    if (!admin) return json({ error: "רק מנהל החנות" }, 403);
    if (b.action === "status") return json({ configured: configured(), returnUrl: `${env("SUPABASE_URL")}/functions/v1/pay-max` });
    if (b.action === "test") return json({ url: await page({ Amount: "1", Order: "TEST" + Date.now(), Info: "Elyashop test" }) });
    return json({ error: "unknown action" }, 400);
  } catch (err) {
    console.log("[pay-max] error", String((err as Error)?.message));
    return json({ error: String((err as Error)?.message ?? err) }, 502);
  }
});
