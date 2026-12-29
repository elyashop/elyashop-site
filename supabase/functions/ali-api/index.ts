// Elyashop: AliExpress dropshipping API (connect, product options, create an UNPAID order, order status) and automatic
// parcel tracking: supplier parcels from AliExpress, customer parcels from Shipper (Israel Post events included).
// This function never pays. Orders are created with try_to_pay = false and the owner pays on AliExpress.
// Signed-in store admins:
//   status | connect | finish {code} | disconnect | product {variantId} | prepare {items} | create {key, items, again?} | watch {kind?, id?}
// The database (pg_cron, header x-push-key): watch
// Secrets, added by the owner in Supabase: ALI_APP_KEY, ALI_APP_SECRET. SHIPPER_TOKEN is already there.
// Callback URL to write in the AliExpress app: https://elyashop.net/stock
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const AE = "https://api-sg.aliexpress.com", SHIPPER = "https://api.shipper-global.com/api/v1", CALLBACK = "https://elyashop.net/stock";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const DAY = 864e5;
const cut = (s: unknown, n: number) => String(s ?? "").trim().slice(0, n);
const bad = (m: string, extra = {}) => Object.assign(new Error(m), { user: true, extra });
const pushKey = async () => (await db.rpc("_push_secret", { p_name: "push_key" })).data as string | null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  let asUser: any = null;
  const key = req.headers.get("x-push-key");
  if (key) {
    if (key !== await pushKey()) return json({ error: "forbidden" }, 403);
    if (b.action !== "watch") return json({ error: "forbidden" }, 403);
  } else {
    const auth = req.headers.get("Authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return json({ error: "צריך להתחבר" }, 401);
    let anon = env("SUPABASE_ANON_KEY");
    if (!anon) { try { anon = Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string; } catch { /* ignore */ } }
    asUser = createClient(env("SUPABASE_URL"), anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: ok } = await asUser.rpc("is_admin");
    if (ok !== true) return json({ error: "רק מנהל החנות יכול לבצע פעולה זו" }, 403);
  }
  try {
    switch (b.action) {
      case "status": return json(await status());
      case "connect": return json(connect(b.state));
      case "finish": return json(await finish(b.code));
      case "disconnect": await db.from("ali_auth").delete().eq("id", 1); return json({ ok: true });
      case "product": return json({ ok: true, ...(await product(await aliIdOf(b.variantId))) });
      case "prepare": return json(await prepare(b.items));
      case "create": return json(await create(asUser, b));
      case "watch": return json(await watch(b, !asUser));
    }
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    const er = e as any;
    console.log("[ali-api]", b.action, String(er?.message ?? er));
    return json({ ok: false, error: String(er?.message ?? er), ...(er?.extra ?? {}) }, 200);
  }
});

// ---------- AliExpress: signing, tokens, calls ----------
const configured = () => !!(env("ALI_APP_KEY") && env("ALI_APP_SECRET"));
async function hmac(text: string) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(env("ALI_APP_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)))].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
}
// Order, product and SKU numbers can be longer than a JS number can hold, so long digits are read as text.
function parse(text: string): any {
  try { return JSON.parse(text.replace(/([:\[,]\s*)(\d{15,})(?=\s*[,\]}])/g, '$1"$2"')); } catch { /* a string value looked like a number */ }
  try { return JSON.parse(text); } catch { return null; }
}
// API paths (/auth/...) go to /rest with the path in front of the signed text. Methods (aliexpress.x) go to /sync.
async function raw(method: string, params: Record<string, string>, ms = 30_000) {
  if (!configured()) throw bad("אליאקספרס עוד לא מחובר: חסרים ALI_APP_KEY ו-ALI_APP_SECRET ב-Supabase.", { setup: true });
  const path = method.startsWith("/");
  const p: Record<string, string> = { ...params, app_key: env("ALI_APP_KEY"), sign_method: "sha256", timestamp: String(Date.now()), ...(path ? {} : { method, simplify: "true", format: "json" }) };
  const text = Object.keys(p).sort().map((k) => k + p[k]).join("");
  p.sign = await hmac((path ? method : "") + text);
  let res: Response;
  try {
    res = await fetch(AE + (path ? "/rest" + method : "/sync"), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" }, body: new URLSearchParams(p), signal: AbortSignal.timeout(ms) });
  } catch (e) { throw Object.assign(bad("אליאקספרס לא ענו"), { unclear: true, cause: e }); }
  const j = parse(await res.text().catch(() => ""));
  if (!res.ok || !j) throw Object.assign(bad(`אליאקספרס החזירו תשובה לא תקינה (${res.status})`), { unclear: true });
  const er = j.error_response ?? (j.code && String(j.code) !== "0" ? j : null);
  if (er) {
    const code = String(er.sub_code ?? er.code ?? ""), msg = String(er.sub_msg ?? er.msg ?? er.message ?? "");
    console.log("[ali-api] AE", method, code, msg.slice(0, 300));
    const auth = /AccessToken|invalid-session|session-expired|authoriz/i.test(code + " " + msg) && !path;
    throw Object.assign(bad(auth ? "החיבור לאליאקספרס פג. צריך ללחוץ שוב על חיבור לאליאקספרס בהגדרות המלאי." : `אליאקספרס: ${msg || code}`, auth ? { reconnect: true } : {}), { code, unclear: /isp\.|timeout|ServiceUnavailable|SystemError|InternalError/i.test(code) });
  }
  // Both answer shapes: {result:...} and {aliexpress_x_response:{result:...}}
  const wrap = Object.keys(j).find((k) => k.endsWith("_response"));
  return wrap ? j[wrap] : j;
}
const arr = (x: any): any[] => Array.isArray(x) ? x : x && typeof x === "object" ? (() => { const v = Object.values(x); return v.length === 1 && Array.isArray(v[0]) ? v[0] as any[] : v.length ? [x] : []; })() : x == null || x === "" ? [] : [x];
const yes = (x: unknown) => x === true || x === "true";

async function saveToken(t: any) {
  if (!t?.access_token) throw bad("אליאקספרס לא החזירו הרשאה. צריך ללחוץ שוב על חיבור.");
  const at = (s: unknown) => Number(s) > 0 ? new Date(Date.now() + Number(s) * 1000).toISOString() : null;
  const { error } = await db.from("ali_auth").upsert({
    id: 1, access_token: t.access_token, refresh_token: t.refresh_token ?? null, account: t.account ?? t.user_nick ?? null,
    obtained_at: new Date().toISOString(), expires_at: at(t.expires_in), refresh_expires_at: at(t.refresh_expires_in), warned_at: null,
  });
  if (error) throw new Error(error.message);
}
const authRow = async () => (await db.from("ali_auth").select("*").eq("id", 1).maybeSingle()).data as Record<string, any> | null;
async function token() {
  const a = await authRow();
  if (!a?.access_token) throw bad("אליאקספרס עוד לא מחובר. לוחצים על חיבור לאליאקספרס בהגדרות המלאי.", { reconnect: true });
  const end = a.expires_at ? +new Date(a.expires_at) : Infinity, life = end - +new Date(a.obtained_at ?? 0);
  // Renew when less than 5 days are left (or half the lifetime, for the one-day tokens of a test app).
  if (end - Date.now() < Math.min(5 * DAY, life / 2) && a.refresh_token) {
    try { const t = await raw("/auth/token/refresh", { refresh_token: a.refresh_token }); await saveToken({ refresh_token: a.refresh_token, account: a.account, ...t }); await db.from("ali_auth").update({ warned_at: a.warned_at }).eq("id", 1); return t.access_token as string; }
    catch (e) { console.log("[ali-api] refresh failed", String(e)); if (end < Date.now()) throw bad("החיבור לאליאקספרס פג. צריך ללחוץ שוב על חיבור לאליאקספרס בהגדרות המלאי.", { reconnect: true }); }
  }
  return a.access_token as string;
}
const call = async (method: string, params: Record<string, string>, ms?: number) => raw(method, { ...params, session: await token() }, ms);

async function status() {
  const a = await authRow();
  return { ok: true, configured: configured(), connected: !!a?.access_token, account: a?.account ?? null, expires: a?.expires_at ?? null, renewBy: a?.refresh_expires_at ?? null, callback: CALLBACK, shipper: !!env("SHIPPER_TOKEN") };
}
function connect(state: unknown) {
  if (!configured()) throw bad("חסרים ALI_APP_KEY ו-ALI_APP_SECRET ב-Supabase.", { setup: true });
  const s = String(state ?? ""); if (!/^[\w-]{16,80}$/.test(s)) throw bad("bad state");
  return { ok: true, url: `${AE}/oauth/authorize?` + new URLSearchParams({ response_type: "code", force_auth: "true", redirect_uri: CALLBACK, client_id: env("ALI_APP_KEY"), state: s }) };
}
async function finish(code: unknown) {
  const c = String(code ?? ""); if (!/^[\w.-]{4,300}$/.test(c)) throw bad("קוד לא תקין");
  await saveToken(await raw("/auth/token/create", { code: c }));
  return await status();
}

// ---------- products and orders ----------
const idIn = (u: unknown) => String(u ?? "").match(/\/(?:item|i)\/(?:[^/?#]*\/)?(\d{8,20})\.html/)?.[1] ?? null;
async function aliIdOf(variantId: unknown) {
  const { data } = await db.from("variant_private").select("supplier_url,ali_id").eq("variant_id", String(variantId)).maybeSingle();
  const id = idIn(data?.supplier_url) ?? data?.ali_id;
  if (!id) throw bad("אין למוצר הזה קישור ישיר לאליאקספרס");
  return String(id);
}
async function product(id: string) {
  const j = await call("aliexpress.ds.product.get", { product_id: id, ship_to_country: "IL", target_currency: "USD", target_language: "en" });
  const r = j.result;
  if (!r) throw bad(`אליאקספרס: ${j.rsp_msg || "המוצר לא נמצא או לא נשלח לישראל"}`);
  const skus = arr(r.ae_item_sku_info_dtos).map((s: any) => {
    const props = arr(s.ae_sku_property_dtos ?? s.aeop_s_k_u_propertys);
    return {
      attr: String(s.sku_attr ?? s.id ?? ""), id: String(s.sku_id ?? ""),
      name: props.map((p: any) => p.property_value_definition_name || p.sku_property_value).filter(Boolean).join(" · ") || "דגם יחיד",
      price: Number(s.offer_sale_price ?? s.sku_price) || null, stock: Number(s.sku_available_stock ?? s.s_k_u_available_stock ?? s.ipm_sku_stock ?? 0),
      img: props.map((p: any) => p.sku_image).find((x: any) => /^https:\/\//.test(x ?? "")) ?? "",
    };
  });
  return { id, title: cut(r.ae_item_base_info_dto?.subject, 200), onSale: (r.ae_item_base_info_dto?.product_status_type ?? "onSelling") === "onSelling", skus };
}
async function freight(id: string, sku: string, qty: number) {
  const j = await call("aliexpress.ds.freight.query", { queryDeliveryReq: JSON.stringify({ quantity: String(qty), shipToCountry: "IL", productId: id, selectedSkuId: sku, language: "en_US", currency: "USD", locale: "en_US" }) });
  return arr(j.result?.delivery_options).map((d: any) => ({
    code: String(d.code ?? ""), name: d.company || d.code, price: yes(d.free_shipping) ? 0 : Number(d.shipping_fee_cent) || 0,
    min: Number(d.min_delivery_days) || null, max: Number(d.max_delivery_days) || null, tracking: yes(d.tracking),
  })).filter((d: any) => d.code).sort((a: any, b: any) => (Number(b.tracking) - Number(a.tracking)) || a.price - b.price || (a.max ?? 99) - (b.max ?? 99));
}
function cleanItems(x: unknown) {
  const items = (Array.isArray(x) ? x : []).map((i: any) => ({ id: String(i?.id ?? ""), qty: Math.floor(Number(i?.qty)), ship: String(i?.ship ?? "") })).filter((i) => /^[0-9a-f-]{36}$/i.test(i.id) && i.qty >= 1 && i.qty <= 999);
  if (!items.length || items.length > 30 || new Set(items.map((i) => i.id)).size !== items.length) throw bad("הרשימה לא תקינה");
  return items;
}
async function prepare(list: unknown) {
  const items = cleanItems(list), cache = new Map<string, Promise<any>>(), lines: any[] = [];
  const { data: vp } = await db.from("variant_private").select("variant_id,ali_sku").in("variant_id", items.map((i) => i.id));
  for (let n = 0; n < items.length; n += 4) {
    lines.push(...await Promise.all(items.slice(n, n + 4).map(async (i) => {
      const line: any = { id: i.id, qty: i.qty, skus: [], sku: null, ship: [], error: "" };
      try {
        const pid = await aliIdOf(i.id);
        if (!cache.has(pid)) cache.set(pid, product(pid));
        const p = await cache.get(pid)!;
        if (!p.onSale) throw bad("המוצר כבר לא נמכר באליאקספרס");
        line.title = p.title; line.skus = p.skus;
        const want = vp?.find((v: any) => v.variant_id === i.id)?.ali_sku;
        const s = p.skus.find((x: any) => x.attr === want) ?? (p.skus.length === 1 ? p.skus[0] : null);
        if (!s) { line.choose = true; return line; }
        line.sku = s;
        if (s.stock < i.qty) throw bad(s.stock ? `נשארו שם רק ${s.stock}` : "אזל המלאי שם");
        line.ship = await freight(pid, s.id, i.qty);
        if (!line.ship.length) throw bad("אין משלוח של המוצר הזה לישראל");
      } catch (e) { if ((e as any).extra?.reconnect || (e as any).extra?.setup) throw e; line.error = String((e as Error).message); }
      return line;
    })));
  }
  return { ok: true, lines };
}
async function shipTo() {
  const { data } = await db.from("inventory_settings").select("value").eq("id", 1).maybeSingle();
  const a = (data?.value as any)?.ship ?? {};
  const miss = [["name", "שם"], ["phone", "טלפון"], ["street", "רחוב"], ["city", "יישוב"], ["zip", "מיקוד"]].filter(([k]) => !cut(a[k], 100)).map((x) => x[1]);
  if (miss.length) throw bad(`בכתובת למשלוח מאליאקספרס חסר: ${miss.join(", ")}. ממלאים בהגדרות המלאי.`, { address: true });
  const phone = String(a.phone).replace(/\D/g, "").replace(/^972/, "").replace(/^0/, "");
  return { contact_person: cut(a.name, 60), full_name: cut(a.name, 60), phone_country: "+972", mobile_no: phone, address: cut(a.street, 120), ...(a.street2 ? { address2: cut(a.street2, 120) } : {}), city: cut(a.city, 60), province: cut(a.province, 60) || cut(a.city, 60), zip: cut(a.zip, 10), country: "IL", locale: "en_US" };
}
const NOTE = "Please put the products inside an outer bag or carton. Please stick the shipping label only on the outer packaging, with nothing stuck on the product box itself. Thank you!";
async function create(asUser: any, b: any) {
  const key = String(b.key ?? ""); if (!/^[0-9a-f-]{36}$/i.test(key)) throw bad("bad key");
  const items = cleanItems(b.items), addr = await shipTo();
  const { data: vp } = await db.from("variant_private").select("variant_id,ali_sku,cost,product_variants(option,products(name))").in("variant_id", items.map((i) => i.id));
  const lines = [];
  for (const i of items) {
    const v: any = vp?.find((x: any) => x.variant_id === i.id);
    if (v?.ali_sku == null) throw bad("יש מוצר בלי בחירה של הדגם באליאקספרס");
    if (!/^[\w-]{2,80}$/.test(i.ship)) throw bad("יש מוצר בלי שיטת משלוח");
    lines.push({ i, v, req: { product_id: await aliIdOf(i.id), product_count: String(i.qty), sku_attr: v.ali_sku, logistics_service_name: i.ship, order_memo: NOTE } });
  }
  await token(); // connected and valid before anything is written
  const { data: open, error: oe } = await db.from("ali_orders").select("id,status").in("status", ["creating", "unknown"]).gte("created_at", new Date(Date.now() - DAY).toISOString());
  if (oe) throw bad("לא הצלחתי לבדוק הזמנות קודמות, אז לא הזמנתי");
  if (open?.length && b.again !== true) throw bad("ניסיון קודם נגמר בלי תשובה ברורה. לפני שממשיכים, לבדוק באליאקספרס שההזמנה לא נמצאת שם.", { already: true });
  if (open?.some((x: any) => x.status === "creating")) await db.from("ali_orders").update({ status: "unknown" }).eq("status", "creating").lt("created_at", new Date(Date.now() - 180_000).toISOString());
  const { error: ie } = await db.from("ali_orders").insert({ id: key, items: items });
  if (ie) throw bad(ie.code === "23505" ? "ההזמנה הזאת כבר נשלחה. לבדוק בלשונית בדרך או באליאקספרס." : "לא נשמר, אז לא הזמנתי: " + ie.message);
  const mark = (p: Record<string, unknown>) => db.from("ali_orders").update(p).eq("id", key);

  const UNKNOWN = "לא ברור אם ההזמנה נוצרה. לא לנסות שוב לפני שבודקים בהזמנות שלך באליאקספרס.";
  let r: any;
  try {
    r = (await call("aliexpress.ds.order.create", {
      ds_extend_request: JSON.stringify({ payment: { try_to_pay: "false", pay_currency: "USD" } }),
      param_place_order_request4_open_api_d_t_o: JSON.stringify({ out_order_id: key.replace(/-/g, ""), logistics_address: addr, product_items: lines.map((l) => l.req) }),
    }, 90_000)).result;
  } catch (e) {
    const un = !!(e as any).unclear;
    await mark({ status: un ? "unknown" : "failed", error: cut((e as Error).message, 500) });
    throw un ? bad(UNKNOWN, { unknown: true }) : e;
  }
  const nos = arr(r?.order_list).map((x: any) => String(x?.order_id ?? x)).filter((x) => /^\d{8,25}$/.test(x));
  if (!yes(r?.is_success) && r?.error_code) {
    await mark({ status: "failed", error: cut(`${r.error_code} ${r.error_msg ?? ""}`, 500) });
    const T: Record<string, string> = { B_DROPSHIPPER_DELIVERY_ADDRESS_VALIDATE_FAIL: "הכתובת למשלוח לא התקבלה. צריך לתקן אותה בהגדרות המלאי, באנגלית.", DELIVERY_METHOD_NOT_EXIST: "שיטת המשלוח כבר לא זמינה. צריך לרענן ולבחור שוב.", INVENTORY_HOLD_ERROR: "אין שם מספיק מלאי.", PRICE_PAY_CURRENCY_ERROR: "אי אפשר להזמין את המוצרים האלה יחד. צריך לפצל." };
    throw bad(T[r.error_code] ?? `ההזמנה לא נוצרה. אליאקספרס: ${r.error_msg || r.error_code}`);
  }
  if (!nos.length) { await mark({ status: "unknown", error: cut(JSON.stringify(r), 500) }); throw bad(UNKNOWN, { unknown: true }); }
  await mark({ status: "created", order_nos: nos.join(", ") });
  // The order exists now. Nothing below may turn that into an error.
  let po: number | null = null;
  try {
    const { data } = await asUser.rpc("po_create", { p_items: lines.map((l) => ({ variant_id: l.i.id, name: l.v.product_variants?.products?.name ?? "", option: l.v.product_variants?.option ?? "", qty: l.i.qty, cost: l.v.cost })), p_supplier: "AliExpress", p_note: null });
    if (data) { po = data; await db.from("purchase_orders").update({ order_no: nos.join(", ") }).eq("id", data); await mark({ po_id: data }); }
  } catch { /* reported below */ }
  return { ok: true, orders: nos, po };
}

// ---------- tracking ----------
type Seen = { key: string; tracking: string; carrier: string; url: string; status: string; status_text: string; events: { at: string | null; text: string }[]; eta?: string | null };
const iso = (x: unknown) => { const n = Number(x), d = new Date(Number.isFinite(n) && n > 1e11 ? n : String(x ?? "")); return isNaN(+d) || +d < 1e12 ? null : d.toISOString(); };
function fromText(t: string) {
  if (/undeliver|unsuccessful|attempt(ed)? .*fail|fail(ed|ure)|exception|return(ed|ing)? to|refus|lost|damaged/i.test(t)) return "problem";
  if (/ready for (pick|collect)|available for (pick|collect)|awaiting (pick|collect)|(arrived|delivered) (at|to) (the )?(pick|collection|post office)/i.test(t)) return "pickup";
  if (/out for delivery|with (the )?courier for delivery/i.test(t)) return "out";
  if (/\bdelivered\b(?! to (the )?(carrier|airline|local|transport|line))|successfully signed|has been signed/i.test(t)) return "delivered";
  return "transit";
}
async function seeAli(no: string): Promise<Seen> {
  const o = (await call("aliexpress.trade.ds.order.get", { single_order_query: JSON.stringify({ order_id: no }) })).result;
  if (!o) throw bad(`הזמנה ${no} לא נמצאה באליאקספרס`);
  const info = arr(o.logistics_info_list), nums = info.map((l: any) => String(l.logistics_no ?? "")).filter(Boolean);
  const out: Seen = { key: no, tracking: nums.join(", "), carrier: info[0]?.logistics_service ?? "", url: "", status: "created", status_text: "", events: [] };
  const st = String(o.order_status ?? ""), kids = arr(o.child_order_list);
  if (/CANCEL/i.test(st) || (kids.length && kids.every((k: any) => /cancel|closed/i.test(k.end_reason ?? "")))) return { ...out, status: "cancelled", status_text: "ההזמנה בוטלה באליאקספרס" };
  if (st === "PLACE_ORDER_SUCCESS") return { ...out, status: "unpaid", status_text: "עוד לא שולם" };
  try {
    const d = (await call("aliexpress.ds.order.tracking.get", { ae_order_id: no, language: "en_US" })).result?.data;
    const rows = arr(d?.tracking_detail_line_list);
    out.events = rows.flatMap((l: any) => arr(l.detail_node_list).map((n: any) => ({ at: iso(n.time_stamp), text: cut(n.tracking_detail_desc || n.tracking_name, 200) }))).filter((e) => e.text).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const mails = rows.map((l: any) => String(l.mail_no ?? "")).filter(Boolean);
    out.tracking = [...new Set([...mails, ...(mails.length ? [] : nums)])].join(", ");
    out.carrier = rows[0]?.carrier_name || rows[0]?.cp_name || out.carrier;
    if (/^https:\/\//.test(rows[0]?.cp_website_url ?? "")) out.url = rows[0].cp_website_url;
    out.eta = iso(rows[0]?.eta_time_stamps);
    // Several parcels in one order: "delivered" only when every one of them was.
    const each = rows.map((l: any) => { const e = arr(l.detail_node_list).sort((a: any, b: any) => Number(b.time_stamp) - Number(a.time_stamp))[0]; return e ? fromText(`${e.tracking_detail_desc ?? ""} ${e.tracking_name ?? ""}`) : "created"; });
    const rank = ["problem", "pickup", "out", "transit", "created", "delivered"];
    if (each.length) out.status = rank.find((x) => each.includes(x)) ?? "transit";
  } catch (e) { if ((e as any).extra?.reconnect) throw e; /* no scans yet */ }
  if (out.status === "created" && (o.logistics_status === "SELLER_SEND_GOODS" || st === "WAIT_BUYER_ACCEPT_GOODS")) out.status = "transit";
  if (st === "FINISH" && out.status !== "problem") out.status = "delivered";
  out.status_text = out.events[0]?.text ?? "";
  return out;
}
async function shipper(path: string) {
  const res = await fetch(SHIPPER + path, { headers: { Authorization: `Bearer ${env("SHIPPER_TOKEN")}`, Accept: "application/json" }, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw bad(`Shipper ${res.status}`);
  const j = await res.json(); return j?.data ?? j;
}
const SH: Record<string, string> = { UNKNOWN: "created", CREATED: "created", TRANSIT: "transit", OUT_FOR_DELIVERY: "out", DELIVERED: "delivered", DELIVERY_PROBLEM: "problem", FAILURE: "problem", RETURNED: "problem" };
const tail = (p: unknown) => { const d = String(p ?? "").replace(/\D/g, "").slice(-9); return d.length === 9 ? d : ""; };
async function seeShipper(o: any): Promise<Seen | null> {
  // The same tracking number, or for an order without one, a parcel to the same phone that was booked after the order.
  const q = o.tracking_number || tail(o.phone).slice(-7); if (!q) return null;
  const list = await shipper(`/shipments?per_page=20&search=${encodeURIComponent(q)}`);
  const all = arr(list?.collection ?? list).flatMap((sh: any) => arr(sh?.transactions).filter((t: any) => t?.tracking_number).map((t: any) => ({ sh, t })));
  const hit = all.filter(({ sh, t }) => o.tracking_number ? String(t.tracking_number) === String(o.tracking_number)
    : tail(o.phone) && tail(sh?.address_to?.phone) === tail(o.phone) && +new Date(t.object_created ?? 0) > +new Date(o.created_at))
    .sort((a, b) => String(b.t.object_created).localeCompare(String(a.t.object_created)))[0];
  if (!hit) return null;
  const { t, sh } = hit;
  let events: Seen["events"] = [];
  try { events = arr(await shipper(`/transactions/${encodeURIComponent(t.object_id)}/events`)).map((e: any) => ({ at: iso(e?.date), text: cut([e?.description || e?.code, e?.city].filter(Boolean).join(" · "), 200) })).filter((e) => e.text).sort((a, b) => String(b.at).localeCompare(String(a.at))); } catch { /* optional */ }
  const url = String(t.tracking_url ?? "");
  return { key: String(t.tracking_number), tracking: String(t.tracking_number), carrier: t?.carrier?.name ?? sh?.chosen_rate?.provider?.name ?? "", url: /^https:\/\//.test(url) ? url : "", status: SH[String(t.tracking_status ?? "")] ?? (events.length ? "transit" : "created"), status_text: events[0]?.text ?? "", events };
}

const SAY: Record<string, string> = { created: "מחכה לאיסוף או לשליחה", transit: "בדרך", pickup: "מחכה לך בנקודת איסוף", out: "יוצא למסירה", delivered: "נמסר", problem: "יש בעיה במשלוח", cancelled: "בוטל", unpaid: "עוד לא שולם" };
async function save(kind: string, ref: number, label: string, s: Seen, news: string[]) {
  const { data: old } = await db.from("parcels").select("*").eq("kind", kind).eq("ref_id", ref).eq("key", s.key).maybeSingle();
  const now = new Date().toISOString(), last = s.events.map((e) => e.at).filter(Boolean)[0] ?? null;
  const moved = !!old && (old.status !== s.status || (s.status_text && old.status_text !== s.status_text) || (last && (!old.last_event_at || +new Date(last) > +new Date(old.last_event_at))));
  const row: Record<string, unknown> = { kind, ref_id: ref, key: s.key, tracking: s.tracking || null, carrier: cut(s.carrier, 80) || null, url: s.url || null, status: s.status, status_text: s.status_text || null, events: s.events.slice(0, 15), last_event_at: last, eta: s.eta ?? null, checked_at: now, error: null };
  if (moved) { row.changed_at = now; row.stale_at = null; }
  if ((moved && old.status !== s.status) || (!old && ["problem", "pickup"].includes(s.status))) news.push(`${label}: ${SAY[s.status] ?? s.status}`);
  // Nothing moved for too long: say it once.
  const since = +new Date((moved || !old ? last ?? now : old.changed_at) as string), limit = kind === "customer" ? 7 : 20;
  if (["created", "transit", "out"].includes(s.status) && Date.now() - since > limit * DAY && !(old?.stale_at && !moved)) { row.stale_at = now; news.push(`${label}: אין שינוי כבר ${Math.round((Date.now() - since) / DAY)} ימים`); }
  const { error } = await db.from("parcels").upsert(row, { onConflict: "kind,ref_id,key" });
  if (error) throw new Error(error.message);
}

async function watch(b: any, auto: boolean) {
  const news: string[] = [], problems: string[] = []; let checked = 0;
  const one = b.id != null ? Number(b.id) : null, t0 = Date.now(), late = () => Date.now() - t0 > 110_000;
  const failed = async (kind: string, ref: number, label: string, e: unknown) => { problems.push(`${label}: ${(e as Error).message}`); await db.from("parcels").update({ error: cut((e as Error).message, 200), checked_at: new Date().toISOString() }).eq("kind", kind).eq("ref_id", ref); };

  if (b.kind !== "supplier" && env("SHIPPER_TOKEN")) {
    let q = db.from("orders").select("id,order_number,customer_name,phone,status,delivery,tracking_number,tracking_url,created_at").not("status", "in", "(delivered,cancelled)").eq("delivery", "delivery").gte("created_at", new Date(Date.now() - 120 * DAY).toISOString()).limit(60);
    if (one) q = q.eq("id", one);
    const { data, error } = await q; if (error) throw new Error(error.message);
    for (const o of data ?? []) {
      if (late()) break;
      try {
        const s = await seeShipper(o); if (!s) continue;
        checked++;
        await save("customer", o.id, `משלוח ${o.order_number}`, s, news);
        const p: Record<string, string> = {}; if (!o.tracking_number) p.tracking_number = s.tracking; if (!o.tracking_url && s.url) p.tracking_url = s.url;
        if (Object.keys(p).length) await db.from("orders").update(p).eq("id", o.id);
      } catch (e) { await failed("customer", o.id, `משלוח ${o.order_number}`, e); }
    }
  }
  const a = await authRow();
  if (b.kind !== "customer" && configured() && a?.access_token) {
    let q = db.from("purchase_orders").select("id,order_no,tracking,ordered_at").eq("status", "ordered").not("order_no", "is", null).limit(60);
    if (one) q = q.eq("id", one);
    const { data, error } = await q; if (error) throw new Error(error.message);
    outer: for (const p of data ?? []) {
      const found: string[] = [];
      for (const no of String(p.order_no).split(/[\s,;]+/).filter((x) => /^\d{8,25}$/.test(x)).slice(0, 10)) {
        if (late()) break outer;
        try { const s = await seeAli(no); checked++; if (s.tracking) found.push(...s.tracking.split(", ")); await save("supplier", p.id, `הזמנה מהספק ${no.slice(-5)}`, s, news); }
        catch (e) { await failed("supplier", p.id, `הזמנה מהספק ${no.slice(-5)}`, e); if ((e as any).extra?.reconnect) break outer; }
      }
      const all = [...new Set([...String(p.tracking ?? "").split(/[\s,;]+/).filter(Boolean), ...found])].slice(0, 10).join(", ");
      if (all && all !== (p.tracking ?? "")) await db.from("purchase_orders").update({ tracking: all }).eq("id", p.id);
    }
  }
  if (auto && a?.access_token) {
    // AliExpress ends the permission after about 60 days whatever we do. Say it a week ahead, once.
    await token().catch(() => {});
    const end = a.refresh_expires_at ?? a.expires_at;
    if (end && +new Date(end) - Date.now() < 7 * DAY && !a.warned_at) {
      const msg = "צריך לחדש את החיבור לאליאקספרס: אפליקציית המלאי, הגדרות, חיבור לאליאקספרס. לחיצה אחת.";
      await db.rpc("_send_email", { p_subject: "צריך לחדש את החיבור לאליאקספרס", p_html: `<div dir="rtl">${msg}</div>` });
      await db.from("ali_auth").update({ warned_at: new Date().toISOString() }).eq("id", 1);
      news.push(msg);
    }
  }
  if (auto && news.length) {
    await fetch(`${env("SUPABASE_URL")}/functions/v1/push-send`, { method: "POST", headers: { "Content-Type": "application/json", "x-push-key": (await pushKey()) ?? "" }, body: JSON.stringify({ kind: "parcel", title: "📦 עדכון משלוחים", body: news.join("\n"), url: "stock#coming", tag: "parcel" }), signal: AbortSignal.timeout(20_000) }).catch(() => {});
  }
  console.log("[ali-api] watch", { auto, checked, news: news.length, problems });
  return { ok: true, checked, news, problems };
}
