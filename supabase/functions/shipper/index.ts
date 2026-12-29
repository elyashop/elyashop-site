// Elyashop: Shipper shipping price, booking and tracking for an order, inside the admin.
// Only signed-in store admins may call it. Only the "book" action books a courier and CHARGES the payment method
// saved in the Shipper account; the admin asks for a confirmation with the exact price before calling it.
// POST { action: "status" }            -> { ok, configured, from } : is SHIPPER_TOKEN set, and is the pickup address filled in
// POST { action: "quote", orderId, box?, to? } -> { ok, shipmentId, rates: [...], to, pickup } (to: {city,street,street2} corrects the address; box: {length,width,height,weight} for this parcel) : prices from the carriers for this order (Israel to Israel).
//      With job (a new uuid) it answers { ok, pending } at once, works in the background and writes the answer to shipper_quotes,
//      because the carriers can take long and a phone drops a long request.
//      Shipper keeps the request as a draft shipment in the account; nothing is booked or paid.
// POST { action: "slots", shipmentId, rateId } -> { ok, rateId, days: [{ date, real, slots: [{ from, to }] }] } : the pickup days and hours
//      that are really open for this carrier (Shipper's pickup calendar). Nothing is booked.
// POST { action: "book", orderId, shipmentId, rateId, amount, date, from, to, instructions, again? }
//   -> { ok, booked, ... } : books the chosen rate with a pickup and charges. The price is read again from Shipper and must equal
//      "amount", and the pickup window must still be open in the calendar. One booking per shipment (table shipper_bookings); a second parcel for the same order needs again: true.
//      When the answer is unclear (timeout, server error) it is never sent again: { ok: false, unknown: true }.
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
  // The database (x-push-key) may only ask for a price or for pickup times, to check that Shipper answers. It can never book.
  const key = req.headers.get("x-push-key");
  if (key) {
    if (key !== (await admin.rpc("_push_secret", { p_name: "push_key" })).data) return json({ error: "forbidden" }, 403);
    const b = await req.json().catch(() => ({}));
    if (b.action === "slots") return json(await slots(env("SHIPPER_TOKEN"), b.shipmentId, b.rateId).catch((e) => ({ ok: false, error: String(e?.message ?? e) })));
    if (b.action !== "quote") return json({ error: "forbidden" }, 403);
    return json(await startQuote(env("SHIPPER_TOKEN"), await config(), b));
  }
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
    if (body.action === "quote" && body.job) return json(await startQuote(token, cfg, body));
    if (body.action === "quote") return json(await quote(token, cfg, body.orderId, body.box, body.to));
    if (body.action === "slots") return json(await slots(token, body.shipmentId, body.rateId));
    if (body.action === "book") return json(await book(token, body));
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
  const { data, error } = await admin.from("orders").select("id,order_number,customer_name,phone,city,street,notes,delivery,status,items,items_total,tracking_number,tracking_url,admin_notes").eq("id", n).maybeSingle();
  if (error || !data) throw new Error("ההזמנה לא נמצאה");
  return data as Record<string, any>;
}

// GET, POST /shipments (a price request), POST chosen-rate (which carrier the pickup calendar is for) and, only from book(), POST /transactions (books and charges).
async function call(method: "GET" | "POST", path: string, token: string, body?: unknown, charge = false) {
  if (method !== "GET" && path !== "/shipments" && !/^\/shipments\/[\w-]+\/chosen-rate$/.test(path) && !(charge && path === "/transactions")) throw new Error("blocked");
  const t0 = Date.now(), slow = method === "POST" && path === "/shipments";
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(charge ? 90_000 : slow ? 75_000 : 20_000),
  }).catch((e) => {
    console.log("[shipper]", method, path.split("?")[0], "no answer after", Date.now() - t0, "ms", String(e));
    throw charge ? e : new Error("Shipper לא עונה כרגע. כדאי לנסות שוב בעוד כמה דקות. כלום לא הוזמן ולא חויב.");
  });
  if (Date.now() - t0 > 3000 || slow) console.log("[shipper]", method, path.split("?")[0], res.status, Date.now() - t0, "ms");
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) throw Object.assign(new Error("Shipper לא מכיר את המפתח. צריך לבדוק את SHIPPER_TOKEN ב-Supabase."), { status: 401 });
  if (!res.ok) {
    const errs = j?.errors && typeof j.errors === "object" ? Object.entries(j.errors).map(([k, v]) => `${k}: ${[v].flat().join(", ")}`).join(" · ") : "";
    const det = j?.error?.details && typeof j.error.details === "object" ? Object.values(j.error.details).flat().join(" · ") : "";
    const raw = errs || det || j?.error?.message || j?.message || (typeof j?.error === "string" ? j.error : "") || JSON.stringify(j).slice(0, 400);
    console.log("[shipper]", method, path.split("?")[0], res.status, JSON.stringify(j).slice(0, 800));
    if (/mobile number/i.test(raw)) throw Object.assign(new Error("דואר ישראל דורש מספר נייד (05). צריך לבדוק את הנייד שלך בהגדרות של Shipper ואת הטלפון של הלקוח בהזמנה."), { status: res.status, body: j });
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

async function startQuote(token: string, cfg: Record<string, any>, b: any) {
  const id = String(b.job ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id) || !Number.isFinite(Number(b.orderId))) return { ok: false, error: "bad job" };
  const { error } = await admin.from("shipper_quotes").insert({ id, order_id: Number(b.orderId) });
  if (error) return error.code === "23505" ? { ok: true, pending: true } : { ok: false, error: error.message };
  const work = quote(token, cfg, b.orderId, b.box, b.to)
    .catch((e) => ({ ok: false, error: String((e as Error)?.message ?? e) }))
    .then((result) => admin.from("shipper_quotes").update({ result, done_at: new Date().toISOString() }).eq("id", id));
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(work); else await work;
  return { ok: true, pending: true };
}
async function quote(token: string, cfg: Record<string, any>, orderId: unknown, box?: Record<string, unknown>, dest?: Record<string, unknown>) {
  if (!cfg.city || !cfg.street) return { ok: false, needsFrom: true, error: "חסרה כתובת האיסוף שלך ל-Shipper. ממלאים אותה בהגדרות, בחלק של המשלוח." };
  const o = await order(orderId);
  if (o.delivery === "pickup") return { ok: false, error: "זו הזמנה לאיסוף עצמי" };
  const city = cut(dest?.city ?? o.city, 60), street = cut(dest?.street ?? o.street, 200), street2 = cut(dest?.street2, 200);
  // Never cut an address silently: a missing apartment number means a parcel that comes back.
  if (city.length > 30) return { ok: false, error: "שם העיר ארוך מדי (עד 30 תווים)" };
  if (street.length > 35) return { ok: false, error: "הרחוב ומספר הבית ארוכים מדי (עד 35 תווים). את הדירה והקומה כותבים בשדה הנפרד." };
  if (street2.length > 35) return { ok: false, error: "פרטי הדירה ארוכים מדי (עד 35 תווים)" };
  if (!city || !street) return { ok: false, error: "בהזמנה חסרים עיר או רחוב, אז אי אפשר לבקש מחיר" };
  // The box can change per order: a size sent with the request wins, then the saved default, then 25x20x10 cm, 1 kg.
  const b = box ?? {};
  const weight = num(b.weight, num(cfg.weight, 1)), length = num(b.length, num(cfg.length, 25)), width = num(b.width, num(cfg.width, 20)), height = num(b.height, num(cfg.height, 10));
  const qty = Array.isArray(o.items) ? o.items.reduce((s: number, i: any) => s + (Number(i.qty) || 1), 0) : 1;
  const st = await settings();
  // Shipper needs a name and phone on both addresses. Sender: the store. Recipient: the customer on the order.
  const from = { ...names(cfg.senderName || st.businessName || st.storeName || "Elyashop"), phone: intl(cfg.senderPhone || st.whatsapp) };
  const to = { ...names(o.customer_name), phone: intl(o.phone) };
  const addr = (city: unknown, street: unknown, who: Record<string, string>, extra = "") => ({ country_code: "IL", city_name: cut(city, 30), street_1: cut(street, 35), ...(extra ? { street_2: extra } : {}), ...who });
  const req: Record<string, any> = {
    address_from: addr(cfg.city, cfg.street, from),
    address_to: addr(city, street, to, street2),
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
    id: String(r?.object_id ?? ""),
    carrier: r?.provider?.name ?? "", service: r?.service_level?.name ?? "", amount: Number(r?.amount), currency: r?.currency ?? "ILS",
    days: r?.estimated_days ?? null, date: r?.estimated_date ?? null, tags: r?.tags ?? [],
  })).filter((r: any) => Number.isFinite(r.amount)).sort((a: any, b: any) => a.amount - b.amount);
  const at = s?.address_to ?? {}, shipmentId = String(s?.object_id ?? "");
  // The pickup times of the carrier that the form starts with, so they are already there when the prices show.
  const first = rates.find((r: any) => /דואר|israel\s*post/i.test(`${r.carrier} ${r.service}`)) ?? rates[0];
  const open = first ? await slots(token, shipmentId, first.id).catch((e) => ({ ok: false, rateId: first.id, error: String(e?.message ?? e) })) : null;
  return {
    ok: true, shipmentId, rates, box: { weight, length, width, height },
    to: { city: at.city_name ?? city, street: at.street_1 ?? street, street2 },
    // Shipper keeps the apartment only if it comes back in the answer. The admin shows a warning when it does not.
    street2Kept: !street2 || [at.street_1, at.street_2, at.street_3].some((x: unknown) => String(x ?? "").includes(street2)),
    slots: open,
  };
}

// Shipper takes only this exact form: 2026-12-31T09:00:00+00:00 (no milliseconds, no Z).
const stamp = (d: Date) => d.toISOString().slice(0, 19) + "+00:00";
const JLM = "Asia/Jerusalem";
const hhmm = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: JLM, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: JLM }).format(d);
// Israel wall-clock time to a UTC instant (the offset changes with daylight saving time).
function jlm(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  for (const off of ["+02:00", "+03:00"]) {
    const d = new Date(`${date}T${time}:00${off}`);
    if (!isNaN(+d) && ymd(d) === date && hhmm(d) === time) return d;
  }
  return null;
}

async function slots(token: string, shipment: unknown, rateId: unknown) {
  const id = String(shipment ?? ""), rate = String(rateId ?? "");
  if (!/^[\w-]{8,64}$/.test(id) || !/^[\w-]{8,64}$/.test(rate)) throw new Error("צריך לבקש מחיר מחדש");
  await call("POST", `/shipments/${id}/chosen-rate`, token, { rate_id: rate });
  const cal = await call("GET", `/shipments/${id}/pickup-calendar`, token);
  const days = (Array.isArray(cal) ? cal : Object.values(cal ?? {})).map((d: any) => ({
    date: cut(d?.date, 10), real: d?.is_real !== false,
    slots: (d?.timeslots ?? []).map((t: any) => ({ from: cut(t?.ready_time, 5), to: cut(t?.close_time, 5) }))
      .filter((t: any) => { const a = jlm(cut(d?.date, 10), t.from), b = jlm(cut(d?.date, 10), t.to); return a && b && b > a && +a > Date.now(); }),
  })).filter((d: any) => d.slots.length).sort((a: any, b: any) => a.date.localeCompare(b.date));
  return { ok: true, rateId: rate, days };
}

// A label link, if Shipper sends one (the public docs do not list the field, so look for any https link under a "label" key).
function labelUrl(x: any, depth = 0): string {
  if (!x || typeof x !== "object" || depth > 5) return "";
  for (const [k, v] of Object.entries(x)) if (/label/i.test(k) && typeof v === "string" && /^https:\/\//.test(v)) return v;
  for (const v of Object.values(x)) { const u = labelUrl(v, depth + 1); if (u) return u; }
  return "";
}

const UNKNOWN = "לא ברור אם המשלוח הוזמן. לא לנסות שוב: קודם לבדוק באתר של Shipper אם הוא מופיע שם.";
async function book(token: string, b: Record<string, any>) {
  const o = await order(b.orderId);
  if (o.delivery === "pickup") return { ok: false, error: "זו הזמנה לאיסוף עצמי" };
  if (o.status === "cancelled") return { ok: false, error: "ההזמנה בוטלה" };
  const shipmentId = String(b.shipmentId ?? ""), rateId = String(b.rateId ?? ""), amount = Number(b.amount);
  if (!/^[\w-]{8,64}$/.test(shipmentId) || !/^[\w-]{8,64}$/.test(rateId) || !(amount > 0)) return { ok: false, error: "צריך לבקש מחיר מחדש" };
  const ready = jlm(String(b.date ?? ""), String(b.from ?? "")), close = jlm(String(b.date ?? ""), String(b.to ?? ""));
  if (!ready || !close) return { ok: false, error: "צריך לבחור יום ושעות לאיסוף" };
  if (close <= ready) return { ok: false, error: "שעת הסיום צריכה להיות אחרי שעת ההתחלה" };
  if (+close < Date.now()) return { ok: false, error: "זמן האיסוף כבר עבר" };
  if (new Date(String(b.date) + "T12:00:00Z").getUTCDay() === 6) return { ok: false, error: "אין איסוף בשבת" };

  const { data: prev, error: pe } = await admin.from("shipper_bookings").select("status").eq("order_id", o.id).neq("status", "failed");
  if (pe) throw new Error("לא הצלחתי לבדוק אם כבר הוזמן משלוח, אז לא הזמנתי: " + pe.message);
  if (prev?.some((x: any) => x.status === "booking")) return { ok: false, unknown: true, error: UNKNOWN };
  if (b.again !== true && (prev?.length || o.tracking_number)) return { ok: false, already: true, error: prev?.some((x: any) => x.status === "unknown") ? "ניסיון קודם להזמין נגמר בלי תשובה ברורה. לפני שממשיכים, לבדוק באתר של Shipper שהמשלוח לא מופיע שם." : "להזמנה הזאת כבר יש משלוח." };

  // Read the shipment again: it must be this customer's, not booked yet, and at the price that was confirmed.
  const sh = await call("GET", `/shipments/${encodeURIComponent(shipmentId)}`, token);
  const tail = (p: unknown) => String(p ?? "").replace(/\D/g, "").slice(-9);
  if (!tail(o.phone) || tail(sh?.address_to?.phone) !== tail(o.phone)) return { ok: false, error: "המחיר לא שייך ללקוח הזה. צריך לבקש מחיר מחדש." };
  if ((sh?.transactions ?? []).length) return { ok: false, already: true, error: "המשלוח הזה כבר הוזמן ב-Shipper" };
  const rate = (sh?.rates ?? []).find((r: any) => String(r?.object_id) === rateId);
  if (!rate) return { ok: false, error: "המחיר כבר לא בתוקף. צריך לבקש מחיר מחדש." };
  if (Math.abs(Number(rate.amount) - amount) > 0.005 || (rate.currency ?? "ILS") !== "ILS") return { ok: false, error: "המחיר השתנה. צריך לבקש מחיר מחדש." };
  let open: any;
  try { open = await slots(token, shipmentId, rateId); }
  catch (e) { return { ok: false, error: `לא הצלחתי לוודא מול Shipper שהאיסוף פנוי, אז לא הזמנתי. ${(e as Error)?.message ?? ""}` }; }
  if (!open.days.some((d: any) => d.date === b.date && d.slots.some((t: any) => t.from === b.from && t.to === b.to))) return { ok: false, slots: open, error: "זמן האיסוף הזה לא פנוי אצל חברת המשלוחים. צריך לבחור זמן אחר. כלום לא הוזמן ולא חויב." };

  const carrier = cut([rate?.provider?.name, rate?.service_level?.name].filter(Boolean).join(" · "), 120);
  const { data: row, error: ie } = await admin.from("shipper_bookings").insert({
    order_id: o.id, shipment_id: shipmentId, rate_id: rateId, carrier, amount, pickup_from: ready.toISOString(), pickup_to: close.toISOString(),
  }).select("id").single();
  if (ie) return ie.code === "23505" ? { ok: false, already: true, error: "ההזמנה הזאת כבר נשלחה ל-Shipper" } : { ok: false, error: "לא נשמר, אז לא הזמנתי: " + ie.message };
  const mark = (patch: Record<string, unknown>) => admin.from("shipper_bookings").update(patch).eq("id", row.id);

  let tx: any;
  try {
    tx = await call("POST", "/transactions", token, {
      rate_id: rateId, pickup_ready_time: stamp(ready), pickup_close_time: stamp(close),
      pickup_instructions: cut(b.instructions, 80) || "חבילה מוכנה לאיסוף",
    }, true);
  } catch (e) {
    const st = (e as any).status, msg = String((e as Error)?.message ?? e);
    // A clear refusal (4xx) means nothing was booked. Anything else may have gone through.
    const refused = st >= 400 && st < 500 && st !== 408 && st !== 409 && st !== 429;
    await mark({ status: refused ? "failed" : "unknown", error: msg.slice(0, 500) });
    return refused ? { ok: false, error: `המשלוח לא הוזמן. ${msg}` } : { ok: false, unknown: true, error: UNKNOWN };
  }
  const problem = tx?.error_details?.message || (/ERROR|FAIL|CANCEL/i.test(String(tx?.status ?? "")) ? String(tx.status) : "");
  if (!tx?.object_id || problem) {
    await mark({ status: "unknown", transaction_id: tx?.object_id ?? null, error: String(problem || "no transaction id").slice(0, 500) });
    return { ok: false, unknown: true, error: `${problem ? `Shipper החזיר שגיאה: ${problem}. ` : ""}${UNKNOWN}` };
  }
  await mark({ status: "booked", transaction_id: String(tx.object_id) });

  // From here the parcel is booked. Nothing below may turn that into an error.
  let full: any = null, saved = true;
  try { full = await call("GET", `/shipments/${encodeURIComponent(shipmentId)}`, token); } catch { /* details are optional */ }
  const t = (full?.transactions ?? []).find((x: any) => x?.object_id === tx.object_id) ?? tx;
  const tracking = String(t?.tracking_number ?? tx?.tracking_number ?? ""), url = String(t?.tracking_url ?? tx?.tracking_url ?? "");
  const day = String(b.date).split("-").reverse().slice(0, 2).map(Number).join(".");
  const note = `📦 משלוח הוזמן ב-Shipper: ${carrier}, ₪${amount}, איסוף ${day} ${b.from}–${b.to}${tracking ? `, מעקב ${tracking}` : ""}`;
  try {
    const fresh = await order(o.id);
    const patch: Record<string, string> = { admin_notes: [fresh.admin_notes, note].filter(Boolean).join("\n") };
    if (!fresh.tracking_number && tracking) patch.tracking_number = tracking;
    if (!fresh.tracking_number && !fresh.tracking_url && /^https:\/\//.test(url)) patch.tracking_url = url;
    const { error } = await admin.from("orders").update(patch).eq("id", o.id);
    if (error) saved = false;
  } catch { saved = false; }
  const pay = (full?.payments ?? [])[0];
  return {
    ok: true, booked: true, saved, carrier, amount, note, tracking_number: tracking, tracking_url: /^https:\/\//.test(url) ? url : "",
    status: t?.status ?? "", pickup: full?.pickup?.status ?? "", payment: pay?.status ?? "", label: labelUrl(t) || labelUrl(full),
  };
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
    label: labelUrl(tx) || labelUrl(found),
    status: tx.tracking_status ?? tx.status ?? "", pickup: found?.pickup?.status ?? "", events: events.slice(0, 8),
  };
}
