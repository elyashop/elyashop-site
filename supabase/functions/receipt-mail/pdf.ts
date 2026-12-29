// The receipt as a PDF (A4, Hebrew right to left)
import { PDFDocument, rgb } from "npm:pdf-lib@1.17.1";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";
import bidiFactory from "npm:bidi-js@1.0.3";
import { pdflibAddPlaceholder } from "npm:@signpdf/placeholder-pdf-lib@3.2.4";

// "Elyashop" as a handwritten signature, 314x100
const SIGNATURE = "M7.3 11.5Q7.3 10 9.3 8.9L21 4.3Q21.4 4.1 22.1 4.1Q22.9 4.1 23.5 4.8Q24.1 5.5 24.8 5.5Q25.5 5.5 27.8 5Q30 4.4 33.8 3.6Q37.6 2.7 42.3 1.9Q53.3 0 65.2 0Q79.3 0 85.4 2.1Q87.8 3 89.5 4.6Q91.1 6.1 91.1 8.3Q91.1 9.6 89.3 9.6Q64.3 10.3 48.4 12.8Q46.8 13 46.8 13.9Q46.8 14.2 46.9 14.5Q46.9 14.7 46.1 15.6L34.8 27.7Q34.1 28.4 34.1 28.8Q34.1 29.1 34.4 29.1Q34.6 29.1 35.6 28.9Q42.1 28.5 47.6 28.5Q53.1 28.5 53.9 29.1Q58.3 32.4 59.1 33.4Q59.8 34.4 59.8 35Q59.8 36.3 57.6 36.6Q31.2 39.2 29.1 39.2Q27 39.1 26.4 39.1Q24.8 39.1 22.8 41.6L10.6 57.8Q10.1 58.6 10.1 59Q10.1 59.3 10.5 59.3Q10.9 59.3 11.7 58.9Q21.1 57.4 29.3 57.4Q37.4 57.4 41.4 57.9Q46.9 57.9 53.2 66Q53.7 66.7 53.7 67.3Q53.7 67.9 52.2 67.9Q27.3 67.9 14.3 68.9Q13.8 69 13 69Q8.7 69 7.1 67Q6.8 66.4 6.1 66.4Q5.4 66.4 4.8 67.1Q4.3 67.8 4 67.8Q3.7 67.8 2.8 67.2Q1.9 66.6 0.9 65.2Q0 63.7 0 62.1Q0 60.4 0.6 59Q1.3 57.6 2.3 55.4Q3.4 53.2 7 47.9Q10.7 42.5 14.7 38.7Q15.2 38.2 15.2 37.8Q15.2 37.3 14.2 37.3Q13.1 37.3 12.1 36.6Q11 35.8 11 34.5Q11 33.1 14.5 32.2L19.9 30.8Q20 30.8 20 30.8Q21.6 30.8 23.2 28.7Q34.8 17.4 37.4 16.1Q38.3 15.5 38.3 15.2Q38.3 14.8 37.7 14.8Q37.1 14.8 36.7 14.9Q27.4 16.4 21.9 16.4Q16.4 16.4 13.9 15.9Q11.4 15.4 10.2 14.7Q7.6 13 7.4 12ZM68.4 56.3Q71.7 56.3 81.5 50.4Q91.2 44.5 99.2 38.6L107.3 32.7Q108.2 33.4 108.2 34.4Q108.2 35.4 107.2 36.3Q106.2 37.2 104.4 38.9Q102.5 40.6 97.3 45Q92.1 49.4 87.6 53Q75.8 62.5 70.2 64.2Q68.4 64.7 66.5 64.7Q64.6 64.7 63.5 64.4Q62.4 64.1 61.1 63.1Q58.5 60.9 58.5 53.3Q58.5 51.2 60.3 46.9Q62.1 42.6 66.2 36.5Q70.4 30.4 76 24.3Q81.5 18.2 90.1 12.1Q98.6 6 108.3 2.2Q109.8 1.7 111 1.7Q112.2 1.7 113.2 2.8Q114.2 3.8 114.6 4.9L115.1 5.9Q115.1 8.2 108 16Q100.7 24.1 91.2 31.5Q81.6 38.8 73.4 44Q66.7 48.4 66.7 53.2Q66.7 56.3 68.4 56.3ZM77.4 35.6Q79.9 35.6 92.6 23.3Q105.2 11 105.2 9.6L105.1 9.4L103.4 10.2Q98.2 13.6 89.6 21.8Q80.9 30 77.6 34.6Q77.2 35.1 77.2 35.4Q77.2 35.6 77.4 35.6ZM125.8 30.6Q130.5 31.1 130.5 32.7Q130.5 33.4 129.7 34.3Q115.6 50 97.3 74.3Q92 81.5 86.5 87.9Q81 94.3 76.2 97.3Q71.4 100.2 66.2 100.2Q63.6 100.2 61.6 98.8Q59.6 97.4 59.6 95Q59.6 89.4 65 83.4Q70.4 77.4 77.1 73.7Q83.8 69.9 88.7 69.3L90.8 69.6Q91.8 69.5 98.2 61.9Q104.5 54.3 104.6 53.9Q104.6 53.4 104.4 53.4L102.5 54.9Q95 61.9 90.8 61.9Q88.1 61.9 88.1 58.1Q88.1 53 96.4 42Q104.7 31 108.6 31Q108.9 31 109.3 31.2Q112.1 31.9 112.1 33.2Q112.1 33.7 111.9 34Q111.6 34.2 109.9 35.9Q108.1 37.6 106.4 39.5Q104.7 41.3 102.8 43.5Q98.5 48.5 98.5 51Q98.5 51.6 99.2 51.6Q99.8 51.6 101.6 50.5Q115.8 40.8 123.8 32Q124.5 30.6 125.8 30.6ZM64.8 95.8Q68.3 94.7 74.2 89Q80.1 83.2 84.3 78.1L88.5 72.9Q89.1 72.1 89.1 71.9Q89.1 71.7 88.8 71.7Q85.6 71.7 79.7 76.6Q73.7 81.5 69.1 87.3Q64.4 93.1 64.4 95.5Q64.4 95.8 64.8 95.8ZM138.6 58.7 139.4 52.3Q139.4 52 139.2 52Q139.1 52 138.7 52.4Q137.4 53.8 135.4 55.9Q133.4 57.9 128.6 61.4Q123.7 64.8 120.7 64.8Q120.2 64.7 119.5 64.5Q118.7 64.2 117.5 62.8Q116.3 61.4 116.3 58.8Q116.3 56.2 120.3 50.9Q124.2 45.5 129.7 40.4Q135.2 35.2 141.9 31.4Q148.7 27.6 153.7 27.6Q155.6 27.7 156.7 30.3Q157.7 29.3 158.5 29.3Q159.3 29.3 160.4 30.5Q161 30.6 161.6 31.2Q162.2 31.7 162.2 32.7Q162.2 33.7 160.8 34.9Q158.7 37.5 155.9 40.8Q153.1 44.1 151.9 45.6Q150.7 47 149.4 48.8Q147.2 51.9 147 53.8Q157.2 48.9 179.1 32.7Q180 33.4 180 34.4Q180 35.4 179.2 36.1Q178.4 36.8 177.2 37.8Q176.1 38.8 172.7 41.7Q169.3 44.6 166.2 47.3Q163 49.9 158.9 53.2Q154.9 56.4 151.7 58.7Q144 64.2 142.1 64.2Q140.2 64.2 139.4 63Q138.6 61.8 138.6 58.7ZM128.4 54.5Q129.6 54.5 135.8 49.6Q141.9 44.7 147.4 39.8L153 34.9Q153.4 34.5 153.4 34.4Q153.4 34.2 153.1 34.2Q149.3 34.2 143.2 38.6Q137.1 42.9 132.7 47.8Q128.2 52.6 128.2 54.3Q128.2 54.5 128.4 54.5ZM183.4 35.8Q183.4 35.1 182.4 35.1Q181.3 35.1 179.9 36.2L166.8 46.3Q165.4 47.1 163.6 47.1Q161.8 47.1 161.8 45.8Q161.8 44.9 162.1 44.6Q162.3 44.3 163.5 43.6Q170.9 38.5 183.7 27Q185.2 25 186.4 25Q187.6 25 190.4 25.8Q193.2 26.5 193.2 27.5Q193.2 33.5 192.1 38.4Q191 43.3 189.9 45.9Q188.7 48.4 188.7 48.6Q188.7 48.8 188.9 48.8Q189.1 48.8 189.7 48.5Q197.2 44.7 208.8 36.1L211.2 34.3Q212.1 35 212.1 36Q212.1 37 211.2 37.8Q211 37.8 206.1 42Q201.1 46.2 195.1 51.2Q189 56.1 182.1 60.2Q175.2 64.3 171.4 64.3Q162 64.3 162 53Q162 52.1 162.8 51.4Q163.5 50.6 164.7 50.6Q164.7 51.1 165.2 52.2Q165.8 53.2 166.4 53.9Q168.2 55.6 171.7 55.6Q175.1 55.6 178.1 51.4Q181 47.1 182.2 42.8Q183.4 38.4 183.4 35.8ZM221 54Q235.9 46 253.8 32.7Q254.7 33.4 254.7 34.4Q254.7 35.4 253.7 36.3Q252.7 37.2 250.8 38.9Q249 40.6 243.8 45Q238.6 49.4 234.1 53Q222.3 62.5 216.7 64.2Q214.9 64.7 212.8 64.7Q209.4 64.7 209.4 59.4Q209.4 57.6 211.6 53.5Q213.8 49.3 213.8 47.4Q213.8 47.2 213.5 47.2Q213.2 47.2 212 48.1Q198.1 58.9 195.1 63.1Q194.5 64 193.5 64Q191.3 64 190.7 61.9Q190.7 58.9 199.1 46.7Q207.6 34.5 219 21.1Q230.4 7.6 237.6 2.1Q239.7 0.1 247.4 0.1Q248.6 0.4 248.6 1.1Q248.6 1.8 247.9 2.5Q219.1 30.3 211.3 41Q210.9 41.4 210.2 42.5Q209.6 43.5 209.6 43.8L209.7 43.9Q210.1 43.9 216 39.5Q221.9 35 224.8 33.1Q225.7 32.2 228.6 32.2Q231.1 32.5 231.1 33.8Q231.1 34.2 230.9 34.5Q223.5 45 222 47.9Q219 52.6 219 54.1Q219 54.6 219.4 54.6Q219.8 54.6 221 54ZM241.3 58.5Q244.5 58.5 249.2 54.3Q253.9 50.1 254.1 48.5Q252.9 47.5 251.6 44.9Q250.2 42.2 250.1 42.2Q247 45.1 244.6 48.9Q240.8 55.3 240.8 57.7Q240.8 58.5 241.3 58.5ZM262.9 34Q261.9 34 258.8 37.1Q255.6 40.2 255.6 41.4Q255.6 41.7 256.2 42.6Q256.8 43.5 257.1 43.5Q258.8 43.5 260.9 39.4Q263.1 35.3 263.1 34.7Q263.1 34 262.9 34ZM263.1 46.9Q265.9 46.9 271.9 43.5Q277.8 40.1 282.3 36.7L286.8 33.2Q287.7 33.9 287.7 34.9Q287.7 35.9 286.8 36.7Q270.3 52 261.8 52Q261.2 52 260 51.8Q248.7 64.9 240.6 64.9Q235.2 64.1 233.8 61.1Q233 59.6 233 57.3Q233 50.7 240.6 41.6Q248.2 32.4 259.7 28.1Q260.7 28.1 261.2 28.6Q261.7 29 262.1 29.1Q262.5 29.1 263.1 28.7Q263.8 28.2 264.9 28.2Q266 28.1 267.2 29.4Q268.8 30.7 268.8 32.6Q268.8 38.2 263.1 46.9ZM279.2 59.9Q282.5 59.9 289.2 56.1Q296 52.2 301.4 47.7Q306.7 43.2 306.7 41.4Q306.7 41.1 306.4 41.1Q304.2 41.1 297.1 45.6Q290.1 50 284.1 54.6Q278.1 59.1 278.1 59.5Q278.1 59.9 279.2 59.9ZM304.6 17.7Q305.7 17.7 307 19.4Q308.3 21 308.3 21.8Q308.3 22.6 308 22.9Q301.1 28.9 294.6 35.5Q288.1 42.1 285 45.7L282 49.3Q281.2 50.1 281.2 50.4Q281.2 50.7 281.4 50.7Q281.6 50.7 281.9 50.4L282.8 49.7Q299.2 35.1 308.3 35.1Q309.5 35.1 310.5 35.8Q313.9 38.6 313.9 42.2Q313.9 45.7 308.8 51.2Q303.8 56.7 296.4 60.9Q289 65 284 65Q279.1 65 277.5 62.4L276.4 60.8Q276.3 60.7 276.1 60.7Q273.9 60.7 261.5 74.7Q249.2 88.7 245.7 95Q245.3 96.8 244.1 96.8Q243.5 96.8 243 96.4L238.5 92.9Q238.1 92.7 238.1 92Q238.1 90.8 253.2 72.4Q268.4 53.9 285 35.8Q301.6 17.7 304.6 17.7Z";

const VIA: Record<string, string> = { sumit: "כרטיס אשראי", max: "כרטיס אשראי", card_phone: "כרטיס אשראי", bit: "ביט", paybox: "פייבוקס", transfer: "העברה בנקאית", cash: "מזומן" };
const money = (n: unknown) => "₪" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: string) => new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" });

const bidi = bidiFactory();
// PDF text is drawn left to right, so Hebrew lines are reordered for display first
const visual = (s: string) => bidi.getReorderedString(s, bidi.getEmbeddingLevels(s, "rtl"));

let fonts: Promise<Uint8Array[]> | null = null;
export const loadFonts = () => fonts ??= Promise.all(["regular", "bold"].map(async (n) => {
  const r = await fetch(`https://www.elyashop.net/fonts/receipt-${n}.ttf`);
  if (!r.ok) throw new Error("טעינת הגופן נכשלה");
  return new Uint8Array(await r.arrayBuffer());
})).catch((e) => { fonts = null; throw e; });

export async function buildPdf(r: any, files: Uint8Array[], sample = false) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [reg, bold] = await Promise.all(files.map((f) => pdf.embedFont(f, { subset: false })));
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

  text(r.issuer.name, { size: 18, b: true }); text(`קבלה ${r.number}`, { size: 20, b: true, left: true }); y -= 20;
  text("Elyashop"); text(`תאריך: ${day(r.issued_at)}`, { left: true }); y -= 16;
  text(`עוסק פטור ${r.issuer.businessId}`); text(sample ? "דוגמה, לא קבלה" : r.printed_at ? "העתק" : "מקור", { left: true, b: true }); y -= 16;
  if (r.issuer.address) text(r.issuer.address);
  text("מסמך ממוחשב", { left: true, b: true, size: 14 }); y -= 14; rule(1.5); y -= 28;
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
  text("חתימה:"); page.drawSvgPath(SIGNATURE, { x: R - 50 - 130, y: y + 25, scale: 0.414, color: rgb(0.1, 0.23, 0.5), borderWidth: 0 }); y -= 50;
  text("המסמך חתום בחתימה אלקטרונית. החתימה מאפשרת לזהות כל שינוי בקובץ.", { size: 10 });
  pdf.setTitle(sample ? "דוגמה" : `קבלה ${r.number}`); pdf.setAuthor(r.issuer.name); pdf.setCreator("Elyashop");
  return pdf;
}
