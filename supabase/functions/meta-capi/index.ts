// Elyashop: sends each new website order to Meta's Conversions API as a Purchase event,
// next to the browser pixel. event_id = order number, the same eventID the pixel sends, so Meta counts it once.
// Called by the database (trigger orders_meta_capi, header x-push-key) right after an order gets its number.
// Secrets (Supabase > Edge Functions > Secrets): META_CAPI_TOKEN (from Events Manager). Optional: META_PIXEL_ID,
// META_TEST_EVENT_CODE (only while testing in Events Manager > Test events; remove it after).
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const PIXEL = env("META_PIXEL_ID") || "1201545642217530";
const GRAPH = `https://graph.facebook.com/${env("META_GRAPH_VERSION") || "v23.0"}`;
const SITE = "https://www.elyashop.net";
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();
// Israeli phone -> 972XXXXXXXXX (digits only), as Meta wants before hashing
function phone(p: unknown) {
  let d = String(p ?? "").replace(/\D/g, "");
  if (d.startsWith("0")) d = "972" + d.slice(1);
  return d.length >= 11 ? d : "";
}

async function send(orderId: number) {
  const token = env("META_CAPI_TOKEN");
  if (!token) return { skipped: "no META_CAPI_TOKEN secret yet" };

  const { data: o, error } = await db.from("orders").select("*").eq("id", orderId).maybeSingle();
  if (error || !o) return { skipped: "order not found" };
  if (!o.order_number) return { skipped: "order has no number yet" };
  if (o.meta_capi_sent_at) return { skipped: "already sent" };
  const ctx = o.meta_ctx ?? null;
  // Only orders placed on the website (place_order saves meta_ctx). Orders typed in the admin are left out.
  if (!ctx) return { skipped: "not a website order" };

  const ud: Record<string, unknown> = { country: [await sha256("il")] };
  const ph = phone(o.phone);
  if (ph) { ud.ph = [await sha256(ph)]; ud.external_id = [await sha256(ph)]; }
  if (o.email) ud.em = [await sha256(norm(o.email))];
  const parts = norm(o.customer_name).split(/\s+/).filter(Boolean);
  if (parts[0]) ud.fn = [await sha256(parts[0])];
  if (parts.length > 1) ud.ln = [await sha256(parts[parts.length - 1])];
  if (o.city) ud.ct = [await sha256(norm(o.city).replace(/\s+/g, ""))];
  if (ctx.ip) ud.client_ip_address = String(ctx.ip);
  if (ctx.ua) ud.client_user_agent = String(ctx.ua);
  if (ctx.fbp) ud.fbp = String(ctx.fbp);
  if (ctx.fbc) ud.fbc = String(ctx.fbc);

  const items = Array.isArray(o.items) ? o.items : [];
  const contents = items.map((i: any) => ({ id: String(i.sku || i.variant_id), quantity: Number(i.qty) || 1, item_price: Number(i.price) }));
  const event = {
    event_name: "Purchase",
    event_time: Math.floor(new Date(o.created_at).getTime() / 1000),
    event_id: String(o.order_number),
    event_source_url: typeof ctx.url === "string" && ctx.url.startsWith(SITE) ? ctx.url : `${SITE}/checkout`,
    action_source: "website",
    user_data: ud,
    custom_data: {
      currency: "ILS",
      value: Number(o.total),
      content_type: "product",
      content_ids: contents.map((c) => c.id),
      contents,
      num_items: contents.reduce((n, c) => n + c.quantity, 0),
      order_id: String(o.order_number),
    },
  };
  const body: Record<string, unknown> = { data: [event], access_token: token };
  if (env("META_TEST_EVENT_CODE")) body.test_event_code = env("META_TEST_EVENT_CODE");

  const res = await fetch(`${GRAPH}/${PIXEL}/events`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  const out = await res.json().catch(() => ({}));
  const result = res.ok ? `ok ${out.events_received ?? ""}`.trim() : `error ${res.status}: ${JSON.stringify(out?.error?.message ?? out).slice(0, 300)}`;
  // A test event is not the real one, so only a live send is marked as sent.
  await db.from("orders").update({
    meta_capi_result: result,
    ...(res.ok && !body.test_event_code ? { meta_capi_sent_at: new Date().toISOString() } : {}),
  }).eq("id", o.id);
  if (!res.ok) console.log("[meta-capi]", o.order_number, result);
  return { order: o.order_number, result };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const pushKey = req.headers.get("x-push-key") ?? "";
  const { data: key } = await db.rpc("_push_secret", { p_name: "push_key" });
  if (!key || !pushKey || !safeEqual(String(key), pushKey)) return new Response("forbidden", { status: 403 });
  let orderId = 0;
  try { orderId = Number((await req.json())?.order_id) || 0; } catch { /* bad body */ }
  if (!orderId) return json({ error: "order_id missing" }, 400);
  try { return json(await send(orderId)); }
  catch (e) { console.log("[meta-capi] failed", String((e as Error)?.stack ?? e)); return json({ error: "failed" }, 500); }
});
