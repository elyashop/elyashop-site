// Elyashop: sends Web Push notifications to the store owner's installed admin app.
// POST from the database (header x-push-key): { kind, title, body, url, tag }
// POST from a signed-in admin (Authorization: Bearer <jwt>): { action: "test" } -> a test notification to that admin's devices
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const secret = async (name: string) => (await db.rpc("_push_secret", { p_name: name })).data as string | null;

let vapidReady = false;
async function setupVapid() {
  if (vapidReady) return;
  const [pub, priv] = await Promise.all([secret("push_vapid_public"), secret("push_vapid_private")]);
  if (!pub || !priv) throw new Error("vapid keys missing");
  webpush.setVapidDetails("mailto:elyashop.service@gmail.com", pub, priv);
  vapidReady = true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }

  let userId: string | null = null;
  const key = req.headers.get("x-push-key");
  if (key) {
    if (key !== await secret("push_key")) return json({ error: "forbidden" }, 403);
  } else {
    const auth = req.headers.get("Authorization") ?? "";
    const { data: u } = await db.auth.getUser(auth.replace(/^Bearer /, ""));
    if (!u?.user) return json({ error: "צריך להתחבר" }, 401);
    const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY") || Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string, {
      global: { headers: { Authorization: auth } }, auth: { persistSession: false },
    });
    const { data: isAdmin } = await asUser.rpc("is_admin");
    if (isAdmin !== true) return json({ error: "רק מנהל החנות" }, 403);
    userId = u.user.id;
    b = { kind: "test", title: "✅ ההתראות עובדות", body: "ככה ייראו התראות על הזמנות והודעות חדשות.", url: "admin", tag: "test" };
  }

  await setupVapid();
  let q = db.from("push_subscriptions").select("id,endpoint,p256dh,auth,prefs");
  if (userId) q = q.eq("user_id", userId);
  const { data: subs, error } = await q;
  if (error) return json({ error: error.message }, 500);

  const payload = JSON.stringify({
    title: String(b.title ?? "Elyashop").slice(0, 120),
    body: String(b.body ?? "").slice(0, 300),
    url: String(b.url ?? "admin"),
    tag: String(b.tag ?? b.kind ?? "elyashop"),
  });
  let sent = 0, gone = 0, failed = 0;
  await Promise.all((subs ?? []).filter((s: any) => b.kind === "test" || s.prefs?.[b.kind] !== false).map(async (s: any) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 24 * 3600, urgency: "high" });
      sent++;
      await db.from("push_subscriptions").update({ last_ok_at: new Date().toISOString() }).eq("id", s.id);
    } catch (err: any) {
      if (err?.statusCode === 404 || err?.statusCode === 410) { gone++; await db.from("push_subscriptions").delete().eq("id", s.id); }
      else { failed++; console.log("[push] failed", err?.statusCode, String(err?.body ?? err).slice(0, 300)); }
    }
  }));
  console.log("[push]", b.kind, { sent, gone, failed });
  return json({ sent, gone, failed });
});
