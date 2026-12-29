// Elyashop: the pickups that are already booked at Shipper and still open, so another parcel can be handed to the same courier.
// Read only: it only lists shipments, never books, changes or charges anything.
// Shipper support (29.12.2026): book the extra shipment as usual and hand it to the courier who comes anyway, at no extra cost.
// POST {} by a signed-in store admin, or by the database (x-push-key)
//   -> { ok, pickups: [{ carrier, from, to, status, name, tracking }] } (from, to: ISO times)
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function allowed(req: Request) {
  const key = req.headers.get("x-push-key");
  if (key) return key === (await admin.rpc("_push_secret", { p_name: "push_key" })).data;
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  let anon = env("SUPABASE_ANON_KEY");
  if (!anon) { try { anon = Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string; } catch { /* ignore */ } }
  const asUser = createClient(env("SUPABASE_URL"), anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  return (await asUser.rpc("is_admin")).data === true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!(await allowed(req))) return json({ error: "forbidden" }, 403);
  try {
    // Shipper's own "paid" filter leaves out shipments that were paid, so read the list as it is and look at each pickup.
    const get = async (page: number) => {
      const res = await fetch(`https://api.shipper-global.com/api/v1/shipments?per_page=50&page=${page}`, {
        headers: { Authorization: `Bearer ${env("SHIPPER_TOKEN")}`, Accept: "application/json" }, signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Shipper ${res.status}`);
      return (await res.json())?.data ?? {};
    };
    const first = await get(1), last = Math.min(4, Number(first?.meta?.last_page) || 1);
    const more = await Promise.all(Array.from({ length: last - 1 }, (_, i) => get(i + 2)));
    const list: any[] = [first, ...more].flatMap((d) => d?.collection ?? []);
    const booked = list.filter((s) => (s?.transactions ?? []).length);
    const pickups = booked.flatMap((s) => {
      const p = s?.pickup, t = s.transactions.find((x: any) => x?.status === "SUCCESS");
      const from = new Date(p?.ready_time ?? ""), to = new Date(p?.close_time ?? p?.ready_time ?? "");
      if (!t || !p || !["PENDING", "CONFIRMED"].includes(p.status) || p.picked_up_at || isNaN(+from) || isNaN(+to) || +to < Date.now()) return [];
      return [{
        carrier: String(t.carrier?.name ?? s?.chosen_rate?.provider?.name ?? ""), from: from.toISOString(), to: to.toISOString(), status: p.status,
        name: [s?.address_to?.first_name, s?.address_to?.last_name].filter(Boolean).join(" "), tracking: String(t.tracking_number ?? ""),
      }];
    }).sort((a, b) => a.from.localeCompare(b.from));
    // For checks from the database only: why a booked shipment is not in the list.
    const debug = req.headers.get("x-push-key") ? booked.map((s) => ({ tx: s.transactions.map((t: any) => [t?.status, t?.carrier?.name, t?.tracking_number]), pickup: s.pickup, details: s.pickup_details })) : undefined;
    return json({ ok: true, seen: list.length, pickups, debug });
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message ?? e) });
  }
});
