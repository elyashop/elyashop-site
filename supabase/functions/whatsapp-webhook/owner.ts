// Owner mode: when the store owner writes to the bot from his own number, the bot answers questions about
// the store (orders, ads, what is waiting) and does a short fixed list of actions, each only after he taps "לאשר".
// This file holds the parts with no I/O, so they can be checked on their own.

export type OwnerTool =
  | "orders_summary" | "orders_list" | "order_detail" | "ads_report" | "questions" | "waiting"
  | "mark_shipped" | "reply_customer" | "menu" | "none"
  | "set_stock" | "set_price" | "create_coupon" | "bot_pause" | "bot_resume" | "bot_note" | "daily_summary";

export type OwnerAsk = {
  tool: OwnerTool;
  from?: string;   // YYYY-MM-DD, Israel time, first day
  to?: string;     // YYYY-MM-DD, Israel time, last day (included)
  status?: string;
  order?: string;  // order number
  tracking?: string;
  customer?: string; // a name, a phone number or an order number
  text?: string;   // the text to send the customer
  reply?: string;  // a short answer when no tool fits
  variant_ids?: string[]; // set_stock / set_price: which options, from the catalog list
  qty?: number;     // set_stock: how many in stock (0 = out of stock)
  price?: number;   // set_price: the new price in shekels
  kind?: "percent" | "fixed"; // create_coupon
  amount?: number;  // create_coupon: percent or shekels
  days?: number;    // create_coupon: valid for how many days
  min_order?: number;
  max_uses?: number;
  code?: string;    // create_coupon: a code he asked for
  hours?: number;   // bot_pause: for how many hours
};

export const WRITE_TOOLS: OwnerTool[] = ["mark_shipped", "reply_customer", "set_stock", "set_price", "create_coupon", "bot_pause", "bot_resume", "bot_note"];
export const STATUS: Record<string, string> = { new: "חדשה", confirmed: "אושרה", paid: "שולמה", shipped: "נשלחה", delivered: "נמסרה", cancelled: "בוטלה" };

const TOOLS = new Set<OwnerTool>(["orders_summary", "orders_list", "order_detail", "ads_report", "questions", "waiting", "mark_shipped", "reply_customer", "menu", "none",
  "set_stock", "set_price", "create_coupon", "bot_pause", "bot_resume", "bot_note", "daily_summary"]);

// Israel's calendar day for a moment, as YYYY-MM-DD.
export function ilDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

// The moment Israel's day YYYY-MM-DD starts, as a Date (handles summer and winter time).
export function ilDayStart(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  // Israel is UTC+2 or UTC+3: try both and keep the one whose local day and hour are right.
  for (const h of [2, 3]) {
    const t = new Date(guess - h * 3600_000);
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(t).reduce((a, x) => ({ ...a, [x.type]: x.value }), {} as Record<string, string>);
    if (`${p.year}-${p.month}-${p.day}` === day && p.hour === "00") return t;
  }
  return new Date(guess - 2 * 3600_000);
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// The range he asked for, as moments: from the start of the first day to the start of the day after the last.
// No range means today. A range longer than a year is cut, so one question can't pull the whole database.
export function rangeOf(ask: OwnerAsk, now: Date): { from: Date; to: Date; label: string } {
  const today = ilDate(now);
  let a = /^\d{4}-\d{2}-\d{2}$/.test(ask.from ?? "") ? ask.from! : today;
  let b = /^\d{4}-\d{2}-\d{2}$/.test(ask.to ?? "") ? ask.to! : (ask.from ? today : a);
  if (a > b) [a, b] = [b, a];
  if (b > today) b = today;
  if (a > b) a = b;
  if (addDays(a, 366) < b) a = addDays(b, -366);
  const label = a === b ? (a === today ? "היום" : heDay(a)) : `${heDay(a)} עד ${b === today ? "היום" : heDay(b)}`;
  return { from: ilDayStart(a)!, to: ilDayStart(addDays(b, 1))!, label };
}

const heDay = (day: string) => { const [y, m, d] = day.split("-"); return `${+d}.${+m}${y === String(new Date().getUTCFullYear()) ? "" : "." + y.slice(2)}`; };

export const money = (n: number) => `₪${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString("he-IL")}`;

// What the AI answered, cleaned: only a known tool, and only short text fields.
export function parseOwnerAsk(raw: unknown): OwnerAsk {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (k: string, n = 300) => (typeof o[k] === "string" && o[k] ? String(o[k]).trim().slice(0, n) : undefined);
  const tool = TOOLS.has(o.tool as OwnerTool) ? o.tool as OwnerTool : "none";
  const n = (k: string, min: number, max: number) => {
    const v = Number(o[k]);
    return o[k] !== undefined && o[k] !== null && o[k] !== "" && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
  };
  const ids = Array.isArray(o.variant_ids) ? [...new Set((o.variant_ids as unknown[]).map((x) => String(x).trim()).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))].slice(0, 20) : undefined;
  const ask: OwnerAsk = { tool, from: s("from", 10), to: s("to", 10), status: s("status", 20), order: s("order", 20)?.replace(/[^0-9A-Za-z-]/g, ""),
    tracking: s("tracking", 60)?.replace(/\s+/g, "").toUpperCase(), customer: s("customer", 60), text: s("text", 1000), reply: s("reply", 1000),
    variant_ids: ids?.length ? ids : undefined,
    qty: n("qty", 0, 100000) !== undefined ? Math.round(n("qty", 0, 100000)!) : undefined,
    price: n("price", 1, 100000),
    kind: o.kind === "percent" || o.kind === "fixed" ? o.kind : undefined,
    amount: n("amount", 1, 10000),
    days: n("days", 1, 366),
    min_order: n("min_order", 0, 100000),
    max_uses: n("max_uses", 1, 100000) !== undefined ? Math.round(n("max_uses", 1, 100000)!) : undefined,
    code: s("code", 20)?.toUpperCase().replace(/[^A-Z0-9]/g, "") || undefined,
    hours: n("hours", 0.25, 24 * 14) };
  // A coupon: the AI sometimes puts the discount in "price" and the days in "qty". Read them from there too.
  if (tool === "create_coupon") {
    if (ask.amount === undefined && ask.price !== undefined && ask.price <= 10000) ask.amount = ask.price;
    if (ask.days === undefined && ask.qty !== undefined && ask.qty >= 1 && ask.qty <= 366) ask.days = ask.qty;
    delete ask.price; delete ask.qty;
  }
  return ask;
}

// The owner's fixed questions, answered without the AI (so they work even when Google's AI is busy).
// Only exact short phrases; anything else still goes to the AI.
export function quickOwnerAsk(text: string, now: Date): OwnerAsk | null {
  const t = String(text ?? "").trim().replace(/[?!.]+$/, "").replace(/\s+/g, " ");
  const day = (d: number) => ilDate(new Date(now.getTime() + d * 86400_000));
  if (/^(סיכום|סיכום בוקר)$/.test(t)) return { tool: "daily_summary" };
  if (/^מה מחכה לי$/.test(t)) return { tool: "waiting" };
  if (/^הזמנות (של )?היום$/.test(t)) return { tool: "orders_summary" };
  if (/^הזמנות (של )?אתמול$/.test(t)) return { tool: "orders_summary", from: day(-1), to: day(-1) };
  if (/^הזמנות (של )?(ה)?שבוע$/.test(t)) {
    const wd = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short" }).format(now);
    const back = Math.max(0, ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd));
    return { tool: "orders_summary", from: day(-back), to: day(0) };
  }
  if (/^(תחזיר|החזר|תפעיל|הפעל) את הבוט$/.test(t)) return { tool: "bot_resume" };
  return null;
}

export function ownerSystemPrompt(now: Date, catalog = ""): string {
  const today = ilDate(now);
  const weekday = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", weekday: "long" }).format(now);
  return `אתה העוזר של בעל חנות Elyashop (חנות בית חכם). בעל החנות כותב לך מהמספר שלו בווטסאפ.
היום ${weekday}, ${today} (שעון ישראל). השבוע מתחיל ביום ראשון.
תפקידך לבחור כלי אחד מהרשימה ולמלא את הפרטים שלו. אל תמציא נתונים: את התשובה עצמה המערכת תכתוב מהנתונים.
כלים:
- orders_summary: סיכום הזמנות בטווח תאריכים (כמה, סכום, מוצרים מובילים). from, to.
- orders_list: רשימת הזמנות בטווח. from, to, ואם ביקש סטטוס: status אחד מ-new, confirmed, paid, shipped, delivered, cancelled.
- order_detail: פרטי הזמנה אחת. order = מספר ההזמנה.
- ads_report: ביצועי מודעות (כמה פניות והזמנות הביאה כל מודעה). from, to.
- questions: מה לקוחות שאלו בווטסאפ בטווח. from, to.
- waiting: מה מחכה לו עכשיו (שיחות שהבוט העביר אליו, הזמנות שעוד לא נשלחו).
- mark_shipped: לסמן הזמנה כנשלחה. order, ואם נתן מספר מעקב: tracking.
- reply_customer: לשלוח הודעה ללקוח. customer = שם, טלפון או מספר הזמנה. text = ההודעה ללקוח כפי שבעל החנות ביקש, בגוף ראשון בשמו, קצרה ומנומסת. אל תוסיף הבטחות שלא ביקש.
- set_stock: לעדכן מלאי. variant_ids = מזהי האפשרויות מרשימת הקטלוג למטה (כל האפשרויות שהוא התכוון אליהן; "נגמר מתג תריס שחור" בלי אפשרות = כל האפשרויות של אותו מוצר). qty = כמה יש עכשיו במלאי ("נגמר"/"אזל" = 0, "הגיעו 20" = 20).
- set_price: לשנות מחיר. variant_ids כמו למעלה, price = המחיר החדש בשקלים.
- create_coupon: ליצור קופון. kind = percent (אחוזים) או fixed (שקלים), amount = כמה, days = לכמה ימים (ברירת מחדל 7), min_order אם ביקש מינימום, max_uses אם ביקש מספר שימושים, code אם ביקש קוד מסוים.
- bot_pause: להשתיק את הבוט ללקוחות. hours = לכמה שעות ("עד מחר בבוקר" = עד 08:00 מחר, חשב את השעות).
- bot_resume: להחזיר את הבוט לעבוד.
- bot_note: להוסיף לבוט מידע קבוע שהוא יגיד ללקוחות (למשל "זמן המשלוח עכשיו 5–10 ימים"). text = המשפט, מנוסח כהוראה קצרה לבוט.
- daily_summary: "סיכום", "מה המצב", "סיכום בוקר".
- menu: כשהוא כותב "תפריט", "עזרה" או שואל מה אפשר לעשות.
- none: כשאף כלי לא מתאים. כתוב ב-reply תשובה קצרה בעברית ואמור מה כן אפשר לשאול.
תאריכים בפורמט YYYY-MM-DD. "היום" = from ו-to של היום. "אתמול" = יום אחד. "השבוע" = מיום ראשון האחרון עד היום. "החודש" = מה-1 בחודש עד היום. "החודש שעבר" = כל החודש הקודם. "7 ימים אחרונים" = 6 ימים אחורה עד היום. בלי טווח בשאלה על הזמנות, מודעות או שאלות: 30 הימים האחרונים.
אם לא ברור לאיזה מוצר או אפשרות הוא מתכוון בבקשה לשנות מלאי או מחיר, אל תנחש: השתמש ב-none ושאל ב-reply.${catalog ? `

הקטלוג (variant_id = מוצר · אפשרות · מחיר · מלאי):
${catalog}` : ""}`;
}

export const OWNER_SCHEMA = {
  type: "OBJECT",
  properties: {
    tool: { type: "STRING", enum: [...TOOLS] },
    from: { type: "STRING" }, to: { type: "STRING" }, status: { type: "STRING" }, order: { type: "STRING" },
    tracking: { type: "STRING" }, customer: { type: "STRING" }, text: { type: "STRING" }, reply: { type: "STRING" },
    variant_ids: { type: "ARRAY", items: { type: "STRING" } }, qty: { type: "NUMBER" }, price: { type: "NUMBER" },
    kind: { type: "STRING", enum: ["percent", "fixed"] }, amount: { type: "NUMBER" }, days: { type: "NUMBER" },
    min_order: { type: "NUMBER" }, max_uses: { type: "NUMBER" }, code: { type: "STRING" }, hours: { type: "NUMBER" },
  },
  required: ["tool"],
};

// ---------- the answers ----------

type OrderRow = { order_number: string | number; created_at: string; customer_name?: string; phone?: string; total: number; status: string; items?: any; payment_status?: string; delivery?: string; city?: string; address?: string; tracking_number?: string; notes?: string };

const itemsOf = (o: OrderRow): any[] => (Array.isArray(o.items) ? o.items : []);

export function ordersSummaryText(rows: OrderRow[], label: string): string {
  const live = rows.filter((o) => o.status !== "cancelled");
  if (!rows.length) return `אין הזמנות ${label === "היום" ? "היום" : "בטווח " + label} עדיין.`;
  const sum = live.reduce((a, o) => a + (Number(o.total) || 0), 0);
  const byStatus = new Map<string, number>();
  for (const o of rows) byStatus.set(o.status, (byStatus.get(o.status) ?? 0) + 1);
  const qty = new Map<string, number>();
  for (const o of live) for (const i of itemsOf(o)) qty.set(String(i.name ?? "?"), (qty.get(String(i.name ?? "?")) ?? 0) + (Number(i.qty) || 1));
  const top = [...qty.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  return [
    `📊 *הזמנות ${label}*`,
    `${live.length} הזמנות · ${money(sum)}${live.length ? ` · ממוצע ${money(sum / live.length)}` : ""}`,
    [...byStatus.entries()].map(([s, n]) => `${STATUS[s] ?? s}: ${n}`).join(" · "),
    top.length ? `הכי נמכרו: ${top.map(([n, q]) => `${n} (${q})`).join(", ")}` : "",
  ].filter(Boolean).join("\n");
}

export function ordersListText(rows: OrderRow[], label: string, status?: string): string {
  if (!rows.length) return `אין הזמנות${status ? ` בסטטוס ${STATUS[status] ?? status}` : ""} בטווח ${label}.`;
  const shown = rows.slice(0, 10);
  return [`🧾 *הזמנות ${label}*${status ? ` (${STATUS[status] ?? status})` : ""}`,
    ...shown.map((o) => `#${o.order_number} · ${o.customer_name ?? ""} · ${money(o.total)} · ${STATUS[o.status] ?? o.status}`),
    rows.length > shown.length ? `ועוד ${rows.length - shown.length}. אפשר לבקש טווח קצר יותר.` : "",
    "לפרטים: \"הזמנה <מספר>\"",
  ].filter(Boolean).join("\n");
}

export function orderDetailText(o: OrderRow): string {
  return [
    `🧾 *הזמנה ${o.order_number}* · ${STATUS[o.status] ?? o.status}${o.payment_status === "paid" ? " · שולמה" : ""}`,
    `${o.customer_name ?? ""} · ${o.phone ?? ""}`,
    ...itemsOf(o).map((i) => `• ${i.name}${i.option ? ` (${i.option})` : ""} ×${i.qty ?? 1}`),
    `סה"כ ${money(o.total)}`,
    o.delivery === "pickup" ? "איסוף עצמי" : `משלוח: ${[o.address, o.city].filter(Boolean).join(", ")}`,
    o.tracking_number ? `מספר מעקב: ${o.tracking_number}` : "",
    o.notes ? `הערות: ${o.notes}` : "",
  ].filter(Boolean).join("\n");
}

export function adsText(ads: any[], label: string): string {
  if (!ads.length) return `לא הגיעו פניות ממודעות בטווח ${label}.`;
  return [`📣 *מודעות ${label}*`,
    ...ads.slice(0, 8).map((a) => `• ${a.headline}: ${a.chats} פניות · ${a.orders} הזמנות${a.revenue ? ` · ${money(a.revenue)}` : ""}`)].join("\n");
}

export function questionsText(r: any, label: string): string {
  if (!r?.asked) return `לא היו שאלות מלקוחות בווטסאפ בטווח ${label}.`;
  return [`💬 *מה לקוחות שאלו ${label}* (${r.chats} שיחות)`,
    ...(r.questions ?? []).slice(0, 5).map((q: any) => `• ${q.q}${q.count ? ` (${q.count})` : ""}`),
    (r.blockers ?? []).length ? `\nמה עיכב קנייה: ${(r.blockers as string[]).slice(0, 3).join("; ")}` : "",
    (r.unknown ?? []).length ? `\nהבוט לא ידע לענות: ${(r.unknown as any[]).slice(0, 3).map((u) => u.q).join("; ")}` : "",
  ].filter(Boolean).join("\n");
}

export function waitingText(handoffs: any[], open: OrderRow[]): string {
  if (!handoffs.length && !open.length) return "✅ שום דבר לא מחכה לך כרגע.";
  return [
    handoffs.length ? `🙋 *שיחות שמחכות לך (${handoffs.length})*\n${handoffs.slice(0, 6).map((c) => `• ${c.name || c.phone}: ${c.handoff_reason || "ביקש נציג"}`).join("\n")}` : "",
    open.length ? `📦 *הזמנות שעוד לא נשלחו (${open.length})*\n${open.slice(0, 8).map((o) => `• #${o.order_number} · ${o.customer_name ?? ""} · ${STATUS[o.status] ?? o.status}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}

export const MENU_TEXT = `אני כאן לשירותך 👋 אפשר לשאול אותי למשל:
• כמה הזמנות היו השבוע?
• הזמנות החודש שעוד לא נשלחו
• הזמנה 1042
• איך המודעות בחודש האחרון?
• מה לקוחות שאלו השבוע?
• מה מחכה לי?
• סיכום (מה קרה מאתמול)
ואפשר לבקש פעולה, ואני אבקש אישור לפני:
• תסמן את 1042 כנשלחה, מעקב RR123456789IL
• תענה לדני שזה יוצא מחר
• נגמר מתג תריס שחור / הגיעו 20 מתגים לדוד
• מתג לדוד ב-110
• תעשה קופון 10% לשבוע
• תשתיק את הבוט עד מחר / תחזיר את הבוט
• תוסיף לבוט שזמן המשלוח עכשיו 5–10 ימים
ותמונות:
• צילום של תווית משלוח: אסמן את ההזמנה כנשלחה עם מספר המעקב
• צילום מוצר + "מוצר חדש, 4 לחצנים, 150": אכין טיוטת מוצר באתר
• צילום + "תמונה חדשה למתג לדוד": אחליף את התמונה`;

// The new-order message to the owner: what was bought, by whom, and a button to the order in the admin.
export function orderNoticeInteractive(o: OrderRow, site: string) {
  const lines = itemsOf(o).slice(0, 8).map((i) => `• ${i.name}${i.option ? ` (${i.option})` : ""} ×${i.qty ?? 1}`);
  return {
    type: "cta_url",
    header: { type: "text", text: `🛒 הזמנה חדשה ${o.order_number}`.slice(0, 60) },
    body: { text: [
      ...lines,
      `סה"כ ${money(o.total)}`,
      `${o.customer_name ?? ""} · ${o.phone ?? ""}`,
      o.delivery === "pickup" ? "איסוף עצמי" : (o.city ? `משלוח ל${o.city}` : ""),
    ].filter(Boolean).join("\n").slice(0, 1024) },
    action: { name: "cta_url", parameters: { display_text: "פתיחה בניהול", url: `${site}/admin.html#orders` } },
  };
}

// WhatsApp lets the bot write first only inside 24 hours from the person's last message. Keep a margin.
export const insideWindow = (lastIn: string | null | undefined, now: Date) =>
  !!lastIn && now.getTime() - new Date(lastIn).getTime() < 23.5 * 3600_000;

// ---------- catalog, photos and the morning summary ----------

export type CatVariant = { id: string; option: string; price: number; stock: number | null; active: boolean; sku?: string };
export type CatProduct = { id: string; name: string; active: boolean; image_url?: string; images?: string[]; product_variants?: CatVariant[] };

// The catalog lines the AI picks ids from.
export function catalogLines(products: CatProduct[]): string {
  return products.flatMap((p) => (p.product_variants ?? []).filter((v) => v.active)
    .map((v) => `${v.id} = ${p.name}${p.active ? "" : " (מוסתר)"} · ${v.option} · ₪${v.price} · מלאי ${v.stock ?? "?"}`)).join("\n");
}
export const productLines = (products: CatProduct[]) => products.map((p) => `${p.id} = ${p.name}${p.active ? "" : " (מוסתר)"}`).join("\n");

// Which known options the AI chose, with their product names (unknown ids are dropped).
export function pickVariants(products: CatProduct[], ids: string[] = []) {
  const out: { v: CatVariant; p: CatProduct }[] = [];
  for (const p of products) for (const v of p.product_variants ?? []) if (ids.includes(String(v.id))) out.push({ v, p });
  return out;
}
export const variantLabel = (x: { v: CatVariant; p: CatProduct }) => `${x.p.name} · ${x.v.option}`;

// A coupon code: the one he asked for, or ELYA + amount + 3 letters.
export function couponCode(ask: OwnerAsk, rnd = Math.random): string {
  if (ask.code && ask.code.length >= 4) return ask.code;
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  let tail = "";
  for (let i = 0; i < 3; i++) tail += abc[Math.floor(rnd() * abc.length)];
  return `ELYA${Math.round(ask.amount ?? 10)}${tail}`;
}
export const couponLabel = (kind: string, amount: number) => kind === "percent" ? `${amount}%` : money(amount);

// Photos the owner sends: what the AI should read from them.
export type OwnerPhoto = {
  kind: "shipping_label" | "new_product" | "product_image" | "other";
  tracking?: string; recipient?: string; phone?: string; order?: string;
  name?: string; description?: string; price?: number; options?: { option: string; price?: number }[]; category?: string;
  product_id?: string; reply?: string;
};
export const PHOTO_SCHEMA = {
  type: "OBJECT",
  properties: {
    kind: { type: "STRING", enum: ["shipping_label", "new_product", "product_image", "other"] },
    tracking: { type: "STRING" }, recipient: { type: "STRING" }, phone: { type: "STRING" }, order: { type: "STRING" },
    name: { type: "STRING" }, description: { type: "STRING" }, price: { type: "NUMBER" }, category: { type: "STRING" },
    options: { type: "ARRAY", items: { type: "OBJECT", properties: { option: { type: "STRING" }, price: { type: "NUMBER" } }, required: ["option"] } },
    product_id: { type: "STRING" }, reply: { type: "STRING" },
  },
  required: ["kind"],
};
export function photoPrompt(products: CatProduct[]): string {
  return `בעל חנות Elyashop (חנות בית חכם) שלח לך תמונה בווטסאפ, אולי עם כיתוב. קבע מה הוא רוצה ומלא את השדות. אל תמציא פרטים שלא רואים או שלא נכתבו.
- shipping_label: צילום של תווית/מדבקת משלוח או קבלה מהדואר. tracking = מספר המעקב בדיוק כפי שכתוב (למשל RR123456789IL או מספר ברקוד), recipient = שם הנמען, phone = טלפון הנמען אם מופיע, order = מספר הזמנה אם מופיע בתווית או בכיתוב.
- new_product: הוא רוצה להוסיף מוצר חדש לאתר. name = שם קצר בעברית (למשל "מתג תאורה חכם 4 לחצנים, אפור"), description = משפט או שניים בעברית לפי מה שרואים ומה שכתב, price = מחיר בשקלים אם כתב, options = אפשרויות אם כתב (למשל "1 לחצן", "2 לחצנים") עם מחיר לכל אחת אם כתב, category אחת מ: lighting, shutters, boiler, sensors, other.
- product_image: הוא רוצה להחליף/להוסיף תמונה למוצר קיים. product_id = מהרשימה למטה בלבד. אם לא ברור לאיזה מוצר – other ושאל ב-reply.
- other: כל דבר אחר. reply = שאלה או תשובה קצרה בעברית.

מוצרים קיימים (product_id = שם):
${productLines(products)}`;
}
export function parsePhoto(raw: unknown): OwnerPhoto {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const s = (k: string, n = 200) => (typeof o[k] === "string" && o[k].trim() ? o[k].trim().slice(0, n) : undefined);
  const kind = ["shipping_label", "new_product", "product_image", "other"].includes(o.kind) ? o.kind : "other";
  const price = Number(o.price);
  return {
    kind, tracking: s("tracking", 40)?.replace(/\s+/g, "").toUpperCase(), recipient: s("recipient", 80), phone: s("phone", 20)?.replace(/[^0-9+]/g, ""),
    order: s("order", 20)?.replace(/[^0-9A-Za-z-]/g, ""), name: s("name", 120), description: s("description", 600),
    price: Number.isFinite(price) && price > 0 && price < 100000 ? price : undefined, category: s("category", 20),
    options: Array.isArray(o.options) ? o.options.slice(0, 8).map((x: any) => ({ option: String(x?.option ?? "").trim().slice(0, 40), price: Number(x?.price) > 0 ? Number(x.price) : undefined })).filter((x: any) => x.option) : undefined,
    product_id: s("product_id", 80), reply: s("reply", 500),
  };
}

// A product id from its Hebrew name is not readable, so new products get "wa-" + date + letters.
export const newProductId = (now: Date, rnd = Math.random) => `wa-${now.toISOString().slice(2, 10).replace(/-/g, "")}-${Math.floor(rnd() * 46656).toString(36).padStart(3, "0")}`;

// The morning message: what happened since the last summary, what waits, and the ads.
export function morningText(args: { label: string; orders: OrderRow[]; handoffs: any[]; open: OrderRow[]; ads?: any[]; low?: string[]; aiFails?: number }): string {
  const live = args.orders.filter((o) => o.status !== "cancelled");
  const sum = live.reduce((a, o) => a + (Number(o.total) || 0), 0);
  return [
    `☀️ *בוקר טוב! סיכום ${args.label}*`,
    live.length ? `🛒 ${live.length} הזמנות · ${money(sum)}` : "🛒 לא היו הזמנות חדשות",
    args.open.length ? `📦 מחכות למשלוח: ${args.open.length}${args.open.length <= 5 ? ` (${args.open.map((o) => "#" + o.order_number).join(", ")})` : ""}` : "📦 אין הזמנות שמחכות למשלוח",
    args.handoffs.length ? `🙋 לקוחות שמחכים לך: ${args.handoffs.length} (${args.handoffs.slice(0, 4).map((c) => c.name || c.phone).join(", ")})` : "",
    args.ads?.length ? `📣 מודעות: ${args.ads.slice(0, 3).map((a) => `${a.headline} – ${a.chats} פניות`).join(" · ")}` : "",
    args.low?.length ? `⚠️ אזל/כמעט אזל: ${args.low.slice(0, 5).join(", ")}` : "",
    args.aiFails ? `🤖 ה-AI של גוגל לא ענה ${args.aiFails} פעמים (הבוט ניסה שוב לבד)` : "",
    "לפרטים: \"מה מחכה לי\" או \"הזמנות אתמול\"",
  ].filter(Boolean).join("\n");
}
