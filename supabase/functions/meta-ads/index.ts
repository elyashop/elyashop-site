// Elyashop: the ads that run in Meta (including ads made straight in Ads Manager).
// Only signed-in store admins may call it. Ads it creates are always paused, and it never touches billing.
// POST { action: "ads", from: "YYYY-MM-DD", to: "YYYY-MM-DD" }
//   -> { ok, account, totals, ads: [...], campaigns: [...], store } : spend, reach, clicks, purchases and messages per ad
//      and per campaign from Meta, next to what the store itself saw: site orders from each ad and WhatsApp chats opened from it.
// POST { action: "set", kind: "campaign"|"adset"|"ad", id, status?: "ACTIVE"|"PAUSED", dailyBudget?: number }
//   -> turns a campaign, ad set or ad on or off, or changes a daily budget (in the account's currency, 5 to 5,000).
//      Only objects in the store's own ad account. Needs ads_management on the token. The admin asks before each change.
// POST { action: "targets" } -> { ok, adsets: [...] } : ad sets an ad made in the admin can go into
// POST { action: "campaign", name, goal: "sales"|"traffic", budget, ageMin?, ageMax? }
//   -> { ok, campaignId, adsetId } : a new campaign with one ad set (Israel, daily budget in the account's currency),
//      both PAUSED. It spends nothing until the owner turns it on in the admin.
// POST { action: "create", adsetId, name, media: "image"|"video", url, thumb?, message, headline, description, link }
//   -> makes an ad from a flyer or video made in the admin: uploads it, builds the creative with the link marked
//      (utm_content={{ad.id}}, so orders show which ad brought them) and adds it to the ad set PAUSED. It never turns it on.
// POST { action: "replace", adId, media, url, thumb?, message, headline, description, link }
//   -> puts a new picture or video and new text into an ad that already exists (same ad, same number, same stats).
//      It does not turn the ad on or off: it stays as it was. Meta reviews the change again before it shows.
// POST { action: "end", kind: "campaign"|"ad", id, name, date: "YYYY-MM-DD" | null } -> stop it at the end of that day (Israel time)
// POST { action: "copy", kind, id } -> a paused copy.   POST { action: "remove", kind, id } -> deletes it; must be off first
// POST { action: "search", type: "geo"|"interest", q } -> places in Israel / interests for the audience of a new campaign
// campaign also takes goal "whatsapp", gender, geo[], interests[], end. create also takes dest "whatsapp" with greeting (the ready message).
// With header x-push-key (pg_cron, every hour): { action: "watch" } stops what reached its end date and emails the store
//   when an ad is rejected, the account has a payment problem or the connection to Meta broke. Each problem is emailed once.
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
  const pushKey = req.headers.get("x-push-key");
  if (pushKey) {
    const { data: k } = await admin.rpc("_push_secret", { p_name: "push_key" });
    if (!k || k !== pushKey) return json({ error: "forbidden" }, 403);
    try {
      return json(await watch());
    } catch (err) { console.log("[meta-ads] watch error", String(err)); return json({ error: String((err as Error)?.message ?? err) }, 500); }
  }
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
    if (body.action === "targets") return json(await targets());
    if (body.action === "create") return json(await createAd(body));
    if (body.action === "replace") return json(await replaceAd(body));
    if (body.action === "campaign") return json(await newCampaign(body));
    if (body.action === "end") return json(await setEnd(body));
    if (body.action === "copy") return json(await copyObj(body));
    if (body.action === "remove") return json(await removeObj(body));
    if (body.action === "search") return json(await search(body));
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
  if (!res.ok || j?.error) throw Object.assign(new Error(j?.error?.error_user_msg || j?.error?.message || `Meta ${res.status}`), { code: j?.error?.code, subcode: j?.error?.error_subcode });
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
  // one day: the same numbers hour by hour (in the ad account's time zone), so the chart isn't one big bar
  let hourly: any[] | null = null;
  if (since === until) {
    try {
      hourly = (await all(`${act}/insights`, c.token, { time_range, breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone", fields: "spend,impressions,inline_link_clicks,actions", limit: "100" }, 100))
        .map((r: any) => ({ day: since, hour: Number(String(r.hourly_stats_aggregated_by_advertiser_time_zone || "").slice(0, 2)), spend: num(r.spend), impressions: num(r.impressions), clicks: num(r.inline_link_clicks), purchases: pick(r.actions, PURCHASE) }))
        .filter((r: any) => r.hour >= 0 && r.hour < 24);
    } catch (e) { console.log("[meta-ads] hourly", String(e)); hourly = null; }
  }
  const { data: endRows } = await admin.from("ad_schedules").select("kind,object_id,ends_at").is("done_at", null);
  const ends = new Map<string, string>((endRows ?? []).map((x: any) => [`${x.kind}:${x.object_id}`, x.ends_at]));
  const recent = (t: unknown) => !!t && Date.now() - new Date(String(t)).getTime() < 45 * 864e5;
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
      endsAt: ends.get(`ad:${a.id}`) ?? null,
      ...m, siteOrders: s?.orders ?? 0, siteRevenue: Math.round(s?.revenue ?? 0), waChats: chats.get(String(a.id))?.size ?? 0,
    };
  }).filter((a: any) => a.spend > 0 || a.impressions > 0 || a.status === "ACTIVE" || a.siteOrders || a.waChats || recent(a.created) || a.endsAt)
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
      endsAt: ends.get(`campaign:${id}`) ?? null,
      budgetOn: cp.daily_budget || cp.lifetime_budget ? "campaign" : "adset", adsets,
      ...metrics(cMetrics.get(id)),
      siteOrders: mine.reduce((t: number, a: any) => t + a.siteOrders, 0), siteRevenue: mine.reduce((t: number, a: any) => t + a.siteRevenue, 0),
      waChats: mine.reduce((t: number, a: any) => t + a.waChats, 0), ads: mine.length,
    };
  }).filter((cp: any) => cp.spend > 0 || cp.impressions > 0 || cp.status === "ACTIVE" || cp.ads > 0 || recent(cp.created))
    .sort((x: any, y: any) => (y.status === "ACTIVE" ? 1 : 0) - (x.status === "ACTIVE" ? 1 : 0) || y.spend - x.spend);

  return {
    ok: true,
    campaigns,
    account: { id: act, name: c.account.name, currency: c.account.currency, timezone: c.account.timezone_name, status: c.account.account_status, disableReason: c.account.disable_reason ?? 0 },
    via: c.tokenName,
    totals: metrics((tot.data ?? [])[0]),
    daily,
    hourly,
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

// ---------- ads made in the admin ----------
const SITE_LINK = /^https:\/\/www\.elyashop\.net\/[^\s<>"]*$/;
const mediaOk = (u: string) => u.startsWith(`${env("SUPABASE_URL")}/storage/v1/object/public/product-images/ads/`) && !u.includes("..");
const permissionError = (e: unknown) => [10, 200, 294].includes(Number((e as any)?.code)) || /permission/i.test(String((e as Error)?.message));

async function targets() {
  const c = await connect();
  if (!c.account) return { ok: false, error: "אין חיבור לחשבון המודעות" };
  const act = c.account.id as string;
  const sets = await all(`${act}/adsets`, c.token, {
    fields: "id,name,status,effective_status,destination_type,campaign{id,name,objective,status}",
    filtering: JSON.stringify([{ field: "effective_status", operator: "IN", value: ["ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES"] }]),
    limit: "100",
  }, 300);
  return {
    ok: true,
    adsets: sets.map((x: any) => ({
      id: String(x.id), name: String(x.name || ""), on: x.status === "ACTIVE" && x.campaign?.status === "ACTIVE",
      campaign: String(x.campaign?.name || ""), campaignId: String(x.campaign?.id || ""), objective: String(x.campaign?.objective || ""),
      whatsapp: String(x.destination_type || "") === "WHATSAPP",
    })).sort((a: any, b: any) => Number(b.on) - Number(a.on)),
  };
}

// A new campaign with one ad set, both paused. Sales campaigns optimise for purchases on the site's pixel.
async function newCampaign(b: any) {
  const name = String(b.name || "").trim().slice(0, 100) || `Elyashop · ${new Date().toISOString().slice(0, 10)}`;
  const goal = b.goal === "traffic" ? "traffic" : b.goal === "whatsapp" ? "whatsapp" : "sales";
  const budget = Math.round(Number(b.budget) * 100) / 100;
  if (!(budget >= 5 && budget <= 5000)) throw new Error("התקציב היומי צריך להיות בין 5 ל-5,000");
  const ageMin = Math.min(65, Math.max(18, Math.round(Number(b.ageMin) || 18)));
  const ageMax = Math.min(65, Math.max(ageMin, Math.round(Number(b.ageMax) || 65)));

  const endsAt = b.end ? endOfDay(b.end) : null;
  const targeting = audience(b, ageMin, ageMax);

  const c = await connect();
  if (!c.account) throw new Error("אין חיבור לחשבון המודעות");
  const act = c.account.id as string;
  let pixel = env("META_PIXEL_ID").replace(/\D/g, "");
  if (goal === "sales" && !pixel) {
    const px = await graph(`${act}/adspixels`, c.token, { fields: "id,name", limit: "5" }).catch(() => null);
    pixel = String(px?.data?.[0]?.id || "");
    if (!pixel) throw new Error("לא מצאתי פיקסל בחשבון המודעות, אז אי אפשר קמפיין מכירות. אפשר לבחור קמפיין כניסות לאתר.");
  }

  const camp = await post(`${act}/campaigns`, c.token, {
    name, objective: goal === "sales" ? "OUTCOME_SALES" : goal === "whatsapp" ? "OUTCOME_ENGAGEMENT" : "OUTCOME_TRAFFIC", status: "PAUSED",
    buying_type: "AUCTION", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false",
  });
  try {
    const set: Record<string, string> = {
      name: `${name} · ${(targeting.geo_locations as any).countries ? "ישראל" : "אזורים נבחרים"} ${ageMin}-${ageMax}`, campaign_id: String(camp.id), status: "PAUSED",
      daily_budget: String(Math.round(budget * 100)), billing_event: "IMPRESSIONS", bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      targeting: JSON.stringify(targeting),
    };
    if (goal === "sales") {
      set.optimization_goal = "OFFSITE_CONVERSIONS";
      set.promoted_object = JSON.stringify({ pixel_id: pixel, custom_event_type: "PURCHASE" });
    } else if (goal === "whatsapp") {
      set.optimization_goal = "CONVERSATIONS";
      set.destination_type = "WHATSAPP";
      set.promoted_object = JSON.stringify({ page_id: (await identity(act, c.token)).page });
    } else {
      set.optimization_goal = "LANDING_PAGE_VIEWS";
      set.destination_type = "WEBSITE";
    }
    const adset = await post(`${act}/adsets`, c.token, set);
    console.log("[meta-ads] campaign created", camp.id, "adset", adset.id, goal, budget);
    let endSaved = true;
    if (endsAt) {
      const { error } = await admin.from("ad_schedules").upsert({ kind: "campaign", object_id: String(camp.id), name, ends_at: endsAt, done_at: null });
      endSaved = !error;
    }
    return { ok: true, campaignId: String(camp.id), adsetId: String(adset.id), endSaved };
  } catch (e) {
    // the empty campaign made a moment ago is removed, so nothing half-made stays in the account
    await post(String(camp.id), c.token, { status: "DELETED" }).catch(() => null);
    console.log("[meta-ads] campaign failed", (e as any)?.code, (e as any)?.subcode ?? "", String((e as Error)?.message || e));
    if (Number((e as any)?.subcode) === 2446886) throw new Error("עמוד הפייסבוק של החנות עוד לא מקושר לווטסאפ. מקשרים פעם אחת, ואחרי זה מודעות לווטסאפ נוצרות מכאן.");
    throw e;
  }
}

// The Facebook page (and Instagram account) the ads run as: from the settings, or from an ad that already runs
async function identity(act: string, token: string) {
  let page = env("META_PAGE_ID").trim(), ig = env("META_IG_ID").trim();
  if (!page) {
    const cr = await all(`${act}/adcreatives`, token, { fields: "object_story_spec,effective_object_story_id,instagram_user_id,effective_instagram_media_id", limit: "50" }, 100);
    for (const x of cr) {
      const p = x.object_story_spec?.page_id || String(x.effective_object_story_id || "").split("_")[0];
      if (p && /^\d+$/.test(String(p))) {
        page = String(p);
        ig = ig || String(x.object_story_spec?.instagram_user_id || x.instagram_user_id || "");
        break;
      }
    }
  }
  if (!page) throw new Error("לא מצאתי את עמוד הפייסבוק של החנות. צריך מודעה אחת קיימת בחשבון, או להוסיף את מספר העמוד בהגדרות (META_PAGE_ID).");
  return { page, ig: /^\d+$/.test(ig) ? ig : "" };
}

// What an ad shows, checked: picture or video from the admin's storage, text, and a link to the site
function adInput(b: any) {
  const media = b.media === "video" ? "video" : "image";
  const url = String(b.url || ""), thumb = String(b.thumb || "");
  if (!mediaOk(url) || (media === "video" && !mediaOk(thumb))) throw new Error("הקובץ של המודעה לא נמצא");
  const wa = b.dest === "whatsapp";
  const greeting = String(b.greeting || "").trim().slice(0, 120);
  if (wa && !greeting) throw new Error("חסרה ההודעה המוכנה של הלקוח");
  const link = wa ? "https://api.whatsapp.com/send" : String(b.link || "");
  if (!wa && !SITE_LINK.test(link)) throw new Error("הקישור חייב להוביל לאתר");
  const message = String(b.message || "").trim().slice(0, 2000), headline = String(b.headline || "").trim().slice(0, 120);
  const description = String(b.description || "").trim().slice(0, 120), name = String(b.name || headline || "מודעה מהניהול").trim().slice(0, 100);
  if (!message || !headline) throw new Error("חסרים טקסט או כותרת");
  return { media, url, thumb, link, message, headline, description, name, wa, greeting };
}

// Uploads the picture or video to Meta and makes a creative from it. Returns the creative's id.
async function makeCreative(act: string, token: string, x: ReturnType<typeof adInput>) {
  const who = await identity(act, token);
  const { media, url, thumb, link, message, headline, description, name, wa, greeting } = x;
  const cta = wa ? { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP", link } } : { type: "SHOP_NOW", value: { link } };
  let spec: any;
  if (media === "image") {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error("לא הצלחתי לקרוא את התמונה של המודעה");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 8_000_000) throw new Error("התמונה גדולה מדי");
    let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const up = await post(`${act}/adimages`, token, { bytes: btoa(bin) });
    const hash = (Object.values(up.images ?? {})[0] as any)?.hash;
    if (!hash) throw new Error("מטא לא קיבלה את התמונה");
    spec = { page_id: who.page, link_data: { link, message, name: headline, description, image_hash: hash, call_to_action: cta } };
  } else {
    const up = await post(`${act}/advideos`, token, { file_url: url, name });
    const vid = String(up.id || "");
    if (!vid) throw new Error("מטא לא קיבלה את הסרטון");
    // מטא מעבדת את הסרטון לפני שאפשר להשתמש בו
    let ready = false;
    for (let i = 0; i < 30 && !ready; i++) {
      await new Promise(r => setTimeout(r, 3000));
      const st = await graph(vid, token, { fields: "status" }).catch(() => null);
      const vs = st?.status?.video_status;
      if (vs === "ready") ready = true;
      if (vs === "error") throw new Error("מטא לא הצליחה לעבד את הסרטון");
    }
    if (!ready) throw new Error("מטא עוד מעבדת את הסרטון. נסה שוב בעוד דקה, הוא כבר אצלה.");
    spec = { page_id: who.page, video_data: { video_id: vid, image_url: thumb, message, title: headline, link_description: description, call_to_action: cta } };
  }
  if (who.ig) spec.instagram_user_id = who.ig;
  if (wa) (spec.link_data ?? spec.video_data).page_welcome_message = welcome(greeting);
  const cr = await post(`${act}/adcreatives`, token, {
    name: `${name} · ${new Date().toISOString().slice(0, 10)}`,
    object_story_spec: JSON.stringify(spec),
    ...(wa ? {} : { url_tags: "utm_source=meta&utm_medium=paid&utm_content={{ad.id}}" }),
  });
  return { creativeId: String(cr.id), who };
}
const failure = (what: string, e: unknown) => ({ ok: false, permission: true, error: what,
  detail: `${(e as any)?.code ?? ""}${(e as any)?.subcode ? "/" + (e as any).subcode : ""} ${String((e as Error)?.message || e)}`.trim() });

async function createAd(b: any) {
  const adsetId = String(b.adsetId || "");
  if (!/^\d{6,25}$/.test(adsetId)) throw new Error("לא נבחרה קבוצת מודעות");
  const x = adInput(b);
  const c = await connect();
  if (!c.account) throw new Error("אין חיבור לחשבון המודעות");
  const act = c.account.id as string;
  const set = await graph(adsetId, c.token, { fields: "account_id,name,destination_type" });
  if (`act_${set.account_id}` !== act) throw new Error("קבוצת המודעות לא בחשבון של החנות");
  if (x.wa !== (set.destination_type === "WHATSAPP")) throw new Error(x.wa ? "הקמפיין שנבחר לא מוביל לווטסאפ" : "הקמפיין שנבחר מוביל לווטסאפ ולא לאתר");
  try {
    const { creativeId } = await makeCreative(act, c.token, x);
    const ad = await post(`${act}/ads`, c.token, { name: x.name, adset_id: adsetId, creative: JSON.stringify({ creative_id: creativeId }), status: "PAUSED" });
    console.log("[meta-ads] created", x.media, ad.id, "in", adsetId);
    return { ok: true, adId: String(ad.id), creativeId };
  } catch (e) {
    console.log("[meta-ads] create failed", (e as any)?.code, (e as any)?.subcode ?? "", String((e as Error)?.message || e));
    if (permissionError(e)) return failure("למטא אין הרשאה ליצור את המודעה.", e);
    throw e;
  }
}

// New picture and text in an ad that already exists. Its on/off state and budget are not touched.
async function replaceAd(b: any) {
  const adId = String(b.adId || "");
  if (!/^\d{6,25}$/.test(adId)) throw new Error("מספר מודעה לא תקין");
  const x = adInput(b);
  const c = await connect();
  if (!c.account) throw new Error("אין חיבור לחשבון המודעות");
  const act = c.account.id as string;
  const ad = await graph(adId, c.token, { fields: "account_id,name,status,effective_status" });
  if (`act_${ad.account_id}` !== act) throw new Error("המודעה לא בחשבון של החנות");
  try {
    const { creativeId } = await makeCreative(act, c.token, x);
    await post(adId, c.token, { creative: JSON.stringify({ creative_id: creativeId }) });
    console.log("[meta-ads] replaced creative", adId, "->", creativeId, "status", ad.status);
    return { ok: true, adId, creativeId, status: String(ad.status || "") };
  } catch (e) {
    console.log("[meta-ads] replace failed", (e as any)?.code, (e as any)?.subcode ?? "", String((e as Error)?.message || e));
    if (permissionError(e)) return failure("למטא אין הרשאה לשנות את המודעה.", e);
    throw e;
  }
}

// What opens in WhatsApp after the click: a greeting, and the customer's message ready to send
const welcome = (greeting: string) => ({
  type: "VISUAL_EDITOR", version: 2, landing_screen_type: "welcome_message", media_type: "text",
  text_format: { customer_action_type: "autofill_message", message: { text: "שלום! במה אפשר לעזור?", autofill_message: { content: greeting } } },
});

// ---------- audience ----------
function audience(b: any, ageMin: number, ageMax: number) {
  const keys = (type: string) => (Array.isArray(b.geo) ? b.geo : []).filter((g: any) => g?.type === type && /^\d{1,20}$/.test(String(g.key))).slice(0, 25).map((g: any) => ({ key: String(g.key) }));
  const regions = keys("region"), cities = keys("city");
  const interests = (Array.isArray(b.interests) ? b.interests : []).filter((i: any) => /^\d{5,25}$/.test(String(i?.id))).slice(0, 25).map((i: any) => ({ id: String(i.id), name: String(i.name || "").slice(0, 100) }));
  const t: Record<string, unknown> = {
    geo_locations: regions.length || cities.length ? { ...(regions.length ? { regions } : {}), ...(cities.length ? { cities } : {}) } : { countries: ["IL"] },
    age_min: ageMin, age_max: ageMax, targeting_automation: { advantage_audience: 0 },
  };
  if (b.gender === "male") t.genders = [1];
  if (b.gender === "female") t.genders = [2];
  if (interests.length) t.flexible_spec = [{ interests }];
  return t;
}
async function search(b: any) {
  const q = String(b.q || "").trim().slice(0, 60);
  if (q.length < 2) return { ok: true, items: [] };
  const c = await connect();
  if (!c.account) throw new Error("אין חיבור לחשבון המודעות");
  if (b.type === "geo") {
    const j = await graph("search", c.token, { type: "adgeolocation", q, location_types: '["region","city"]', country_code: "IL", locale: "he_IL", limit: "12" });
    return { ok: true, items: (j.data ?? []).filter((x: any) => x.country_code === "IL" && ["region", "city"].includes(x.type))
      .map((x: any) => ({ type: x.type, key: String(x.key), name: String(x.name || ""), sub: x.type === "region" ? "מחוז" : String(x.region || "") })) };
  }
  const j = await graph("search", c.token, { type: "adinterest", q, locale: "he_IL", limit: "12" });
  return { ok: true, items: (j.data ?? []).map((x: any) => ({ id: String(x.id), name: String(x.name || ""), sub: (x.path ?? []).slice(0, -1).join(" › ") })) };
}

// ---------- end date, copy, delete ----------
// 23:59:59 in Israel on that day, summer or winter time
function endOfDay(d: unknown) {
  const day = ymd(d);
  if (!day) throw new Error("תאריך לא תקין");
  for (const off of ["+03:00", "+02:00"]) {
    const t = new Date(`${day}T23:59:59${off}`);
    if (isNaN(t.getTime())) throw new Error("תאריך לא תקין");
    const seen = t.toLocaleString("en-CA", { timeZone: "Asia/Jerusalem", hour12: false });
    if (seen.startsWith(day) && seen.includes("23:59:59")) {
      if (t.getTime() < Date.now()) throw new Error("התאריך כבר עבר");
      return t.toISOString();
    }
  }
  throw new Error("תאריך לא תקין");
}
async function owned(b: any, kinds: string[]) {
  const kind = String(b.kind || ""), id = String(b.id || "");
  if (!kinds.includes(kind)) throw new Error("סוג לא מוכר");
  if (!/^\d{6,25}$/.test(id)) throw new Error("מספר לא תקין");
  const c = await connect();
  if (!c.account) throw new Error("אין חיבור לחשבון המודעות");
  const obj = await graph(id, c.token, { fields: "account_id,name,status,effective_status" });
  if (`act_${obj.account_id}` !== c.account.id) throw new Error("זה לא בחשבון המודעות של החנות");
  return { kind, id, c, obj };
}
async function setEnd(b: any) {
  const { kind, id, obj } = await owned(b, ["campaign", "ad"]);
  if (b.date === null || b.date === "") {
    const { error } = await admin.from("ad_schedules").delete().eq("kind", kind).eq("object_id", id);
    if (error) throw new Error("השמירה נכשלה");
    return { ok: true, endsAt: null };
  }
  const endsAt = endOfDay(b.date);
  const { error } = await admin.from("ad_schedules").upsert({ kind, object_id: id, name: String(obj.name || "").slice(0, 200), ends_at: endsAt, done_at: null });
  if (error) throw new Error("השמירה נכשלה");
  return { ok: true, endsAt };
}
async function copyObj(b: any) {
  const { kind, id, c } = await owned(b, ["campaign", "ad"]);
  const p: Record<string, string> = { status_option: "PAUSED", rename_options: JSON.stringify({ ...(kind === "campaign" ? { rename_strategy: "ONLY_TOP_LEVEL_RENAME" } : {}), rename_suffix: " · עותק" }) };
  if (kind === "campaign") p.deep_copy = "true";
  const j = await post(`${id}/copies`, c.token, p);
  const newId = String(j.copied_campaign_id || j.copied_ad_id || "");
  console.log("[meta-ads] copied", kind, id, "->", newId);
  return { ok: true, id: newId };
}
async function removeObj(b: any) {
  const { kind, id, c, obj } = await owned(b, ["campaign", "ad"]);
  if (obj.status === "ACTIVE") throw new Error("קודם עוצרים, ורק אז מוחקים");
  await post(id, c.token, { status: "DELETED" });
  await admin.from("ad_schedules").delete().eq("kind", kind).eq("object_id", id);
  console.log("[meta-ads] deleted", kind, id, obj.name);
  return { ok: true };
}

// ---------- every hour ----------
const h = (x: unknown) => String(x ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]!));
const ACCOUNT: Record<number, string> = { 2: "חשבון המודעות הושבת", 3: "יש חוב שלא שולם בחשבון המודעות", 7: "חשבון המודעות בבדיקה של מטא", 8: "יש בעיה בתשלום בחשבון המודעות", 9: "חשבון המודעות בתקופת חסד על תשלום", 100: "חשבון המודעות עומד להיסגר", 101: "חשבון המודעות נסגר" };
async function mail(title: string, lines: string[]) {
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;color:#24323A;max-width:600px"><h2 style="color:#2E6B4A;margin:0 0 8px">${h(title)}</h2>${lines.map((l) => `<p style="margin:6px 0">${h(l)}</p>`).join("")}<p style="margin:20px 0 0"><a href="https://www.elyashop.net/admin#marketing" style="background:#2E6B4A;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">למודעות בניהול</a></p></div>`;
  const { error } = await admin.rpc("_send_email", { p_subject: title, p_html: html });
  if (error) throw new Error("mail: " + error.message);
}
async function watch() {
  const now = new Date().toISOString();
  const found: { key: string; title: string; detail: string }[] = [];
  const stopped: string[] = [];
  const checked = new Set<string>(); // which kinds of problem were really looked at, so the rest are not marked as solved
  const c = await connect();
  if (!c.account) {
    // a passing network error is not worth an email; a rejected token is
    if (c.reason && /token|session|permission|expired|גישה/i.test(c.reason)) found.push({ key: "token", title: "החיבור של החנות למטא הפסיק לעבוד", detail: `צריך לחדש את האסימון (META_ADS_TOKEN). עד אז מודעות עם תאריך סיום לא ייעצרו לבד. מטא ענתה: ${String(c.reason).slice(0, 200)}` });
  } else {
    checked.add("token");
    const { data: due, error: dueErr } = await admin.from("ad_schedules").select("*").is("done_at", null).lte("ends_at", now);
    if (dueErr) throw new Error(dueErr.message);
    checked.add("end");
    for (const x of due ?? []) {
      try {
        const o = await graph(x.object_id, c.token, { fields: "account_id,name,status" });
        if (`act_${o.account_id}` !== c.account.id) throw new Error("לא בחשבון של החנות");
        if (o.status === "ACTIVE") { await post(x.object_id, c.token, { status: "PAUSED" }); stopped.push(`${x.kind === "campaign" ? "הקמפיין" : "המודעה"} "${o.name}" הגיע לתאריך הסיום ונעצר.`); }
        await admin.from("ad_schedules").update({ done_at: now }).eq("kind", x.kind).eq("object_id", x.object_id);
      } catch (e) { found.push({ key: `end:${x.object_id}`, title: `לא הצלחתי לעצור את "${x.name}" בתאריך הסיום`, detail: `כדאי לעצור ידנית בניהול. אנסה שוב כל שעה. מטא ענתה: ${String((e as Error).message).slice(0, 200)}` }); }
    }
    checked.add("account");
    const st = Number(c.account.account_status);
    if (st && st !== 1) found.push({ key: `account:${st}`, title: ACCOUNT[st] || "יש בעיה בחשבון המודעות", detail: "המודעות לא ירוצו עד שזה יסודר. את זה מסדרים רק במטא, תחת תשלומים ואיכות החשבון." });
    try {
      const bad = await all(`${c.account.id}/ads`, c.token, { fields: "id,name,effective_status,issues_info,ad_review_feedback", filtering: JSON.stringify([{ field: "effective_status", operator: "IN", value: ["DISAPPROVED", "WITH_ISSUES", "PENDING_BILLING_INFO"] }]), limit: "100" }, 200);
      checked.add("ad");
      for (const a of bad) {
        const why = [...(a.issues_info ?? []).map((x: any) => x?.error_summary || x?.error_message), ...Object.values(a.ad_review_feedback?.global ?? {})].filter(Boolean).map(String).slice(0, 3).join(" · ").slice(0, 400);
        const what = a.effective_status === "DISAPPROVED" ? "נדחתה" : a.effective_status === "PENDING_BILLING_INFO" ? "מחכה לאמצעי תשלום" : "לא רצה בגלל בעיה";
        found.push({ key: `ad:${a.id}:${a.effective_status}`, title: `המודעה "${a.name}" ${what}`, detail: why || "מטא לא פירטה סיבה." });
      }
    } catch (e) { console.log("[meta-ads] watch ads", String(e)); }
  }
  const { data: known, error } = await admin.from("ad_alerts").select("key");
  if (error) throw new Error(error.message);
  const have = new Set((known ?? []).map((x: any) => x.key));
  const fresh = found.filter((f) => !have.has(f.key));
  if (stopped.length) await mail("מודעות שהסתיימו", stopped).catch((e) => console.log("[meta-ads]", String(e)));
  if (fresh.length) {
    await mail(fresh.length === 1 ? fresh[0].title : `${fresh.length} דברים דורשים טיפול במודעות`, fresh.map((f) => fresh.length === 1 ? f.detail : `${f.title}. ${f.detail}`));
    await admin.from("ad_alerts").insert(fresh.map((f) => ({ key: f.key, title: f.title })));
  }
  // solved: forgotten, so that if it happens again there is a new email
  const gone = [...have].filter((k) => checked.has(String(k).split(":")[0]) && !found.some((f) => f.key === k));
  if (gone.length) await admin.from("ad_alerts").delete().in("key", gone);
  return { ok: true, connected: !!c.account, stopped: stopped.length, problems: found.length, emailed: fresh.length };
}
