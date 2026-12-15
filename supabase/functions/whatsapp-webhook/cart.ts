// WhatsApp shopping: product cards with buttons, a cart kept per chat, a link that opens the site with the
// whole cart already filled, an opening menu, a short "which switch fits me" quiz, and a next-morning cart
// reminder. Pure helpers (no network, no DB) so they can be tested locally.

export type CartItem = { variant_id: string; qty: number };
export type Variant = { id: string; option: string; price: number; active?: boolean; sort_order?: number; image_url?: string | null };
export type Product = {
  id: string; name: string; description?: string; category?: string; image_url?: string | null; images?: string[] | null;
  product_variants?: Variant[];
};
export type Found = { p: Product; v: Variant };
export type Ship = { cost: number; freeFrom: number } | null;

// WhatsApp limits (Cloud API): reply button title 20 chars, list row title 24, row description 72,
// body 1024, footer 60, up to 3 reply buttons, up to 10 list rows, list/CTA button text 20.
const cut = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1) + "…");
export const money = (n: number) => "₪" + (Math.round(n * 100) / 100).toLocaleString("he-IL");
export const MAX_QTY = 20;
export const MAX_LINES = 10;

export const CATEGORIES: { id: string; name: string }[] = [
  { id: "lighting", name: "💡 מתגי תאורה" },
  { id: "shutters", name: "🪟 תריסים" },
  { id: "boiler", name: "🔥 דוד ושקעים" },
  { id: "shabbat", name: "🕯️ שבת וחיישנים" },
];

export const activeVariants = (p: Product) =>
  (p.product_variants ?? []).filter((v) => v.active !== false).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));

export function indexVariants(products: Product[]): Map<string, Found> {
  const m = new Map<string, Found>();
  for (const p of products) for (const v of activeVariants(p)) m.set(String(v.id), { p, v: { ...v, price: Number(v.price) } });
  return m;
}

export function shipFrom(settings: any): Ship {
  const cost = Number(settings?.shippingCost), freeFrom = Number(settings?.freeShippingFrom);
  return Number.isFinite(cost) && Number.isFinite(freeFrom) && freeFrom > 0 ? { cost, freeFrom } : null;
}

// ---------- the ids on the bot's buttons and list rows ----------
//   add:<productId>   "add to cart" on a product card (asks which option when there are several)
//   var:<variantId>   add this exact option
//   prod:<productId>  show this product's card
//   cat:<categoryId>  list the products in a category
//   q, q:...          the "which switch fits me" quiz (answers so far are in the id)
//   menu | cart | checkout | clear | track | human | site
export type Tap =
  | { action: "add" | "var" | "prod" | "cat" | "q"; arg: string }
  | { action: "menu" | "cart" | "checkout" | "clear" | "track" | "human" | "site"; arg: "" };
export function parseTap(id: string | undefined): Tap | null {
  if (!id) return null;
  if (id === "q") return { action: "q", arg: "" };
  const m = /^(add|var|prod|cat|q):(.{1,200})$/.exec(id);
  if (m) return { action: m[1] as "add", arg: m[2] };
  if (["menu", "cart", "checkout", "clear", "track", "human", "site"].includes(id)) return { action: id as "menu", arg: "" };
  return null;
}

// ---------- cart ----------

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

export function shipLine(total: number, ship: Ship): string {
  if (!ship) return "";
  if (total >= ship.freeFrom) return "🚚 המשלוח חינם";
  return `🚚 עוד ${money(ship.freeFrom - total)} ותקבל משלוח חינם`;
}

export function cartText(cart: CartItem[], known: Map<string, Found>, ship: Ship = null): string {
  const lines = cart.map((c) => {
    const f = known.get(c.variant_id);
    return f ? `• ${itemLabel(f)}${c.qty > 1 ? ` ×${c.qty}` : ""}: ${money(f.v.price * c.qty)}` : "";
  }).filter(Boolean);
  const total = cartTotal(cart, known);
  const sl = shipLine(total, ship);
  return `${lines.join("\n")}\n*סה"כ: ${money(total)}*${sl ? `\n${sl}` : ""}`;
}

// The link that fills the site's cart: /checkout?add=<variant>:<qty>,...  (the site sets these quantities).
// utm_source=whatsapp marks the order as coming from WhatsApp in the admin page.
export function cartLink(site: string, cart: CartItem[]): string {
  const add = cart.map((c) => `${encodeURIComponent(c.variant_id)}:${c.qty}`).join(",");
  return `${site.replace(/\/$/, "")}/checkout?add=${add}&utm_source=whatsapp`;
}

export const absUrl = (site: string, path?: string | null) =>
  !path ? "" : /^https:\/\//.test(path) ? path : `${site.replace(/\/$/, "")}/${String(path).replace(/^\//, "")}`;

// ---------- message payloads (the "interactive" part of a Cloud API message) ----------

const btn = (id: string, title: string) => ({ type: "reply", reply: { id, title: cut(title, 20) } });

// A product card. With `variant`, the card is for that exact option and its button adds it straight away.
export function productCard(p: Product, site: string, productUrl: string, hasCart: boolean, variant?: Variant) {
  const vars = activeVariants(p);
  const prices = vars.map((v) => Number(v.price));
  const min = Math.min(...prices), max = Math.max(...prices);
  const price = variant ? `${variant.option}: ${money(Number(variant.price))}` : min === max ? money(min) : `החל מ-${money(min)}`;
  const desc = cut(String(p.description ?? "").trim(), 300);
  const url = productUrl.replace("{id}", encodeURIComponent(p.id));
  const img = absUrl(site, variant?.image_url || p.image_url || vars[0]?.image_url || (Array.isArray(p.images) ? p.images[0] : ""));
  const buttons = [btn(variant ? `var:${variant.id}` : `add:${p.id}`, "🛒 הוספה לסל")];
  if (hasCart) buttons.push(btn("cart", "🧾 הסל שלי"));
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

export function cartMessage(cart: CartItem[], known: Map<string, Found>, ship: Ship, added?: Found) {
  const head = added ? `✓ נוסף לסל: ${itemLabel(added)}\n\n` : "";
  return {
    type: "button",
    body: { text: cut(`${head}🛒 הסל שלך:\n${cartText(cart, known, ship)}`, 1024) },
    action: { buttons: [btn("checkout", "💳 לסיום ההזמנה"), btn("clear", "🗑 לרוקן את הסל")] },
  };
}

export function checkoutMessage(cart: CartItem[], known: Map<string, Found>, site: string, ship: Ship, intro = "") {
  return {
    type: "cta_url",
    body: { text: cut(`${intro}${cartText(cart, known, ship)}\n\nהקישור פותח את האתר עם כל המוצרים כבר בסל. את הפרטים והתשלום משלימים שם.`, 1024) },
    action: { name: "cta_url", parameters: { display_text: "מעבר לסל ולתשלום", url: cartLink(site, cart) } },
  };
}

// A button that opens the site.
export function siteMessage(site: string) {
  return {
    type: "cta_url",
    body: { text: "כל המוצרים של Elyashop באתר, וגם שם יש סוכן חכם שעונה על שאלות 🙂" },
    action: { name: "cta_url", parameters: { display_text: "מעבר לאתר", url: siteLink(site) } },
  };
}

// The next-morning reminder for a cart that wasn't ordered.
export function reminderMessage(cart: CartItem[], known: Map<string, Found>, site: string, ship: Ship, name: string) {
  const first = String(name ?? "").trim().split(/\s+/)[0] ?? "";
  return checkoutMessage(cart, known, site, ship, `בוקר טוב${first ? ` ${first}` : ""} 🙂 הסל שהכנו אתמול עדיין מחכה לך:\n`);
}

// The bot's answer with a "talk to a person" button, for when the bot isn't sure it helped.
export function withHumanButton(text: string) {
  return { type: "button", body: { text: cut(text, 1024) }, action: { buttons: [btn("human", "👤 לדבר עם נציג")] } };
}

// ---------- opening menu, categories, order tracking ----------

export const siteLink = (site: string) => `${site.replace(/\/$/, "")}/?utm_source=whatsapp`;

export function menuMessage(site: string, hasOrders: boolean, intro: boolean) {
  const head = intro
    ? `אפשר לקנות אצלנו בשתי דרכים:\n• כאן בווטסאפ: שואלים אותי, אני ממליץ ומכין לך סל מוכן.\n• באתר, שגם בו יש סוכן חכם.\n\n`
    : "";
  const rows = [
    { id: "q", title: "🤔 איזה מתג מתאים לי?", description: "3 שאלות קצרות ואני ממליץ" },
    ...CATEGORIES.map((c) => ({ id: `cat:${c.id}`, title: c.name, description: "" })),
    ...(hasOrders ? [{ id: "track", title: "📦 מעקב הזמנה", description: "מה מצב ההזמנה שלי" }] : []),
    { id: "site", title: "🌐 מעבר לאתר", description: "כל המוצרים, עם סוכן חכם באתר" },
  ].map((r) => (r.description ? r : { id: r.id, title: r.title }));
  return {
    type: "list",
    body: { text: cut(`${head}🌐 האתר: ${siteLink(site)}\n\nבמה אפשר לעזור? אפשר לבחור מהתפריט או פשוט לכתוב לי.`, 1024) },
    action: { button: "תפריט", sections: [{ title: "Elyashop", rows }] },
  };
}

export function categoryList(products: Product[], catId: string) {
  const cat = CATEGORIES.find((c) => c.id === catId);
  const list = products.filter((p) => p.category === catId && activeVariants(p).length).slice(0, 10);
  if (!cat || !list.length) return null;
  return {
    type: "list",
    body: { text: `${cat.name}: על איזה מוצר לספר לך?` },
    action: {
      button: "בחירת מוצר",
      sections: [{
        title: cut(cat.name, 24),
        rows: list.map((p) => {
          const min = Math.min(...activeVariants(p).map((v) => Number(v.price)));
          return { id: `prod:${p.id}`, title: cut(p.name, 24), description: cut(`${activeVariants(p).length > 1 ? "החל מ-" : ""}${money(min)}`, 72) };
        }),
      }],
    },
  };
}

export const STATUS_SHORT: Record<string, string> = {
  new: "התקבלה, ממתינה לאישור ולתשלום",
  confirmed: "אושרה, ממתינה לתשלום",
  paid: "שולמה, בהכנה למשלוח",
  shipped: "יצאה למשלוח",
  delivered: "נמסרה",
  cancelled: "בוטלה",
};

export function trackText(orders: any[], site: string): string {
  if (!orders?.length) return "לא מצאתי הזמנות שרשומות על המספר הזה. אם הזמנת עם מספר אחר, כתוב לי את מספר ההזמנה ואעביר לצוות 🙂";
  const s = site.replace(/\/$/, "");
  return orders.slice(0, 3).map((o) =>
    `📦 הזמנה ${o.order} (${o.created_at}): ${STATUS_SHORT[o.status] ?? o.status}` +
    (o.tracking_url ? `\nמעקב משלוח: ${o.tracking_url}` : "") +
    `\nפרטים: ${s}/track?o=${encodeURIComponent(o.order)}`).join("\n\n");
}

// ---------- the "which switch fits me" quiz ----------
// Three short questions, answered by buttons. The answers so far travel in the button id (q:l:2:w ...),
// so nothing is stored. The end is one or two product cards, with the matching option already picked.

export type QuizStep =
  | { kind: "ask"; interactive: any }
  | { kind: "cards"; note: string; items: { productId: string; option?: string }[]; fallbackCategory: string };

const list = (text: string, button: string, rows: [string, string][]) => ({
  type: "list",
  body: { text },
  action: { button, sections: [{ title: "בחירה", rows: rows.map(([id, title]) => ({ id, title: cut(title, 24) })) }] },
});
const buttons = (text: string, opts: [string, string][]) => ({ type: "button", body: { text }, action: { buttons: opts.map(([id, t]) => btn(id, t)) } });
const color = (prefix: string, text = "באיזה צבע?") => buttons(text, [[`${prefix}:w`, "⚪ לבן"], [`${prefix}:b`, "⚫ שחור"]]);
const C = (c: string) => (c === "b" ? "black" : "white");

export function quizStep(arg: string): QuizStep {
  const [what, a, b] = arg ? arg.split(":") : [];
  switch (what) {
    case undefined: case "":
      return { kind: "ask", interactive: list("נמצא לך את המוצר המתאים ב-3 שאלות 🙂\nמה רוצים להפוך לחכם?", "בחירה", [
        ["q:l", "💡 תאורה"], ["q:s", "🪟 תריס חשמלי"], ["q:b", "🔥 דוד"], ["q:a", "❄️ מזגן"], ["q:p", "🔌 מכשיר בשקע"], ["q:n", "📡 חיישנים והתראות"],
      ]) };
    case "l":
      if (!a) return { kind: "ask", interactive: list("כמה לחצנים יש היום במתג שרוצים להחליף?", "מספר לחצנים", [
        ["q:l:1", "לחצן אחד"], ["q:l:2", "2 לחצנים"], ["q:l:3", "3 לחצנים"], ["q:l:4", "4 לחצנים"],
      ]) };
      if (!b) return { kind: "ask", interactive: color(`q:l:${a}`) };
      return {
        kind: "cards", fallbackCategory: "lighting",
        note: "יש שני דגמים: המלבני מתאים לקופסת חשמל ישראלית רגילה, והריבועי מתאים לקופסה עגולה. לא בטוח איזו קופסה יש לך? שלח לי תמונה של המתג הקיים ואגיד לך 🙂",
        items: [{ productId: `switch-light-${C(b)}-rect`, option: a }, { productId: `switch-light-${C(b)}-square`, option: a }],
      };
    case "s":
      if (!a) return { kind: "ask", interactive: list("מה המתג צריך להפעיל?", "בחירה", [
        ["q:s:o", "רק את התריס"], ["q:s:1", "תריס + נקודת תאורה"], ["q:s:2", "תריס + 2 נקודות תאורה"], ["q:s:d", "2 תריסים במתג אחד"], ["q:s:k", "להשאיר את המתג הקיים"],
      ]) };
      if (a === "d") return { kind: "cards", fallbackCategory: "shutters", note: "", items: [{ productId: "shutter-double" }] };
      if (a === "k") return { kind: "cards", fallbackCategory: "shutters", note: "המודול נכנס מאחורי המתג הקיים, והמתג ממשיך לעבוד כרגיל.", items: [{ productId: "shutter-dongle" }] };
      if (!b) return { kind: "ask", interactive: color(`q:s:${a}`) };
      return { kind: "cards", fallbackCategory: "shutters", note: "", items: [{ productId: `shutter-${a === "1" ? "light-" : a === "2" ? "2light-" : ""}${C(b)}-rect` }] };
    case "b":
      if (!a) return { kind: "ask", interactive: buttons("המתג של הדוד מותקן בקיר שוכב או עומד?", [["q:b:h", "שוכב (לרוחב)"], ["q:b:s", "עומד (לגובה)"]]) };
      if (!b) return { kind: "ask", interactive: color(`q:b:${a}`) };
      return {
        kind: "cards", fallbackCategory: "boiler", note: "",
        items: [{ productId: a === "s" ? (b === "b" ? "boiler-standing-black" : "boiler-standing") : (b === "b" ? "boiler-black-horizontal" : "boiler") }],
      };
    case "a": return { kind: "cards", fallbackCategory: "shabbat", note: "", items: [{ productId: "ir-remote" }] };
    case "p": return { kind: "cards", fallbackCategory: "shabbat", note: "", items: [{ productId: "smart-plug-shabbat" }] };
    case "n": return { kind: "cards", fallbackCategory: "shabbat", note: "", items: [{ productId: "sensor-door" }, { productId: "sensor-smoke" }, { productId: "sensor-temp-humidity" }] };
    default: return quizStep("");
  }
}

// Find the option whose name starts with the given number ("2" → "2 לחצנים"); "1" also matches "לחצן אחד".
export function pickOption(p: Product, option?: string): Variant | undefined {
  const vars = activeVariants(p);
  if (!option) return vars.length === 1 ? vars[0] : undefined;
  return vars.find((v) => String(v.option).trim().startsWith(option)) ?? (option === "1" ? vars.find((v) => /אחד|אחת/.test(v.option)) : undefined);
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

// ---------- reminder timing ----------
// Send the reminder the morning after the cart was made, and only while WhatsApp still allows a free
// message: less than 24 hours since the customer's last message (we keep a 30-minute margin).
export function reminderDue(args: { now: Date; cartAt: Date; lastCustomerAt: Date | null; localHour: number; localDayStart: Date }): boolean {
  const { now, cartAt, lastCustomerAt, localHour, localDayStart } = args;
  if (localHour !== 10) return false;
  if (!(cartAt < localDayStart)) return false;              // made today: wait for tomorrow morning
  if (now.getTime() - cartAt.getTime() > 36 * 3600_000) return false;
  if (!lastCustomerAt || now.getTime() - lastCustomerAt.getTime() > 23.5 * 3600_000) return false;
  return true;
}
