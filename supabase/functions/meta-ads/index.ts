// Elyashop: the ads that run in Meta (including ads made straight in Ads Manager).
// Only signed-in store admins may call it. It never creates an ad and never touches billing.
// POST { action: "ads", from: "YYYY-MM-DD", to: "YYYY-MM-DD" }
//   -> { ok, account, totals, ads: [...], campaigns: [...], store } : spend, reach, clicks, purchases and messages per ad
//      and per campaign from Meta, next to what the store itself saw: site orders from each ad and WhatsApp chats opened from it.
// POST { action: "set", kind: "campaign"|"adset"|"ad", id, status?: "ACTIVE"|"PAUSED", dailyBudget?: number }
//   -> turns a campaign, ad set or ad on or off, or changes a daily budget (in the account's currency, 5 to 5,000).
//      Only objects in the store's own ad account. Needs ads_management on the token. The admin asks before each change.
// Secrets (Supabase > Edge Functions > Secrets), added by the owner:
//   META_ADS_TOKEN   a token with ads_read (and ads_management to change ads) for the ad account (a System User token is best)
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
    if (body.action === "set") return json(await setObj(body));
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
async function post(path: string, token: string, params: Record<string, string>) {
  const res = await fetch(`${GRAPH}/${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params), signal: AbortSignal.timeout(20_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.error) throw Object.assign(new Error(j?.error?.error_user_msg || j?.error?.message || `Meta ${res.status}`), { code: j?.error?.code });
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
        const a = await graph(id, token, { fields: "id,name,currency,account_status,disable_reason,timezone_name" });
        return { token, tokenName: name, account: a };
      }
      const list = await graph("me/adaccounts", token, { fields: "id,name,currency,account_status,disable_reason,timezone_name", limit: "25" });
      const a = (list.data ?? []).find((x: any) => x.account_status === 1) ?? (list.data ?? [])[0];
      if (a) return { token, tokenName: name, account: a };
      last = "לטוקן אין גישה לאף חשבון מודעות";
    } catch (e) { last = String((e as Error).message || e); }
  }
  return { token: "", tokenName: "", account: null, reason: tries.length ? last : "no_token" };
}

const PURCHASE = ["purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase"];
const MESSAGES = ["onsite_conversion.messaging_conversation_started_7d"];
const VIEW_CONTENT = ["omni_view_content", "view_content", "offsite_conversion.fb_pixel_view_content"];
const ADD_TO_CART = ["omni_add_to_cart", "add_to_cart", "offsite_conversion.fb_pixel_add_to_cart"];
const CHECKOUT = ["omni_initiated_checkout", "initiate_checkout", "offsite_conversion.fb_pixel_initiate_checkout"];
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
    frequency: num(r?.frequency), cpm: num(r?.cpm),
    // video: 3-second plays, watched to 15s or the end (ThruPlay), watched to the very end
    videoViews: pick(r?.actions, ["video_view"]), thruplays: num(r?.video_thruplay_watched_actions?.[0]?.value), videoDone: num(r?.video_p100_watched_actions?.[0]?.value),
    // the way to a sale, from the pixel
    landing: pick(r?.actions, ["landing_page_view", "omni_landing_page_view"]), viewContent: pick(r?.actions, VIEW_CONTENT),
    addToCart: pick(r?.actions, ADD_TO_CART), checkout: pick(r?.actions, CHECKOUT),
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
  const fields = "spend,impressions,reach,frequency,cpm,clicks,inline_link_clicks,inline_link_click_ctr,cost_per_inline_link_click,ctr,cpc,actions,action_values,video_thruplay_watched_actions,video_p100_watched_actions";
  const [adList, ins, tot, camps, sets, cins] = await Promise.all([
    all(`${act}/ads`, c.token, {
      fields: "id,name,status,effective_status,created_time,issues_info,ad_review_feedback,campaign{id,name,objective},adset{id,name},creative{thumbnail_url,image_url,title,body,video_id}",
      limit: "100",
    }, 300),
    all(`${act}/insights`, c.token, { level: "ad", time_range, fields: "ad_id," + fields, limit: "200" }, 1000),
    graph(`${act}/insights`, c.token, { time_range, fields }),
    all(`${act}/campaigns`, c.token, { fields: "id,name,objective,status,effective_status,daily_budget,lifetime_budget,created_time", limit: "100" }, 300),
    all(`${act}/adsets`, c.token, { fields: "id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget", limit: "200" }, 500),
    all(`${act}/insights`, c.token, { level: "campaign", time_range, fields: "campaign_id," + fields, limit: "200" }, 500),
  ]);
  // spend and clicks day by day, for the chart. Not worth failing the whole tab over.
  let daily: any[] = [];
  try {
    daily = (await all(`${act}/insights`, c.token, { time_range, time_increment: "1", fields: "date_start,spend,impressions,inline_link_clicks,actions", limit: "100" }, 400))
      .map((r: any) => ({ day: r.date_start, spend: num(r.spend), impressions: num(r.impressions), clicks: num(r.inline_link_clicks), purchases: pick(r.actions, PURCHASE) }));
  } catch (e) { console.log("[meta-ads] daily", String(e)); }
  const budget = (v: unknown) => v ? Math.round(Number(v)) / 100 : null;
  const byAd = new Map<string, any>(ins.map((r: any) => [String(r.ad_id), r]));
  const list = adList.map((a: any) => {
    const m = metrics(byAd.get(String(a.id)));
    const s = site.get(String(a.id));
    return {
      id: String(a.id), name: String(a.name || ""), status: String(a.effective_status || ""), on: a.status === "ACTIVE", created: a.created_time || null,
      campaign: a.campaign?.name || "", campaignId: String(a.campaign?.id || ""), objective: a.campaign?.objective || "",
      adset: a.adset?.name || "", adsetId: String(a.adset?.id || ""),
      thumb: a.creative?.thumbnail_url || a.creative?.image_url || "", title: a.creative?.title || "", body: String(a.creative?.body || "").slice(0, 300),
      video: !!a.creative?.video_id,
      issues: [...(a.issues_info ?? []).map((x: any) => String(x?.error_summary || x?.error_message || "")),
        ...Object.values(a.ad_review_feedback?.global ?? {}).map((x: any) => String(x || ""))].filter(Boolean).slice(0, 3).map((x: string) => x.slice(0, 200)),
      ...m, siteOrders: s?.orders ?? 0, siteRevenue: Math.round(s?.revenue ?? 0), waChats: chats.get(String(a.id))?.size ?? 0,
    };
  }).filter((a: any) => a.spend > 0 || a.impressions > 0 || a.status === "ACTIVE" || a.siteOrders || a.waChats)
    .sort((x: any, y: any) => (y.status === "ACTIVE" ? 1 : 0) - (x.status === "ACTIVE" ? 1 : 0) || y.spend - x.spend);

  // by campaign: on/off, budget and results in one row, with the ad sets that hold the budget
  const cMetrics = new Map<string, any>(cins.map((r: any) => [String(r.campaign_id), r]));
  const campaigns = camps.map((cp: any) => {
    const id = String(cp.id);
    const mine = list.filter((a: any) => a.campaignId === id);
    const adsets = sets.filter((x: any) => String(x.campaign_id) === id).map((x: any) => ({
      id: String(x.id), name: String(x.name || ""), on: x.status === "ACTIVE", status: String(x.effective_status || ""),
      daily: budget(x.daily_budget), lifetime: budget(x.lifetime_budget),
    }));
    return {
      id, name: String(cp.name || ""), objective: cp.objective || "", on: cp.status === "ACTIVE", status: String(cp.effective_status || ""),
      created: cp.created_time || null, daily: budget(cp.daily_budget), lifetime: budget(cp.lifetime_budget),
      budgetOn: cp.daily_budget || cp.lifetime_budget ? "campaign" : "adset", adsets,
      ...metrics(cMetrics.get(id)),
      siteOrders: mine.reduce((t: number, a: any) => t + a.siteOrders, 0), siteRevenue: mine.reduce((t: number, a: any) => t + a.siteRevenue, 0),
      waChats: mine.reduce((t: number, a: any) => t + a.waChats, 0), ads: mine.length,
    };
  }).filter((cp: any) => cp.spend > 0 || cp.impressions > 0 || cp.status === "ACTIVE" || cp.ads > 0)
    .sort((x: any, y: any) => (y.status === "ACTIVE" ? 1 : 0) - (x.status === "ACTIVE" ? 1 : 0) || y.spend - x.spend);

  return {
    ok: true,
    campaigns,
    account: { id: act, name: c.account.name, currency: c.account.currency, timezone: c.account.timezone_name, status: c.account.account_status, disableReason: c.account.disable_reason ?? 0 },
    via: c.tokenName,
    totals: metrics((tot.data ?? [])[0]),
    daily,
    ads: list,
    store,
  };
}

// Turn a campaign, ad set or ad on or off, or change a daily budget. Only in the store's own ad account.
async function setObj(b: any) {
  const kind = String(b.kind || "");
  if (!["campaign", "adset", "ad"].includes(kind)) throw new Error("סוג לא מוכר");
  const id = String(b.id || "");
  if (!/^\d{6,25}$/.test(id)) throw new Error("מספר לא תקין");
  const c = await connect();
  if (!c.account) throw new Error("אין חיבור לחשבון המודעות");
  const obj = await graph(id, c.token, { fields: kind === "ad" ? "account_id,name,status" : "account_id,name,status,daily_budget,lifetime_budget" });
  if (`act_${obj.account_id}` !== c.account.id) throw new Error("זה לא בחשבון המודעות של החנות");
  const params: Record<string, string> = {};
  if (b.status !== undefined) {
    if (!["ACTIVE", "PAUSED"].includes(b.status)) throw new Error("מצב לא תקין");
    params.status = b.status;
  }
  if (b.dailyBudget !== undefined) {
    if (kind === "ad") throw new Error("למודעה אין תקציב משלה");
    if (!obj.daily_budget) throw new Error(obj.lifetime_budget ? "לזה יש תקציב לכל התקופה, ואותו משנים במנהל המודעות" : "התקציב נמצא ברמה אחרת");
    const v = Math.round(Number(b.dailyBudget) * 100);
    if (!(v >= 500 && v <= 500000)) throw new Error("תקציב יומי בין 5 ל-5,000");
    params.daily_budget = String(v);
  }
  if (!Object.keys(params).length) throw new Error("אין מה לשנות");
  try { await post(id, c.token, params); }
  catch (e) {
    const code = (e as any).code;
    if ([10, 200, 294].includes(Number(code)) || /permission/i.test(String((e as Error).message))) {
      return { ok: false, permission: true, error: "לאסימון אין הרשאה לשנות מודעות. צריך אסימון עם ads_management" };
    }
    throw e;
  }
  console.log("[meta-ads] set", kind, id, JSON.stringify(params), "was", obj.status, obj.daily_budget ?? "");
  return { ok: true, kind, id, ...params };
}
