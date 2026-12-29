// Calls to Meta's API and to the chats app's server function. Kept apart from the bot logic.
import { createClient } from "npm:@supabase/supabase-js@2";
import { hmacHex, safeEqual, verifySignatureInput } from "./logic.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
export const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
export const geminiKey = () => env("GEMINI_API_KEY");
export const appSecret = () => env("WA_APP_SECRET");
// The webhook verify token (vault "wa_verify_token"); also the key for the chats app's server function.
export async function verifyToken(): Promise<string> {
  const { data } = await db.rpc("_wa_secret", { p_name: "wa_verify_token" });
  return String(data ?? "");
}
export const maintKey = verifyToken;
// Meta's webhook handshake (GET with hub.mode=subscribe).
export async function handshake(url: URL): Promise<Response> {
  if (url.searchParams.get("hub.mode") !== "subscribe") return new Response("ok", { status: 200 });
  const token = await verifyToken();
  if (token && url.searchParams.get("hub.verify_token") === token) return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
  return new Response("forbidden", { status: 403 });
}
// Every webhook POST from Meta is signed with the app secret.
export async function signedByMeta(req: Request, raw: string): Promise<boolean> {
  const secret = appSecret();
  const sig = verifySignatureInput(req.headers.get("x-hub-signature-256"));
  return !!secret && !!sig && safeEqual(await hmacHex(secret, raw), sig);
}
// Jobs from the database scheduler carry the shared push key. null = not a job; false = wrong key; true = ok.
export async function pushKeyOk(req: Request): Promise<boolean | null> {
  const given = req.headers.get("x-push-key");
  if (!given) return null;
  const { data } = await db.rpc("_push_secret", { p_name: "push_key" });
  const key = String(data ?? "");
  if (!key || key.length !== given.length) return false;
  let r = 0;
  for (let i = 0; i < key.length; i++) r |= key.charCodeAt(i) ^ given.charCodeAt(i);
  return r === 0;
}
const GRAPH = `https://graph.facebook.com/${env("WA_GRAPH_VERSION") || "v23.0"}`;
const auth = () => ({ Authorization: ["Bearer", env("WA_ACCESS_TOKEN")].join(" ") });

export async function graphPost(path: string, body: unknown, log: (...a: unknown[]) => void) {
  const res = await fetch(`${GRAPH}/${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { ...auth(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) log("graph error", path, res.status, JSON.stringify(j).slice(0, 400));
  return j;
}

export async function fetchMedia(id: string, log: (...a: unknown[]) => void): Promise<{ b64: string; mime: string } | null> {
  try {
    const info = await (await fetch(`${GRAPH}/${id}`, { headers: auth() })).json();
    if (!info?.url || (info.file_size ?? 0) > 8_000_000) return null;
    const bin = new Uint8Array(await (await fetch(info.url, { headers: auth() })).arrayBuffer());
    let s = "";
    for (let i = 0; i < bin.length; i += 0x8000) s += String.fromCharCode(...bin.subarray(i, i + 0x8000));
    return { b64: btoa(s), mime: info.mime_type ?? "application/octet-stream" };
  } catch (err) {
    log("media download failed", String(err));
    return null;
  }
}

export async function callWaAdmin(key: string, action: string, body: Record<string, unknown>) {
  const res = await fetch(`${env("SUPABASE_URL")}/functions/v1/wa-admin`, {
    method: "POST", signal: AbortSignal.timeout(100_000),
    headers: { "Content-Type": "application/json", "x-maint-key": key },
    body: JSON.stringify({ action, ...body }),
  });
  return await res.json().catch(() => ({ error: "לא הצלחתי לקרוא את הנתונים" }));
}

