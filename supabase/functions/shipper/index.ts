// Elyashop: Shipper shipping price and tracking for an order, inside the admin.
// Only signed-in store admins may call it. It NEVER books a courier and NEVER charges:
// it does not call POST /transactions. Booking is done by the owner on Shipper's own site.
// POST { action: "status" }            -> { ok, configured, from } : is SHIPPER_TOKEN set, and is the pickup address filled in
// POST { action: "quote", orderId, box? } -> { ok, rates: [...] } (box: {length,width,height,weight} for this parcel) : prices from the carriers for this order (Israel to Israel).
//      Shipper keeps the request as a draft shipment in the account; nothing is booked or paid.
// POST { action: "track", orderId }    -> { ok, found, carrier, tracking_number, tracking_url, status, events: [...] }
//      finds the shipment booked on Shipper's site for this order (by its tracking number, or by the customer's phone),
//      and saves the tracking number and link on the order when they are empty.
// Secrets (Supabase > Edge Functions > Secrets), added by the owner: SHIPPER_TOKEN (an API token from shipper-global.com/he/api-access).
// Pickup address and box size: site_config key "shipper", set in the admin settings (read access should be admins only).
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const API = "https://api.shipper-global.com/api/v1";
const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return json({ error: "צריך להתחבר" }, 401);
  let anonKey = env("SUPABASE_ANON_KEY");
  if (!anonKey) { try { anonKey = Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string; } catch { /* ignore */ } }
  const asUser = createClient(env("SUPABASE_URL"), anonKey, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: isAdmin } = await asUser.rpc("is_admin");
  if (isAdmin !== true) return json({ error: "רק מנהל החנות יכול לבצע פעולה זו" }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  try {
    const cfg = await config();
    const token = env("SHIPPER_TOKEN");
    if (body.action === "status") return json({ ok: true, configured: !!token, from: !!(cfg.city && cfg.street) });
    if (!token) return json({ ok: false, setup: true, error: "Shipper עוד לא מחובר: צריך ליצור אפליקציה באתר של Shipper ולשים את המפתח ב-Supabase בשם SHIPPER_TOKEN." });
    if (body.action === "quote") return json(await quote(token, cfg, body.orderId, body.box));
    if (body.action === "track") return json(await track(token, body.orderId));
    return json({ error: "unknown action" }, 400);
  } catch (err) {
    console.log("[shipper] error", String(err));
    return json({ ok: false, error: String((err as Error)?.message ?? err) }, 500);
  }
});

async function config() {
  const { data } = await admin.from("site_config").select("value").eq("key", "shipper").maybeSingle();
  return (data?.value ?? {}) as Record<string, any>;
}
async function order(id: unknown) {
  const n = Number(id);
  if (!Number.isFinite(n)) throw new Error("הזמנה לא תקינה");
  const { data, error } = await admin.from("orders").select("id,order_number,customer_name,phone,city,street,delivery,items,items_total,tracking_number,tracking_url").eq("id", n).maybeSingle();
  if (error || !data) throw new Error("ההזמנה לא נמצאה");
  return data as Record<string, any>;
}

// Only GET, and POST /shipments (a price request). Never /transactions.
async function call(method: "GET" | "POST", path: string, token: string, body?: unknown) {
  if (path.startsWith("/transactions") && method !== "GET") throw new Error("blocked");
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error("Shipper לא מכיר את המפתח. צריך לבדוק את SHIPPER_TOKEN ב-Supabase.");
  if (!res.ok) {
    const errs = j?.errors && typeof j.errors === "object" ? Object.entries(j.errors).map(([k, v]) => `${k}: ${[v].flat().join(", ")}`).join(" · ") : "";
    const det = j?.error?.details && typeof j.error.details === "object" ? Object.values(j.error.details).flat().join(" · ") : "";
    const raw = errs || det || j?.error?.message || j?.message || (typeof j?.error === "string" ? j.error : "") || JSON.stringify(j).slice(0, 400);
    console.log("[shipper]", method, path.split("?")[0], res.status, JSON.stringify(j).slice(0, 800));
    throw Object.assign(new Error(`Shipper ${res.status}: ${raw}`), { status: res.status, body: j });
  }
  return j?.data ?? j;
}

const cut = (s: unknown, n: number) => String(s ?? "").trim().slice(0, n);
// Israeli phone to international format: 0521234567 -> +972521234567
const intl = (p: unknown) => { const d = String(p ?? "").replace(/\D/g, ""); if (!d) return ""; return "+" + (d.startsWith("972") ? d : d.startsWith("0") ? "972" + d.slice(1) : d); };
const names = (full: unknown) => { const parts = String(full ?? "").trim().split(/\s+/).filter(Boolean); return { first_name: cut(parts[0] || "לקוח", 35), last_name: cut(parts.slice(1).join(" ") || parts[0] || "לקוח", 35) }; };
async function settings() {
  const { data } = await admin.from("site_config").select("value").eq("key", "settings").maybeSingle();
  return (data?.value ?? {}) as Record<string, any>;
}
const num = (v: unknown, d: number) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.round(x * 1000) / 1000 : d; };

async function quote(token: string, cfg: Record<string, any>, orderId: unknown, box?: Record<string, unknown>) {
  if (!cfg.city || !cfg.street) return { ok: false, needsFrom: true, error: "חסרה כתובת האיסוף שלך ל-Shipper. ממלאים אותה בהגדרות, בחלק של המשלוח." };
  const o = await order(orderId);
  if (o.delivery === "pickup") return { ok: false, error: "זו הזמנה לאיסוף עצמי" };
  if (!o.city || !o.street) return { ok: false, error: "בהזמנה חסרים עיר או רחוב, אז אי אפשר לבקש מחיר" };
  // The box can change per order: a size sent with the request wins, then the saved default, then 25x20x10 cm, 1 kg.
  const b = box ?? {};
  const weight = num(b.weight, num(cfg.weight, 1)), length = num(b.length, num(cfg.length, 25)), width = num(b.width, num(cfg.width, 20)), height = num(b.height, num(cfg.height, 10));
  const qty = Array.isArray(o.items) ? o.items.reduce((s: number, i: any) => s + (Number(i.qty) || 1), 0) : 1;
  const st = await settings();
  // Shipper needs a name and phone on both addresses. Sender: the store. Recipient: the customer on the order.
  const from = { ...names(cfg.senderName || st.businessName || st.storeName || "Elyashop"), phone: intl(cfg.senderPhone || st.whatsapp) };
  const to = { ...names(o.customer_name), phone: intl(o.phone) };
  const addr = (city: unknown, street: unknown, who: Record<string, string>) => ({ country_code: "IL", city_name: cut(city, 30), street_1: cut(street, 35), ...who });
  const req: Record<string, any> = {
    address_from: addr(cfg.city, cfg.street, from),
    address_to: addr(o.city, o.street, to),
    parcels: [{ weight, length, width, height }],
    customs_declaration: { currency: "ILS", items: [{ description: "Smart home products", quantity: Math.max(1, qty), item_weight: weight, item_value: Math.max(1, Number(o.items_total) || 1), origin_country_code: "IL" }] },
    unit_of_measurement: "metric", parcels_type: "COMMODITY", currency: "ILS", has_insurance: false,
  };
  let s: any;
  try { s = await call("POST", "/shipments", token, req); }
  catch (e) {
    // The schema lists "state" as required, though it says it is only for the US, CA and AU. Try once with it.
    if ((e as any).status !== 400 || !/state/i.test(String((e as Error).message))) throw e;
    req.address_from.state = req.address_from.city_name; req.address_to.state = req.address_to.city_name;
    s = await call("POST", "/shipments", token, req);
  }
  const rates = (s?.rates ?? []).map((r: any) => ({
    carrier: r?.provider?.name ?? "", service: r?.service_level?.name ?? "", amount: Number(r?.amount), currency: r?.currency ?? "ILS",
    days: r?.estimated_days ?? null, date: r?.estimated_date ?? null, tags: r?.tags ?? [],
  })).filter((r: any) => Number.isFinite(r.amount)).sort((a: any, b: any) => a.amount - b.amount);
  return { ok: true, rates, box: { weight, length, width, height } };
}

async function track(token: string, orderId: unknown) {
  const o = await order(orderId);
  const searches: string[] = [];
  if (o.tracking_number && String(o.tracking_number).length >= 3) searches.push(String(o.tracking_number));
  const digits = String(o.phone ?? "").replace(/\D/g, "");
  if (digits.length >= 7) searches.push(digits.slice(-7));
  let found: any = null, tx: any = null;
  for (const q of searches) {
    const list = await call("GET", `/shipments?per_page=20&search=${encodeURIComponent(q)}`, token);
    const items: any[] = list?.collection ?? (Array.isArray(list) ? list : []);
    // Keep only a real match: the same tracking number, or the same phone (last 9 digits), so another customer's parcel is never picked.
    const tail = digits.slice(-9);
    const same = (sh: any, t: any) => q === String(o.tracking_number) ? String(t.tracking_number) === q
      : tail.length >= 9 && String(sh?.address_to?.phone ?? "").replace(/\D/g, "").endsWith(tail);
    const cands = items.flatMap((sh: any) => (sh?.transactions ?? []).filter((t: any) => t?.tracking_number && same(sh, t)).map((t: any) => ({ sh, t })))
      .sort((a: any, b: any) => String(b.t.object_created ?? "").localeCompare(String(a.t.object_created ?? "")));
    if (cands.length) { found = cands[0].sh; tx = cands[0].t; break; }
  }
  if (!tx) return { ok: true, found: false };
  let events: any[] = [];
  try {
    const ev = await call("GET", `/transactions/${encodeURIComponent(tx.object_id)}/events`, token);
    events = (Array.isArray(ev) ? ev : ev ? [ev] : []).map((e: any) => ({ date: e?.date, text: e?.description || e?.code || "", city: e?.city || "" }))
      .filter((e: any) => e.text).sort((a: any, b: any) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
  } catch { /* tracking events are optional */ }
  const patch: Record<string, string> = {};
  if (!o.tracking_number && tx.tracking_number) patch.tracking_number = String(tx.tracking_number);
  if (!o.tracking_url && /^https:\/\//.test(String(tx.tracking_url ?? ""))) patch.tracking_url = String(tx.tracking_url);
  if (Object.keys(patch).length) await admin.from("orders").update(patch).eq("id", o.id);
  return {
    ok: true, found: true, saved: Object.keys(patch),
    carrier: tx?.carrier?.name ?? found?.chosen_rate?.provider?.name ?? "",
    tracking_number: tx.tracking_number, tracking_url: /^https:\/\//.test(String(tx.tracking_url ?? "")) ? tx.tracking_url : "",
    status: tx.tracking_status ?? tx.status ?? "", pickup: found?.pickup?.status ?? "", events: events.slice(0, 8),
  };
}
