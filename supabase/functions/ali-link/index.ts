// Elyashop: turns any AliExpress link (also the short a.aliexpress.com / s.click links that the app's Share button gives)
// into the product's direct link, https://www.aliexpress.com/item/<id>.html, which opens the product itself in the AliExpress app.
// Only signed-in store admins may call it. It only reads AliExpress pages and redirects: it never logs in, buys or changes anything.
// POST { url } -> { ok, id, url, via } | { ok: false, error }
//   via "redirect": the id came from the link itself or its redirect (certain). via "page": found inside the page text (check it).
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// רק אתרים של אליאקספרס
const ALI_HOST = /(^|\.)aliexpress\.(com|us|ru)$|(^|\.)aliexpress\.[a-z]{2,3}(\.[a-z]{2})?$/i;
const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

function findId(s: string): string | null {
  let t = s;
  for (let i = 0; i < 4; i++) {
    const m = t.match(/\/item\/(?:[^/?#"']*\/)?(\d{8,20})\.html/i)
      || t.match(/\/i\/(\d{8,20})\.html/i)
      || t.match(/[?&;](?:productIds?|itemId|item_id|objectId)=(\d{8,20})/i)
      || t.match(/["'](?:productId|itemId)["']\s*:\s*["']?(\d{8,20})/i);
    if (m) return m[1];
    let d = t;
    try { d = decodeURIComponent(t); } catch { /* keep */ }
    if (d === t) break;
    t = d;
  }
  return null;
}

async function resolve(start: URL): Promise<{ id: string; via: "redirect" | "page" } | null> {
  let u = start;
  for (let hop = 0; hop < 8; hop++) {
    if (!ALI_HOST.test(u.hostname) || u.protocol !== "https:" && u.protocol !== "http:") return null;
    const id = findId(u.href);
    if (id) return { id, via: "redirect" };
    const res = await fetch(u.href, { redirect: "manual", headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.8" }, signal: AbortSignal.timeout(8000) });
    const loc = res.headers.get("location");
    if (loc) {
      await res.body?.cancel();
      const idInLoc = findId(loc);
      if (idInLoc) return { id: idInLoc, via: "redirect" };
      u = new URL(loc, u);
      continue;
    }
    // אין הפניה: מחפשים את מספר המוצר בתוך הדף (חלק מהקישורים הקצרים מפנים דרך JavaScript)
    const text = (await res.text()).slice(0, 400_000);
    const inPage = findId(text);
    return inPage ? { id: inPage, via: "page" } : null;
  }
  return null;
}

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
  const raw = String(body?.url ?? "").trim().match(/https?:\/\/[^\s<>"']+/i)?.[0];
  if (!raw) return json({ ok: false, error: "לא נמצא קישור" });
  let u: URL;
  try { u = new URL(raw); } catch { return json({ ok: false, error: "קישור לא תקין" }); }
  if (!ALI_HOST.test(u.hostname)) return json({ ok: false, error: "זה לא קישור של אליאקספרס" });
  try {
    const r = await resolve(u);
    if (!r) return json({ ok: false, error: "לא הצלחתי למצוא את המוצר בקישור" });
    return json({ ok: true, id: r.id, via: r.via, url: `https://www.aliexpress.com/item/${r.id}.html` });
  } catch (err) {
    console.log("[ali-link] error", String(err));
    return json({ ok: false, error: "אליאקספרס לא ענה. נסה שוב עוד רגע" });
  }
});
