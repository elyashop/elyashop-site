// Elyashop: site visits from Google Analytics 4, for the admin dashboard. Read-only.
// Only signed-in store admins may call it.
// POST { from: "YYYY-MM-DD", to: "YYYY-MM-DD" }
//   -> { ok, totals, prev, daily: [...] (by hour when from === to), pages: [...], sources: [...], devices: [...], cities: [...], live }
//   or { ok: false, setup: true, error } when the secrets below are missing.
// Secrets (Supabase > Edge Functions > Secrets), added by the owner:
//   GA_SERVICE_ACCOUNT  the whole JSON key of a Google Cloud service account (with Analytics Data API turned on).
//                       Its client_email is added as a Viewer on the GA4 property.
//   GA_PROPERTY_ID      the GA4 property number (Admin > Property details), digits only.
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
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

  let body: any = {};
  try { body = await req.json(); } catch { /* empty body is fine */ }
  try {
    return json(await report(body));
  } catch (err) {
    console.log("[ga-report] error", String((err as Error)?.message ?? err));
    return json({ ok: false, error: String((err as Error)?.message ?? err) }, 200);
  }
});

const ymd = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? "")) ? String(s) : "";
const day = 864e5;

let cached: { token: string; exp: number } | null = null;
const b64url = (b: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b as ArrayBuffer);
  let s = ""; bytes.forEach(c => s += String.fromCharCode(c));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
async function accessToken(sa: { client_email: string; private_key: string; token_uri?: string }) {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const aud = sa.token_uri || "https://oauth2.googleapis.com/token";
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/analytics.readonly", aud, iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`));
  const res = await fetch(aud, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${b64url(sig)}` }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`גוגל לא אישרה את מפתח השירות (${j.error_description || j.error || res.status})`);
  cached = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return cached.token;
}

async function ga(path: string, token: string, payload: unknown) {
  const res = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${env("GA_PROPERTY_ID").replace(/\D/g, "")}:${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(20_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.error) {
    const m = String(j?.error?.message || res.status);
    if (j?.error?.status === "PERMISSION_DENIED") throw new Error(`לחשבון השירות אין גישה לנכס ב-GA. צריך להוסיף אותו כ-Viewer בנכס. (${m})`);
    throw new Error(`Google Analytics: ${m}`);
  }
  return j;
}

const num = (v: unknown) => Number(v) || 0;
const rows = (r: any) => (r?.rows ?? []).map((x: any) => ({ d: (x.dimensionValues ?? []).map((v: any) => v.value), m: (x.metricValues ?? []).map((v: any) => num(v.value)) }));

async function report(body: any) {
  let sa: any = null;
  try { sa = JSON.parse(env("GA_SERVICE_ACCOUNT") || "null"); } catch { /* bad json */ }
  const prop = env("GA_PROPERTY_ID").replace(/\D/g, "");
  if (!sa?.client_email || !sa?.private_key || !prop) {
    return { ok: false, setup: true, missing: [!sa?.client_email || !sa?.private_key ? "GA_SERVICE_ACCOUNT" : "", !prop ? "GA_PROPERTY_ID" : ""].filter(Boolean), error: "Google Analytics עוד לא מחובר" };
  }
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
  const to = ymd(body.to) || today;
  const from = ymd(body.from) || new Date(Date.parse(to) - 29 * day).toISOString().slice(0, 10);
  const span = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / day) + 1);
  const prevTo = new Date(Date.parse(from) - day).toISOString().slice(0, 10);
  const prevFrom = new Date(Date.parse(from) - span * day).toISOString().slice(0, 10);
  const range = [{ startDate: from, endDate: to }];
  const hourly = from === to; // one day: visitors by hour, for the chart
  const totalsMetrics = [{ name: "activeUsers" }, { name: "newUsers" }, { name: "sessions" }, { name: "screenPageViews" }, { name: "engagementRate" }, { name: "averageSessionDuration" }];

  const token = await accessToken(sa);
  const [batch, live] = await Promise.all([
    ga("batchRunReports", token, {
      requests: [
        { dateRanges: [{ startDate: from, endDate: to }, { startDate: prevFrom, endDate: prevTo }], metrics: totalsMetrics },
        { dateRanges: range, dimensions: [{ name: hourly ? "dateHour" : "date" }], metrics: [{ name: "activeUsers" }, { name: "sessions" }], orderBys: [{ dimension: { dimensionName: hourly ? "dateHour" : "date" } }], limit: 400 },
        { dateRanges: range, dimensions: [{ name: "pagePath" }], metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }], orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }], limit: 10 },
        { dateRanges: range, dimensions: [{ name: "sessionSource" }, { name: "sessionMedium" }], metrics: [{ name: "sessions" }, { name: "activeUsers" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 10 },
        { dateRanges: range, dimensions: [{ name: "deviceCategory" }], metrics: [{ name: "activeUsers" }], orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }], limit: 5 },
      ],
    }),
    ga("runRealtimeReport", token, { metrics: [{ name: "activeUsers" }] }).catch(() => null),
  ]);
  const [tot, daily, pages, sources, devices] = batch.reports ?? [];
  const pick = (r: any, idx: number) => {
    // with two date ranges GA adds a dateRange dimension ("date_range_0" / "date_range_1")
    const row = (r?.rows ?? []).find((x: any) => (x.dimensionValues?.[0]?.value ?? "date_range_0") === `date_range_${idx}`) ?? (idx === 0 && !r?.rows?.[0]?.dimensionValues ? r?.rows?.[0] : null);
    const m = (row?.metricValues ?? []).map((v: any) => num(v.value));
    return { users: m[0] ?? 0, newUsers: m[1] ?? 0, sessions: m[2] ?? 0, views: m[3] ?? 0, engagement: m[4] ?? 0, avgSec: m[5] ?? 0 };
  };
  return {
    ok: true, from, to, prevFrom, prevTo,
    totals: pick(tot, 0), prev: pick(tot, 1),
    daily: rows(daily).map((x: any) => ({ date: `${x.d[0].slice(0, 4)}-${x.d[0].slice(4, 6)}-${x.d[0].slice(6, 8)}`, ...(hourly ? { hour: Number(x.d[0].slice(8, 10)) } : {}), users: x.m[0], sessions: x.m[1] })),
    hourly,
    pages: rows(pages).map((x: any) => ({ path: x.d[0], views: x.m[0], users: x.m[1] })),
    sources: rows(sources).map((x: any) => ({ source: x.d[0], medium: x.d[1], sessions: x.m[0], users: x.m[1] })),
    devices: rows(devices).map((x: any) => ({ device: x.d[0], users: x.m[0] })),
    live: live ? num(live?.rows?.[0]?.metricValues?.[0]?.value) : null,
  };
}
