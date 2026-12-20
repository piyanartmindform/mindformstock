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

// Exact decimal text for a number written in scientific notation ("1.5E-2" -> "0.015", "1.2E+3" -> "1200").
// Done on the digits, never through floating point. null when the exponent is absurd.
export function expandExponent(s: string): string | null {
  const m = s.match(/^(\d*)(?:\.(\d*))?e([+-]?\d+)$/i);
  if (!m || (m[1] === "" && (m[2] ?? "") === "")) return null;
  const exp = Number(m[3]);
  if (!Number.isInteger(exp) || Math.abs(exp) > 30) return null;
  const digits = `${m[1]}${m[2] ?? ""}`;
  const point = m[1].length + exp; // position of the decimal point inside `digits`
  const intPart = point <= 0 ? "0" : digits.slice(0, point).padEnd(point, "0");
  const fracPart = point < 0 ? "0".repeat(-point) + digits : digits.slice(Math.max(point, 0));
  const i = intPart.replace(/^0+(?=\d)/, "");
  const f = fracPart.replace(/0+$/, "");
  return f ? `${i}.${f}` : i;
}

// The number Excel shows for a stored cell value: 15 significant digits, so binary noise such as
// 0.30000000000000004 or 1234.5600000000001 reads as 0.3 / 1234.56. Non-numbers are returned unchanged.
export function excelNumberText(v: string): string {
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(v)) return v;
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  const [mant, exp = "0"] = Math.abs(n).toPrecision(15).split("e");
  const plain = expandExponent(`${mant}e${exp}`);
  if (plain === null) return v;
  return n < 0 && plain !== "0" ? `-${plain}` : plain;
}

// "1,234.50", "฿ 1,234", "1 234.5 บาท", "(500)", "1.5E-2" -> exact decimal string; "" -> ""; anything else -> null.
// A comma is accepted only as a thousands separator in groups of three, so "12,50" (decimal comma) or "1,2345" is
// refused instead of silently becoming 1250 / 12345.
export function parseNumber(raw: string | undefined): string | null {
  let s = (raw ?? "").replace(/[\s\u00a0]/g, "").replace(/^฿|บาท$|THB$|^THB/gi, "");
  if (s === "" || s === "-") return "";
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (s[0] === "-" || s[0] === "+") {
    if (s[0] === "-") neg = !neg;
    s = s.slice(1);
  }
  if (s.includes(",")) {
    if (!/^\d{1,3}(,\d{3})+(\.\d*)?(e[+-]?\d+)?$/i.test(s)) return null;
    s = s.replace(/,/g, "");
  }
  let out: string | null = null;
  if (/^(\d+(\.\d*)?|\.\d+)$/.test(s)) out = s.replace(/\.$/, "").replace(/^\./, "0.");
  else if (/^(\d+(\.\d*)?|\.\d+)e[+-]?\d+$/i.test(s)) out = expandExponent(s);
  if (out === null) return null;
  return neg && /[1-9]/.test(out) ? `-${out}` : out;
}

// Why a cell could not be read as a number, in words the user can act on.
export function numberHint(raw: string): string {
  const s = raw.replace(/[\s\u00a0]/g, "");
  if (/^-?\d+,\d{1,2}$/.test(s) || /^-?\d{1,3}(\.\d{3})+,\d+$/.test(s))
    return " — ดูเหมือนใช้ , เป็นจุดทศนิยม แก้ในไฟล์ให้ใช้จุด เช่น 12.50";
  if (s.includes(",")) return " — ใส่ , คั่นหลักไม่ถูกตำแหน่ง (ต้องคั่นทุก 3 หลัก เช่น 1,250.00)";
  return "";
}

// largest values the quotation columns hold: numeric(14,2) money, numeric(14,3) quantity
const MAX_INT_DIGITS = { money: 12, qty: 11 };
const tooBig = (v: string, digits: number) => v.replace(/^-/, "").split(".")[0].replace(/^0+/, "").length > digits;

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
    if (price === null) problems.push(`ราคาต่อหน่วย "${priceRaw}" อ่านเป็นตัวเลขไม่ได้${numberHint(priceRaw)}`);
    else if (price === "") problems.push("ไม่มีราคาต่อหน่วย");
    else if (Number(price) < 0) problems.push("ราคาติดลบ");
    else if (tooBig(price, MAX_INT_DIGITS.money)) problems.push("ราคาใหญ่เกินไป");
    else if (Number(price) > 0 && toScaled(price, 2) === BigInt(0)) problems.push(`ราคา ${price} น้อยกว่า 0.01 บาท ปัดแล้วเป็น 0`);
    if (qty === null) problems.push(`จำนวน "${qtyRaw}" อ่านเป็นตัวเลขไม่ได้${numberHint(qtyRaw)}`);
    else if (qty === "" || Number(qty) <= 0) problems.push("จำนวนต้องเป็นตัวเลขมากกว่า 0");
    else if (tooBig(qty, MAX_INT_DIGITS.qty)) problems.push("จำนวนใหญ่เกินไป");
    else if (toScaled(qty, 3) === BigInt(0)) problems.push(`จำนวน ${qty} น้อยกว่า 0.001 ปัดแล้วเป็น 0`);
    if (disc === null) problems.push(`ส่วนลด "${discRaw}" อ่านเป็นตัวเลขไม่ได้${numberHint(discRaw)}`);
    else if (disc !== "" && Number(disc) < 0) problems.push("ส่วนลดติดลบ");
    else if (disc !== "" && tooBig(disc, MAX_INT_DIGITS.money)) problems.push("ส่วนลดใหญ่เกินไป");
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
    if (map.line_total !== undefined && fileTotal === null)
      note = `จำนวนเงินในไฟล์ "${totalRaw}" อ่านเป็นตัวเลขไม่ได้${numberHint(totalRaw)} — ไม่ได้ตรวจเทียบ`;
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

// ---- totals printed in the source document --------------------------------------------------------------------
// The summary block under the items (รวม / VAT / รวมทั้งสิ้น). Read so they can be compared with the totals the
// system computes; never used to compute anything. The user can correct or clear each value before importing.
export type TotalKey = "subtotal" | "vat" | "total";
export type DocTotals = Partial<Record<TotalKey, { value: string; rowNo: number }>>;
export const TOTAL_LABEL: Record<TotalKey, string> = { subtotal: "ยอดก่อน VAT", vat: "VAT", total: "ยอดสุทธิ" };

// checked in this order: "รวมทั้งสิ้น" must win over "รวม"
const TOTAL_PATTERNS: [TotalKey, RegExp][] = [
  ["total", /^(รวมทั้งสิ้น|ยอดรวมทั้งสิ้น|จำนวนเงินรวมทั้งสิ้น|รวมเงินทั้งสิ้น|ยอดสุทธิ|รวมสุทธิ|ราคาสุทธิ|grand\s*total|net\s*total|total\s*amount|amount\s*due)/i],
  ["vat", /^(ภาษีมูลค่าเพิ่ม|ภาษี|vat)/i],
  ["subtotal", /^(รวมเป็นเงิน|รวมเงิน|ยอดรวม|รวม|ราคารวม|มูลค่าก่อน|ราคาก่อน|sub\s*-?\s*total|total)/i],
];

export function findDocumentTotals(rows: string[][], headerRow: number, map: Mapping, parsed: ParsedRow[]): DocTotals {
  const itemRows = new Set(parsed.filter((r) => r.kind === "item").map((r) => r.rowNo));
  const out: DocTotals = {};
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || itemRows.has(i + 1)) continue;
    // the label may sit in any column (often merged cells left of the amount)
    let key: TotalKey | undefined;
    let labelCol = -1;
    for (let c = 0; c < r.length && !key; c++) {
      const text = (r[c] ?? "").trim();
      if (!text || parseNumber(text) !== null) continue;
      const hit = TOTAL_PATTERNS.find(([, re]) => re.test(text));
      if (hit) {
        key = hit[0];
        labelCol = c;
      }
    }
    if (!key || out[key]) continue; // the first block after the items wins
    // amount: the mapped "จำนวนเงิน" column if it holds a number, else the right-most number after the label
    let value: string | null = null;
    if (map.line_total !== undefined && map.line_total !== labelCol) value = parseNumber(r[map.line_total]) || null;
    for (let c = r.length - 1; !value && c > labelCol; c--) value = parseNumber(r[c]) || null;
    if (value) out[key] = { value, rowNo: i + 1 };
  }
  return out;
}
