// The receipt as a PDF (A4, Hebrew right to left)
import { PDFDocument, rgb } from "npm:pdf-lib@1.17.1";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";
import bidiFactory from "npm:bidi-js@1.0.3";
import { pdflibAddPlaceholder } from "npm:@signpdf/placeholder-pdf-lib@3.2.4";

// "Elyashop" as a handwritten signature, 230x114
const SIGNATURE = "M6.7 81.7Q0 81.7 0 74.7Q0 67.7 7.5 57.8Q14.9 47.9 26 42.4Q22.4 43.3 19.9 43.3Q12.8 43.3 12.8 37.8Q12.8 33.4 17.5 27Q22.1 20.6 29.3 14.6Q36.5 8.5 46.5 4.2Q56.4 0 65.8 0Q70.2 0 70.2 2.5Q70.2 6.8 60.2 14.6Q50.1 22.4 45 22.4Q43.6 22.4 43.6 20.9Q43.6 19.3 45.7 17.6Q47.8 15.8 48.4 15.8Q48.9 15.8 48.9 16.3Q48.9 16.7 48 17.3Q47 17.9 47 18.4Q47 18.8 47.4 18.8Q50.2 18.8 59.3 11.7Q68.4 4.6 68.4 1.9Q68.4 0.9 66.9 0.9Q58.6 0.9 49.2 5.6Q39.7 10.2 32.6 16.5Q25.5 22.7 20.8 29.1Q16.1 35.5 16.1 39.1Q16.1 42.2 19.7 42.2Q27.9 42.2 38 35.5Q39.5 34.6 41.1 33.6Q42.6 32.5 43 32.3Q43.3 32 43.6 32Q43.9 32 43.9 32.8V33.1Q43.9 34 36.2 38.5L33.6 40.1Q23.2 46.3 13 58.4Q2.7 70.4 2.7 76.5Q2.7 80 6.8 80Q13.2 80 33.9 66.1L40.6 61.9Q41.3 61.5 42.1 61.5Q42.9 61.5 42.9 61.7Q42.9 61.9 42.6 62.1L35.4 66.5Q34.5 67.1 29.8 70.2Q25.1 73.4 23.1 74.7Q21.1 75.9 17.4 77.9Q8.6 81.7 6.9 81.7Q6.8 81.7 6.7 81.7ZM89.5 11.3Q86.5 11.3 67.4 30.5Q48.3 49.7 38.4 63.4Q47.6 56.4 68.6 36Q89.7 15.5 89.7 11.6Q89.7 11.4 89.5 11.3ZM91.4 9.5Q92.3 9.5 92.3 10.6Q92.3 15.4 70.8 36.2Q49.4 56.9 36.8 65.7Q32.4 72 32.4 74.8Q32.4 75.7 32.8 75.7Q36.9 75.7 47.5 69.1L53.5 65.2L53.6 66.5Q51.1 68.1 47.9 70.1Q36.3 77.3 31.8 77.3Q30.6 77.3 30.6 75.4Q30.6 69.6 38.7 58.3Q46.8 46.9 57.2 36.3Q67.7 25.6 77.8 17.6Q87.8 9.5 91.4 9.5ZM69.4 52Q70.1 51 70.9 51Q71.7 51 72.6 52.5Q72.6 54.3 63.5 64.3Q54.5 74.3 54.5 75.2Q54.5 75.4 55.1 75.4Q55.7 75.4 62.1 71.3Q68.5 67.2 71.9 64.5Q77.3 60.1 81.8 54.7L83.6 52.4Q86 50.2 87.8 50.2Q87.9 50.2 88 50.2Q89.9 50.3 89.9 50.7L89.8 50.9Q86.5 54.7 78.6 64.3Q70.7 73.9 69.6 75.8Q70.4 75.8 75 73.2Q79.6 70.6 83.8 67.9L87.9 65.3L88 66.5Q81.6 70.9 76 73.9L66.9 78.6Q59 89.3 47.2 101.6Q35.3 113.8 33.2 113.8Q31.1 113.8 31.1 112.4Q31.1 107.5 35.6 102.1Q40.8 96 45.1 92.5Q49.3 89 51.4 87.3Q58.9 81.5 61.7 79.5Q65.8 74.5 67.8 72.3Q72 67.4 75 63.8L73.8 64.6Q72.4 65.5 71.6 66Q56.5 76.8 53.5 76.8Q52.3 76.8 52.3 75.5Q52.3 74.1 53.5 71.9Q54.7 69.6 55.8 68.1Q56.9 66.6 58.9 64.2Q60.9 61.9 61 61.8L52.5 67.2L52.2 66.1L56 63.5Q63.1 58.6 65.2 56.8Q67.4 54.9 69.4 52ZM34 111.5Q34.6 111.5 40.8 104.5Q46.9 97.5 52.8 90.5L58.6 83.4Q58.6 83.2 58.4 83.2Q33.7 101.2 33.7 110.9Q33.7 111.5 34 111.5ZM117.4 65.2 117.5 66.5Q101.4 77.2 97.9 77.2Q97.3 77.2 97.3 76.5Q97.3 74.4 98.9 70.5L99.4 69.1Q99.4 68.9 99.1 68.9Q98.7 68.9 93.2 72.9Q87.8 76.9 86.2 76.9Q84.5 76.9 84.5 73.9Q84.5 65.6 94 57.7Q103.4 49.8 116.7 49.8Q117.9 49.8 117.9 50.8Q117.9 51.8 108.5 62.5Q99.1 73.1 99.1 75.3Q99.1 75.7 99.7 75.7Q100.3 75.7 104.8 73.1Q109.3 70.5 113.3 67.9ZM101.5 65.3Q103.2 64 108.1 58.4Q113 52.8 113 51.9Q113 51.5 112.2 51.5Q107.6 51.5 101.5 55.8Q95.4 60 91.2 65.4Q86.9 70.8 86.9 74.1Q86.9 74.7 87.5 74.7Q88.1 74.7 89.4 74Q90.8 73.2 92.8 71.9Q94.7 70.5 96.1 69.5Q100.9 65.9 101.5 65.3ZM117.5 66.5Q117 66.8 116.3 67.3L116 66.1Q127.3 58.9 134.4 54.9L137.1 53.3Q138.6 52.1 140.4 50.5Q144.2 47.5 144.4 47.6Q144.9 47.6 144.9 48.1Q144.9 48.5 144.1 49.6Q143.3 50.6 141.9 52Q140.4 53.4 140.1 53.8Q138.6 55.3 135.1 63.4Q131.7 71.4 131.4 72Q131.4 72.4 131.7 72.4Q131.9 72.4 132 72.3L143.2 65.2L143.3 66.5Q142.1 67.2 139.3 69Q136.5 70.8 135.4 71.5Q134.2 72.2 132 73.6Q129.8 74.9 128.6 75.5Q127.4 76.1 125.8 76.9Q121.7 78.1 120.6 78.1Q120.5 78.1 120.5 78.1Q117.8 78.1 116.1 76.5Q114.4 74.9 114.4 72.8Q114.4 70.7 115.8 69.2Q117.3 67.7 119.3 67.7Q121.3 67.7 121.3 69.3Q121.3 70.2 120.7 71Q120 71.8 119 71.8Q118.1 71.8 117.9 70.9Q117.8 70 117.4 70Q116.7 70 116.2 70.7Q115.8 71.4 115.8 72.7Q115.8 74 117 75.3Q118.2 76.5 120.4 76.5Q122.6 76.5 124.5 74.9Q126.5 73.3 127.2 72.1Q127.9 70.9 130.2 65.4Q132.5 59.8 135 56.6L135.2 56.2Q135.2 56.1 134.9 56.1Q134.1 56.1 121.6 63.9ZM171.6 34.5 157.1 51.4Q165 46.1 181.4 29.4Q197.8 12.7 197.8 9.5Q197.8 9 197.3 9Q196.8 9 196.2 9.3Q189.7 12.9 180.4 24Q180 24.4 176.3 29Q172.5 33.5 171.6 34.5ZM200.2 8.4Q200.2 13.1 182.9 30.4Q165.5 47.6 153.8 55.3L152.2 57.2Q149.7 59.5 142.1 69.7Q141.5 70.7 141.5 70.8Q141.5 70.9 141.7 70.9Q141.8 70.9 142.8 70.2Q143.8 69.6 150.3 64.9Q165.3 54 172.2 50.6Q172.8 50.4 173 50.4Q174.1 50.4 174.1 52.3Q174.1 54.1 171.2 58Q168.3 61.8 164.8 65.1Q155.4 74 155.4 75.1Q155.4 75.7 155.8 75.7Q161.4 73.9 165.6 71.4L175.4 65.2L175.5 66.5Q165 73.5 159.9 75.4Q154.7 77.3 153.2 77.3Q151.8 77.3 151.8 76.4Q151.8 74.6 156.9 69.2Q162 63.8 167.1 58.7Q172.1 53.5 172.1 52.5Q172.1 52.3 171.8 52.3Q170.5 52.3 159.4 59.8Q148.3 67.3 142.8 71.6Q137.2 75.8 136.6 76.5Q136 77.1 133.5 77.4Q132.5 77.4 132.5 76.9Q132.5 76.4 133.9 74.5Q141.1 65.7 157.1 47.1Q173.1 28.4 174.3 27.3Q175.5 26.1 177.8 23.8Q180 21.5 181.8 19.8Q183.5 18 186.3 15.5Q189 12.9 191 11.2Q196.1 7 198.5 7Q199.2 7 199.7 7.5Q200.2 7.9 200.2 8.4ZM195.8 54.6V54.5Q193.8 55.5 191.4 59.3Q189 63 188.6 65.7Q195.8 58.3 195.8 54.6ZM174.5 75.5Q178.3 75.5 186.8 67.5V67Q186.8 63.9 189.9 59.4Q192.9 54.8 195.4 53.5Q195.1 53.2 194.6 53.2Q190.9 53.2 182.4 61.7Q173.8 70.2 173.8 74.9Q173.8 75.5 174.5 75.5ZM171.4 74.1Q171.4 66.6 180.1 59.2Q188.7 51.7 194.4 51.7Q197.2 51.7 197.2 54.2Q197.2 61.3 189.6 68.4Q190.2 68.6 190.8 68.6Q193.6 68.6 198.9 65.1L199.4 66.1Q193 70.4 189.7 70.4Q188.4 70.4 187.8 69.9Q183.9 73.1 179.6 75.1Q175.3 77.1 173.4 77.1Q171.4 77.1 171.4 74.1ZM166.1 102.4 221.8 38.4Q222.3 37.8 223.9 37.8Q225.5 37.8 225.5 38.6Q225.5 38.9 225 39.4L202.3 65Q201.8 65.6 201.8 65.8Q201.8 66 202 66Q202.1 66 203.9 64.5Q205.7 62.9 215.4 56.7Q225 50.4 227.7 50.4Q228.8 50.4 228.8 51.8Q228.8 54.5 225.9 58.6Q223 62.6 219.4 65.9Q210.1 74.6 210.1 75.2Q210.1 75.7 210.5 75.7Q216.1 73.9 220.3 71.4L230.1 65.2L230.2 66.5Q219.7 73.5 214.6 75.4Q209.4 77.3 208 77.3Q206.5 77.3 206.5 76.4Q206.5 74.6 211.6 69.2Q216.6 63.8 221.7 58.7Q226.8 53.5 226.8 52.5Q226.8 52.3 226.5 52.3Q224.3 52.3 216.6 57.3Q208.8 62.2 206.2 64.3Q203.7 66.3 201.6 68.2Q199.5 70 198.2 71.3Q196.8 72.6 195.6 73.8Q194.3 74.9 193.5 75.7Q192.7 76.5 182.2 88.7Q171.7 100.8 170.1 102.9Q168.5 105.1 166.8 105.1Q166.8 105.1 166.8 105.1Q165 105 165 104.4Q165 103.8 166.1 102.4Z";

const VIA: Record<string, string> = { sumit: "כרטיס אשראי", max: "כרטיס אשראי", card_phone: "כרטיס אשראי", bit: "ביט", paybox: "פייבוקס", transfer: "העברה בנקאית", cash: "מזומן" };
const money = (n: unknown) => "₪" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: string) => new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" });

const bidi = bidiFactory();
// PDF text is drawn left to right, so Hebrew lines are reordered for display first
const visual = (s: string) => bidi.getReorderedString(s, bidi.getEmbeddingLevels(s, "rtl"));

let fonts: Promise<Uint8Array[]> | null = null;
// regular font, bold font, logo
export const loadFonts = () => fonts ??= Promise.all(["fonts/receipt-regular.ttf", "fonts/receipt-bold.ttf", "images/logo.jpg"].map(async (n) => {
  const r = await fetch(`https://www.elyashop.net/${n}`);
  if (!r.ok) throw new Error("טעינת הגופן או הלוגו נכשלה");
  return new Uint8Array(await r.arrayBuffer());
})).catch((e) => { fonts = null; throw e; });

export async function buildPdf(r: any, files: Uint8Array[], sample = false) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [reg, bold] = await Promise.all(files.slice(0, 2).map((f) => pdf.embedFont(f, { subset: false })));
  // the lines are already in display order; stop fontkit from reversing Hebrew a second time
  for (const f of [reg, bold]) {
    const k = (f as any).embedder.font, layout = k.layout.bind(k);
    k.layout = (t: string, feats?: any) => layout(t, feats, undefined, undefined, "ltr");
  }
  const known = new Set(reg.getCharacterSet());
  const clean = (s: unknown) => [...String(s ?? "").replace(/\s+/g, " ")].filter((c) => known.has(c.codePointAt(0)!)).join("");
  let page = pdf.addPage([595.28, 841.89]);
  const R = 545, L = 50, ink = rgb(0.14, 0.2, 0.23);
  let y = 790;
  const text = (s: unknown, o: { x?: number; size?: number; b?: boolean; left?: boolean; color?: any } = {}) => {
    const f = o.b ? bold : reg, size = o.size ?? 12, v = visual(clean(s));
    page.drawText(v, { x: o.left ? (o.x ?? L) : (o.x ?? R) - f.widthOfTextAtSize(v, size), y, size, font: f, color: o.color ?? ink });
  };
  const wrap = (s: string, width: number, size: number) => {
    const out: string[] = []; let line = "";
    for (const w of clean(s).split(" ")) {
      const t = line ? line + " " + w : w;
      if (line && reg.widthOfTextAtSize(t, size) > width) { out.push(line); line = w; } else line = t;
    }
    return [...out, line];
  };
  const rule = (w = 0.7) => page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: w, color: ink });
  const room = (h: number) => { if (y < h) { page = pdf.addPage([595.28, 841.89]); y = 790; } };

  const logo = await pdf.embedJpg(files[2]), side = 70;
  page.drawImage(logo, { x: (L + R - side) / 2, y: y - 50, width: side, height: side * logo.height / logo.width });
  text(r.issuer.name, { size: 18, b: true }); text(`קבלה ${r.number}`, { size: 20, b: true, left: true }); y -= 20;
  text("Elyashop"); text(`תאריך: ${day(r.issued_at)}`, { left: true }); y -= 16;
  text(`עוסק פטור ${r.issuer.businessId}`); text(sample ? "דוגמה, לא קבלה" : r.printed_at ? "העתק" : "מקור", { left: true, b: true }); y -= 16;
  if (r.issuer.address) text(r.issuer.address);
  text("מסמך ממוחשב", { left: true, b: true, size: 14 }); y -= 16;
  text("טלפון: 058-5886612"); text("חתום דיגיטלית", { left: true, size: 10, color: rgb(0.1, 0.18, 0.42) }); y -= 16;
  text("elyashop.service@gmail.com"); y -= 14; rule(1.5); y -= 28;
  text(`התקבל מאת: ${r.customer_name}`, { b: true }); y -= 17;
  if (r.customer_address) for (const l of wrap(`כתובת: ${r.customer_address}`, 480, 12)) { text(l); y -= 17; }
  text(`עבור: הזמנה ${r.order_number}`); y -= 32;
  text("פירוט", { b: true }); text("כמות", { b: true, x: 175 }); text("סכום", { b: true, left: true }); y -= 7; rule(); y -= 18;
  const row = (name: string, qty: string, sum: string) => {
    const lines = wrap(name, 340, 12); room(90 + lines.length * 16);
    text(qty, { x: 175 }); text(sum, { left: true });
    for (const l of lines) { text(l); y -= 16; }
    y -= 4;
  };
  for (const i of r.items ?? []) row(`${i.name}${i.option ? " · " + i.option : ""}`, String(i.qty), money(i.price * i.qty));
  if (Number(r.shipping)) row("משלוח", "1", money(r.shipping));
  if (Number(r.discount)) row("הנחה", "", "-" + money(r.discount));
  y += 8; rule(); y -= 22;
  text('סה"כ התקבל', { size: 15, b: true }); text(money(r.amount), { size: 15, b: true, left: true }); y -= 30;
  text(`אמצעי תשלום: ${VIA[r.via] ?? r.via}`); y -= 50;
  room(110);
  text("חתימה:"); page.drawSvgPath(SIGNATURE, { x: R - 50 - 130, y: y + 25, scale: 0.565, color: rgb(0.1, 0.18, 0.42), borderColor: rgb(0.1, 0.18, 0.42), borderWidth: 1 }); y -= 50;
  text("המסמך חתום בחתימה אלקטרונית. החתימה מאפשרת לזהות כל שינוי בקובץ.", { size: 10 });
  const pages = pdf.getPages();
  pages.forEach((p: any, i: number) => {
    page = p; y = 50; rule(); y = 36;
    text(sample ? "דוגמה, לא קבלה" : `קבלה ${r.number} | הזמנה ${r.order_number}`, { size: 9 }); text(`עמוד ${i + 1} מתוך ${pages.length}`, { size: 9, left: true });
  });
  pdf.setTitle(sample ? "דוגמה" : `קבלה ${r.number}`); pdf.setAuthor(r.issuer.name); pdf.setCreator("Elyashop");
  return pdf;
}
