// Owner mode: when the store owner writes to the bot from his own number, the bot answers questions about
// the store (orders, ads, what is waiting) and does a short fixed list of actions, each only after he taps "לאשר".
// This file holds the parts with no I/O, so they can be checked on their own.

export type OwnerTool =
  | "orders_summary" | "orders_list" | "order_detail" | "ads_report" | "questions" | "waiting"
  | "mark_shipped" | "reply_customer" | "menu" | "none";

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
};

export const WRITE_TOOLS: OwnerTool[] = ["mark_shipped", "reply_customer"];
export const STATUS: Record<string, string> = { new: "חדשה", confirmed: "אושרה", paid: "שולמה", shipped: "נשלחה", delivered: "נמסרה", cancelled: "בוטלה" };

const TOOLS = new Set<OwnerTool>(["orders_summary", "orders_list", "order_detail", "ads_report", "questions", "waiting", "mark_shipped", "reply_customer", "menu", "none"]);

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
  return { tool, from: s("from", 10), to: s("to", 10), status: s("status", 20), order: s("order", 20)?.replace(/[^0-9A-Za-z-]/g, ""),
    tracking: s("tracking", 60), customer: s("customer", 60), text: s("text", 1000), reply: s("reply", 1000) };
}

export function ownerSystemPrompt(now: Date): string {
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
- menu: כשהוא כותב "תפריט", "עזרה" או שואל מה אפשר לעשות.
- none: כשאף כלי לא מתאים. כתוב ב-reply תשובה קצרה בעברית ואמור מה כן אפשר לשאול.
תאריכים בפורמט YYYY-MM-DD. "היום" = from ו-to של היום. "אתמול" = יום אחד. "השבוע" = מיום ראשון האחרון עד היום. "החודש" = מה-1 בחודש עד היום. "החודש שעבר" = כל החודש הקודם. "7 ימים אחרונים" = 6 ימים אחורה עד היום. בלי טווח בשאלה על הזמנות, מודעות או שאלות: 30 הימים האחרונים.`;
}

export const OWNER_SCHEMA = {
  type: "OBJECT",
  properties: {
    tool: { type: "STRING", enum: [...TOOLS] },
    from: { type: "STRING" }, to: { type: "STRING" }, status: { type: "STRING" }, order: { type: "STRING" },
    tracking: { type: "STRING" }, customer: { type: "STRING" }, text: { type: "STRING" }, reply: { type: "STRING" },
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
ואפשר לבקש פעולה, ואני אבקש אישור לפני:
• תסמן את 1042 כנשלחה, מעקב RR123456789IL
• תענה לדני שזה יוצא מחר`;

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

