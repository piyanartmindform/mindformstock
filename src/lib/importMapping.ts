// Turn spreadsheet rows into quotation items using a column mapping the user chooses (Phase 2B).
// Suggestions are only a starting point: no single template is required, and nothing is saved until the user
// reviews the preview. Totals are always recomputed by the database; a mapped "amount" column is only compared.
import { lineTotal, scaledToString, toScaled, type QuotationItemInput } from "@/lib/quotations";

export type FieldKey = "description" | "item_code" | "group_name" | "unit" | "quantity" | "unit_price" | "discount_amount" | "line_total";
export type Mapping = Partial<Record<FieldKey, number>>; // field -> column index

export const FIELDS: { key: FieldKey; label: string; required?: boolean; hint?: string }[] = [
  { key: "description", label: "รายละเอียด / ชื่อรายการ", required: true },
  { key: "quantity", label: "จำนวน", hint: "ถ้าไม่เลือก ใช้ 1" },
  { key: "unit_price", label: "ราคาต่อหน่วย", required: true },
  { key: "unit", label: "หน่วย" },
  { key: "item_code", label: "รหัสสินค้า" },
  { key: "group_name", label: "กลุ่มงาน", hint: "ถ้าไม่เลือก ใช้แถวหัวข้อในไฟล์" },
  { key: "discount_amount", label: "ส่วนลด (บาท)" },
  { key: "line_total", label: "จำนวนเงิน (ไว้ตรวจเทียบ)", hint: "ไม่ใช้คำนวณ ใช้เทียบกับที่ระบบคำนวณ" },
];

// header words, checked as exact matches first, then as "contains" in this order
const SYNONYMS: Record<FieldKey, string[]> = {
  line_total: ["จำนวนเงิน", "ราคารวม", "ยอดรวม", "รวมเงิน", "amount", "total", "linetotal", "รวม"],
  unit_price: ["ราคาต่อหน่วย", "ราคา/หน่วย", "หน่วยละ", "unitprice", "price", "rate", "ราคา"],
  discount_amount: ["ส่วนลด", "discount", "disc"],
  quantity: ["จำนวน", "qty", "quantity", "ปริมาณ", "q'ty"],
  unit: ["หน่วย", "unit", "uom"],
  item_code: ["รหัสสินค้า", "รหัส", "code", "itemcode", "sku", "model", "รุ่น", "partno"],
  group_name: ["หมวด", "หมวดหมู่", "กลุ่ม", "กลุ่มงาน", "group", "category", "section"],
  description: ["รายละเอียด", "รายการ", "description", "item", "ชื่อสินค้า", "สินค้า", "product", "name", "detail"],
};
const norm = (s: string) => s.toLowerCase().replace(/[\s._\-:()]/g, "");

export function suggestMapping(header: string[]): Mapping {
  const cols = header.map(norm);
  const used = new Set<number>();
  const out: Mapping = {};
  for (const pass of ["exact", "contains"] as const) {
    for (const key of Object.keys(SYNONYMS) as FieldKey[]) {
      if (out[key] !== undefined) continue;
      for (const word of SYNONYMS[key].map(norm)) {
        const idx = cols.findIndex((c, i) => !used.has(i) && c !== "" && (pass === "exact" ? c === word : c.includes(word)));
        if (idx >= 0) {
          out[key] = idx;
          used.add(idx);
          break;
        }
      }
    }
  }
  return out;
}

// header row = the first row (within 20) that looks like column titles, else the first row with 2+ cells
export function suggestHeaderRow(rows: string[][]): number {
  const limit = Math.min(rows.length, 20);
  for (let i = 0; i < limit; i++) if (Object.keys(suggestMapping(rows[i])).length >= 2) return i;
  for (let i = 0; i < limit; i++) if (rows[i].filter(Boolean).length >= 2) return i;
  return 0;
}

// "1,234.50", "฿ 1,234", "1 234.5 บาท", "(500)" -> exact decimal string; "" -> ""; anything else -> null
export function parseNumber(raw: string | undefined): string | null {
  let s = (raw ?? "").replace(/[\s\u00a0]/g, "").replace(/^฿|บาท$|THB$|^THB/gi, "").replace(/,/g, "");
  if (s === "" || s === "-") return "";
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return neg ? `-${s}` : s;
  if (/^-?\d+(\.\d+)?e[+-]?\d+$/i.test(s)) {
    // Excel stores some numbers in scientific notation (e.g. 1.5E-2)
    const n = Number(s);
    return Number.isFinite(n) ? String(neg ? -n : n) : null;
  }
  return null;
}

const SUMMARY_ROW = /^(รวม|ยอดรวม|รวมทั้งสิ้น|รวมเงิน|ภาษี|vat|total|subtotal|sub total|grand total|ส่วนลดท้าย|หัก|ราคารวม)/i;

export type ParsedRow = {
  rowNo: number; // 1-based row number in the sheet, as the user sees it
  cells: string[];
  item: QuotationItemInput | null; // null = not importable
  note: string | null; // why it's skipped / what to check
  kind: "item" | "heading" | "summary" | "invalid";
};

export function buildRows(rows: string[][], headerRow: number, map: Mapping): ParsedRow[] {
  const out: ParsedRow[] = [];
  let currentGroup = "";
  const cell = (r: string[], k: FieldKey) => (map[k] === undefined ? "" : (r[map[k] as number] ?? "").trim());
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.every((c) => !c)) continue;
    const rowNo = i + 1;
    const desc = cell(r, "description");
    const qtyRaw = cell(r, "quantity");
    const priceRaw = cell(r, "unit_price");
    const discRaw = cell(r, "discount_amount");
    const totalRaw = cell(r, "line_total");
    const price = parseNumber(priceRaw);
    const qty = map.quantity === undefined ? "1" : parseNumber(qtyRaw);
    const disc = parseNumber(discRaw);

    if (!desc) {
      if (priceRaw || qtyRaw) out.push({ rowNo, cells: r, item: null, kind: "invalid", note: "ไม่มีรายละเอียด" });
      continue;
    }
    if (SUMMARY_ROW.test(desc) && (!qtyRaw || map.quantity === undefined)) {
      out.push({ rowNo, cells: r, item: null, kind: "summary", note: "แถวสรุปยอด — ไม่นำเข้า (ระบบคำนวณเอง)" });
      continue;
    }
    if (priceRaw === "" && (qtyRaw === "" || map.quantity === undefined)) {
      // a title row like "งานเฟอร์นิเจอร์": becomes the group of the rows below when no group column is mapped
      if (map.group_name === undefined) currentGroup = desc;
      out.push({ rowNo, cells: r, item: null, kind: "heading", note: map.group_name === undefined ? "หัวข้อกลุ่มงานของแถวถัดไป" : "ไม่มีราคา — ไม่นำเข้า" });
      continue;
    }
    const problems: string[] = [];
    if (price === null || price === "") problems.push("ราคาต่อหน่วยไม่ใช่ตัวเลข");
    else if (Number(price) < 0) problems.push("ราคาติดลบ");
    if (qty === null || qty === "" || Number(qty) <= 0) problems.push("จำนวนต้องเป็นตัวเลขมากกว่า 0");
    if (disc === null) problems.push("ส่วนลดไม่ใช่ตัวเลข");
    else if (disc !== "" && Number(disc) < 0) problems.push("ส่วนลดติดลบ");
    if (problems.length) {
      out.push({ rowNo, cells: r, item: null, kind: "invalid", note: problems.join(", ") });
      continue;
    }
    const item: QuotationItemInput = {
      item_code: cell(r, "item_code"),
      description: desc,
      group_name: cell(r, "group_name") || currentGroup,
      unit: cell(r, "unit"),
      quantity: qty as string,
      unit_price: price as string,
      discount_amount: disc ?? "",
    };
    const computed = lineTotal(item);
    if (computed < 0) {
      out.push({ rowNo, cells: r, item: null, kind: "invalid", note: "ส่วนลดมากกว่ามูลค่ารายการ" });
      continue;
    }
    let note: string | null = null;
    const fileTotal = parseNumber(totalRaw);
    if (map.line_total !== undefined && fileTotal) {
      const fileSatang = toScaled(fileTotal, 2);
      const ours = toScaled(String(computed), 2);
      if (fileSatang !== null && ours !== null && fileSatang !== ours)
        note = `จำนวนเงินในไฟล์ ${scaledToString(fileSatang, 2)} ไม่ตรงกับที่คำนวณได้ ${scaledToString(ours, 2)}`;
    }
    if (toScaled(qty as string, 3) !== null && /\.\d{4,}$/.test(qty as string)) note = [note, "จำนวนมีทศนิยมเกิน 3 ตำแหน่ง ระบบจะปัด"].filter(Boolean).join(" · ");
    if (/\.\d{3,}$/.test(price as string)) note = [note, "ราคามีทศนิยมเกิน 2 ตำแหน่ง ระบบจะปัด"].filter(Boolean).join(" · ");
    out.push({ rowNo, cells: r, item, kind: "item", note });
  }
  return out;
}

export const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
