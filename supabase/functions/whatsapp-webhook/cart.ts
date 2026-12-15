// WhatsApp shopping: product cards with buttons, a cart kept per chat, and a link that opens the site
// with the whole cart already filled. Pure helpers (no network, no DB) so they can be tested locally.

export type CartItem = { variant_id: string; qty: number };
export type Variant = { id: string; option: string; price: number; active?: boolean; sort_order?: number; image_url?: string | null };
export type Product = {
  id: string; name: string; description?: string; image_url?: string | null; images?: string[] | null;
  product_variants?: Variant[];
};
export type Found = { p: Product; v: Variant };

// WhatsApp limits (Cloud API): reply button title 20 chars, list row title 24, row description 72,
// body 1024, footer 60, up to 3 reply buttons, up to 10 list rows, CTA button text 20.
const cut = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1) + "…");
const money = (n: number) => "₪" + (Math.round(n * 100) / 100).toLocaleString("he-IL");
export const MAX_QTY = 20;
export const MAX_LINES = 10;

export const activeVariants = (p: Product) =>
  (p.product_variants ?? []).filter((v) => v.active !== false).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));

export function indexVariants(products: Product[]): Map<string, Found> {
  const m = new Map<string, Found>();
  for (const p of products) for (const v of activeVariants(p)) m.set(String(v.id), { p, v: { ...v, price: Number(v.price) } });
  return m;
}

// Button and list-row ids the bot sends, and reads back when the customer taps them.
//   add:<productId>   "add to cart" on a product card (asks which option when there are several)
//   var:<variantId>   an option picked from the list
//   cart              show my cart
//   checkout          send the link to the site with the cart filled
//   clear             empty the cart
export type Tap = { action: "add" | "var" | "cart" | "checkout" | "clear"; arg: string };
export function parseTap(id: string | undefined): Tap | null {
  if (!id) return null;
  const m = /^(add|var):(.{1,200})$/.exec(id);
  if (m) return { action: m[1] as "add" | "var", arg: m[2] };
  if (id === "cart" || id === "checkout" || id === "clear") return { action: id, arg: "" };
  return null;
}

// Add items, capping each line and the number of lines. Unknown or inactive variants are dropped.
export function addToCart(cart: CartItem[], adds: CartItem[], known: Map<string, Found>): CartItem[] {
  const out = cart.filter((c) => known.has(c.variant_id)).map((c) => ({ ...c }));
  for (const a of adds) {
    const id = String(a.variant_id ?? "");
    if (!known.has(id)) continue;
    const qty = Math.max(1, Math.min(MAX_QTY, Math.floor(Number(a.qty) || 1)));
    const it = out.find((c) => c.variant_id === id);
    if (it) it.qty = Math.min(MAX_QTY, it.qty + qty);
    else if (out.length < MAX_LINES) out.push({ variant_id: id, qty });
  }
  return out;
}

export function cartTotal(cart: CartItem[], known: Map<string, Found>): number {
  return cart.reduce((s, c) => s + (known.get(c.variant_id)?.v.price ?? 0) * c.qty, 0);
}

export const itemLabel = (f: Found) => (activeVariants(f.p).length > 1 ? `${f.p.name} (${f.v.option})` : f.p.name);

export function cartText(cart: CartItem[], known: Map<string, Found>): string {
  const lines = cart.map((c) => known.get(c.variant_id) ? `• ${itemLabel(known.get(c.variant_id)!)}${c.qty > 1 ? ` ×${c.qty}` : ""}: ${money(known.get(c.variant_id)!.v.price * c.qty)}` : "").filter(Boolean);
  return `${lines.join("\n")}\n*סה"כ: ${money(cartTotal(cart, known))}*`;
}

// The link that fills the site's cart: /checkout?add=<variant>:<qty>,...  (the site sets these quantities).
export function cartLink(site: string, cart: CartItem[]): string {
  const add = cart.map((c) => `${c.variant_id}:${c.qty}`).join(",");
  return `${site.replace(/\/$/, "")}/checkout?add=${encodeURIComponent(add).replace(/%3A/gi, ":").replace(/%2C/gi, ",")}`;
}

export const absUrl = (site: string, path?: string | null) =>
  !path ? "" : /^https:\/\//.test(path) ? path : `${site.replace(/\/$/, "")}/${String(path).replace(/^\//, "")}`;

// ---------- message payloads (the "interactive" part of a Cloud API message) ----------

export function productCard(p: Product, site: string, productUrl: string, hasCart: boolean) {
  const vars = activeVariants(p);
  const prices = vars.map((v) => Number(v.price));
  const min = Math.min(...prices), max = Math.max(...prices);
  const price = min === max ? money(min) : `החל מ-${money(min)}`;
  const desc = cut(String(p.description ?? "").trim(), 300);
  const url = productUrl.replace("{id}", encodeURIComponent(p.id));
  const img = absUrl(site, p.image_url || vars[0]?.image_url || (Array.isArray(p.images) ? p.images[0] : ""));
  const buttons = [{ type: "reply", reply: { id: `add:${p.id}`, title: "🛒 הוספה לסל" } }];
  if (hasCart) buttons.push({ type: "reply", reply: { id: "cart", title: "🧾 הסל שלי" } });
  return {
    type: "button",
    ...(img ? { header: { type: "image", image: { link: img } } } : {}),
    body: { text: cut(`*${p.name}*\n${price}${desc ? `\n\n${desc}` : ""}\n\n${url}`, 1024) },
    footer: { text: "Elyashop" },
    action: { buttons },
  };
}

export function optionList(p: Product) {
  const vars = activeVariants(p).slice(0, 10);
  return {
    type: "list",
    body: { text: cut(`איזו אפשרות של *${p.name}* להוסיף לסל?`, 1024) },
    action: {
      button: "בחירת אפשרות",
      sections: [{ title: cut(p.name, 24), rows: vars.map((v) => ({ id: `var:${v.id}`, title: cut(String(v.option), 24), description: money(Number(v.price)) })) }],
    },
  };
}

export function cartMessage(cart: CartItem[], known: Map<string, Found>, added?: Found) {
  const head = added ? `✓ נוסף לסל: ${itemLabel(added)}\n\n` : "";
  return {
    type: "button",
    body: { text: cut(`${head}🛒 הסל שלך:\n${cartText(cart, known)}`, 1024) },
    action: {
      buttons: [
        { type: "reply", reply: { id: "checkout", title: "💳 לסיום ההזמנה" } },
        { type: "reply", reply: { id: "clear", title: "🗑 לרוקן את הסל" } },
      ],
    },
  };
}

export function checkoutMessage(cart: CartItem[], known: Map<string, Found>, site: string) {
  return {
    type: "cta_url",
    body: { text: cut(`${cartText(cart, known)}\n\nהקישור פותח את האתר עם כל המוצרים כבר בסל. את הפרטים והתשלום משלימים שם.`, 1024) },
    action: { name: "cta_url", parameters: { display_text: "מעבר לסל ולתשלום", url: cartLink(site, cart) } },
  };
}

// A readable line for the chat log and for the AI's memory of what the bot sent.
export function logLine(interactive: any): string {
  const body = String(interactive?.body?.text ?? "");
  const btns = (interactive?.action?.buttons ?? []).map((b: any) => b.reply?.title).filter(Boolean);
  const rows = (interactive?.action?.sections ?? []).flatMap((s: any) => s.rows ?? []).map((r: any) => r.title);
  const cta = interactive?.action?.parameters?.display_text;
  const extra = [...btns, ...rows, ...(cta ? [cta] : [])];
  return extra.length ? `${body}\n[כפתורים: ${extra.join(" | ")}]` : body;
}
