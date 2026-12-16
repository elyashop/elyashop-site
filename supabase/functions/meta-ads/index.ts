// Elyashop: the ads that run in Meta (including ads made straight in Ads Manager), read only.
// Only signed-in store admins may call it. Nothing here creates, changes or pays for an ad.
// POST { action: "ads", from: "YYYY-MM-DD", to: "YYYY-MM-DD" }
//   -> { ok, account, totals, ads: [...], siteOrders } : spend, reach, clicks, purchases and messages per ad from Meta,
//      next to what the store itself saw: site orders that came from each ad and WhatsApp chats opened from it.
// Secrets (Supabase > Edge Functions > Secrets), added by the owner:
//   META_ADS_TOKEN   a token with ads_read for the ad account (a System User token from Business Settings is best)
//   META_AD_ACCOUNT  optional: act_1234567890. Without it the first ad account the token sees is used.
// With no META_ADS_TOKEN it tries META_CAPI_TOKEN and then WA_ACCESS_TOKEN, in case one of them already has ads_read.
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const GRAPH = `https://graph.facebook.com/${env("META_GRAPH_VERSION") || "v23.0"}`;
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
    if (body.action === "ads") return json(await ads(body));
    return json({ error: "unknown action" }, 400);
  } catch (err) {
    console.log("[meta-ads] error", String(err));
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});

const ymd = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? "")) ? String(s) : "";

async function graph(path: string, token: string, params: Record<string, string> = {}) {
  const u = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.error) throw Object.assign(new Error(j?.error?.message || `Meta ${res.status}`), { code: j?.error?.code });
  return j;
}
async function all(path: string, token: string, params: Record<string, string>, max = 500) {
  const out: any[] = [];
  let j = await graph(path, token, params);
  out.push(...(j.data ?? []));
  while (j?.paging?.next && out.length < max) {
    const res = await fetch(j.paging.next, { signal: AbortSignal.timeout(20_000) });
    j = await res.json().catch(() => ({}));
    if (j?.error) break;
    out.push(...(j.data ?? []));
  }
  return out;
}

// Which token can read the ad account? Returns the first that works.
async function connect() {
  const tries = [["META_ADS_TOKEN", env("META_ADS_TOKEN")], ["META_CAPI_TOKEN", env("META_CAPI_TOKEN")], ["WA_ACCESS_TOKEN", env("WA_ACCESS_TOKEN")]]
    .filter(([, t]) => t);
  const fixed = env("META_AD_ACCOUNT").trim();
  let last = "";
  for (const [name, token] of tries) {
    try {
      if (fixed) {
        const id = fixed.startsWith("act_") ? fixed : `act_${fixed.replace(/\D/g, "")}`;
        const a = await graph(id, token, { fields: "id,name,currency,account_status,timezone_name" });
        return { token, tokenName: name, account: a };
      }
      const list = await graph("me/adaccounts", token, { fields: "id,name,currency,account_status,timezone_name", limit: "25" });
      const a = (list.data ?? []).find((x: any) => x.account_status === 1) ?? (list.data ?? [])[0];
      if (a) return { token, tokenName: name, account: a };
      last = "לטוקן אין גישה לאף חשבון מודעות";
    } catch (e) { last = String((e as Error).message || e); }
  }
  return { token: "", tokenName: "", account: null, reason: tries.length ? last : "no_token" };
}

const PURCHASE = ["purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase"];
const MESSAGES = ["onsite_conversion.messaging_conversation_started_7d"];
const pick = (arr: any[] | undefined, types: string[]) => {
  let best = 0;
  for (const t of types) { const a = (arr ?? []).find((x: any) => x.action_type === t); if (a) best = Math.max(best, Number(a.value) || 0); }
  return best;
};
const num = (v: unknown) => Number(v) || 0;
function metrics(r: any) {
  return {
    spend: num(r?.spend), impressions: num(r?.impressions), reach: num(r?.reach),
    clicks: num(r?.inline_link_clicks || r?.clicks), ctr: num(r?.inline_link_click_ctr || r?.ctr), cpc: num(r?.cost_per_inline_link_click || r?.cpc),
    purchases: pick(r?.actions, PURCHASE), purchaseValue: pick(r?.action_values, PURCHASE), messages: pick(r?.actions, MESSAGES),
  };
}

async function ads(b: any) {
  const since = ymd(b.from), until = ymd(b.to);
  if (!since || !until) throw new Error("טווח תאריכים לא תקין");
  const fromIso = new Date(since + "T00:00:00+02:00").toISOString();
  const toIso = new Date(new Date(until + "T00:00:00+02:00").getTime() + 864e5).toISOString();

  // What the store saw itself, also when Meta is not connected
  const [{ data: orders }, { data: refs }] = await Promise.all([
    admin.from("orders").select("order_number,total,status,source,created_at").like("source", "meta%")
      .gte("created_at", fromIso).lt("created_at", toIso).neq("status", "cancelled").limit(2000),
    admin.from("wa_messages").select("phone,meta").eq("direction", "in").not("meta->referral", "is", null)
      .gte("created_at", fromIso).lt("created_at", toIso).limit(3000),
  ]);
  const site = new Map<string, { orders: number; revenue: number }>();
  let metaOrders = 0, metaRevenue = 0;
  for (const o of (orders ?? []) as any[]) {
    metaOrders++; metaRevenue += num(o.total);
    const m = /^meta\.(\d{6,25})$/.exec(String(o.source || ""));
    if (!m) continue;
    const s = site.get(m[1]) ?? { orders: 0, revenue: 0 };
    s.orders++; s.revenue += num(o.total); site.set(m[1], s);
  }
  const chats = new Map<string, Set<string>>();
  for (const r of (refs ?? []) as any[]) {
    const id = String(r.meta?.referral?.source_id ?? "");
    if (!/^\d{6,25}$/.test(id)) continue;
    if (!chats.has(id)) chats.set(id, new Set());
    chats.get(id)!.add(r.phone);
  }
  const store = { orders: metaOrders, revenue: Math.round(metaRevenue), withAdId: [...site.values()].reduce((a, x) => a + x.orders, 0), chats: [...chats.values()].reduce((a, x) => a + x.size, 0) };

  const c = await connect();
  if (!c.account) return { ok: false, setup: true, reason: c.reason === "no_token" ? "no_token" : "no_access", detail: c.reason === "no_token" ? "" : String(c.reason || "").slice(0, 200), store };

  const act = c.account.id as string;
  const time_range = JSON.stringify({ since, until });
  const fields = "spend,impressions,reach,clicks,inline_link_clicks,inline_link_click_ctr,cost_per_inline_link_click,ctr,cpc,actions,action_values";
  const [adList, ins, tot] = await Promise.all([
    all(`${act}/ads`, c.token, {
      fields: "id,name,effective_status,created_time,campaign{name,objective},adset{name},creative{thumbnail_url,image_url,title,body}",
      limit: "100",
    }, 300),
    all(`${act}/insights`, c.token, { level: "ad", time_range, fields: "ad_id," + fields, limit: "200" }, 1000),
    graph(`${act}/insights`, c.token, { time_range, fields }),
  ]);
  const byAd = new Map<string, any>(ins.map((r: any) => [String(r.ad_id), r]));
  const list = adList.map((a: any) => {
    const m = metrics(byAd.get(String(a.id)));
    const s = site.get(String(a.id));
    return {
      id: String(a.id), name: String(a.name || ""), status: String(a.effective_status || ""), created: a.created_time || null,
      campaign: a.campaign?.name || "", objective: a.campaign?.objective || "", adset: a.adset?.name || "",
      thumb: a.creative?.thumbnail_url || a.creative?.image_url || "", title: a.creative?.title || "", body: String(a.creative?.body || "").slice(0, 300),
      ...m, siteOrders: s?.orders ?? 0, siteRevenue: Math.round(s?.revenue ?? 0), waChats: chats.get(String(a.id))?.size ?? 0,
    };
  }).filter((a: any) => a.spend > 0 || a.impressions > 0 || a.status === "ACTIVE" || a.siteOrders || a.waChats)
    .sort((x: any, y: any) => (y.status === "ACTIVE" ? 1 : 0) - (x.status === "ACTIVE" ? 1 : 0) || y.spend - x.spend);

  return {
    ok: true,
    account: { id: act, name: c.account.name, currency: c.account.currency, timezone: c.account.timezone_name, status: c.account.account_status },
    via: c.tokenName,
    totals: metrics((tot.data ?? [])[0]),
    ads: list,
    store,
  };
}
