// Turn spreadsheet rows into quotation items using a column mapping the user chooses (Phase 2B + Smart Import).
// Suggestions are only a starting point: no single template is required, and nothing is saved until the user
// reviews the preview. Totals are always recomputed by the database; amounts printed in the file are only compared,
// and a difference is explained, never "fixed" by changing a number.
import { lineTotal, scaledToString, toScaled, type QuotationItemInput } from "@/lib/quotations";

export type FieldKey =
  | "description"
  | "item_code"
  | "group_name"
  | "unit"
  | "quantity"
  | "unit_price"
  | "material_unit_price"
  | "labour_unit_price"
  | "material_amount"
  | "labour_amount"
  | "discount_amount"
  | "discount_percent"
  | "line_total";
export type Mapping = Partial<Record<FieldKey, number>>; // field -> column index

export const FIELDS: { key: FieldKey; label: string; required?: boolean; hint?: string; advanced?: boolean }[] = [
  { key: "description", label: "รายละเอียด / ชื่อรายการ", required: true },
  { key: "quantity", label: "จำนวน", hint: "ถ้าไม่เลือก ใช้ 1" },
  { key: "unit_price", label: "ราคาต่อหน่วย", hint: "หรือเลือก ค่าวัสดุ + ค่าแรง / จำนวนเงิน (ราคาเหมา)" },
  { key: "unit", label: "หน่วย" },
  { key: "item_code", label: "รหัสสินค้า" },
  { key: "group_name", label: "กลุ่มงาน", hint: "ถ้าไม่เลือก ใช้แถวหัวข้อในไฟล์" },
  { key: "line_total", label: "จำนวนเงิน", hint: "ใช้เทียบ และเป็นราคาเหมาเมื่อไม่มีราคาต่อหน่วย" },
  { key: "discount_amount", label: "ส่วนลด (บาท)" },
  { key: "discount_percent", label: "ส่วนลด (%)", advanced: true },
  { key: "material_unit_price", label: "ค่าวัสดุ ต่อหน่วย", advanced: true },
  { key: "labour_unit_price", label: "ค่าแรง ต่อหน่วย", advanced: true },
  { key: "material_amount", label: "ค่าวัสดุ จำนวนเงิน", hint: "ไว้ตรวจเทียบ", advanced: true },
  { key: "labour_amount", label: "ค่าแรง จำนวนเงิน", hint: "ไว้ตรวจเทียบ", advanced: true },
];

// header words, checked as exact matches first, then as "contains" in this order
const SYNONYMS: Partial<Record<FieldKey, string[]>> = {
  line_total: ["จำนวนเงิน", "จำนวนงิน", "มูลค่าก่อนvat", "มูลค่าก่อนภาษี", "ราคาก่อนvat", "ราคารวม", "ยอดรวม", "รวมเงิน", "เป็นเงิน", "amount", "total", "linetotal", "รวม", "มูลค่า"],
  unit_price: ["ราคาต่อหน่วย", "ราคา/หน่วย", "หน่วยละ", "unitprice", "price", "rate", "ราคา"],
  discount_amount: ["ส่วนลด", "discount", "disc"],
  quantity: ["จำนวน", "qty", "quantity", "ปริมาณ", "q'ty"],
  unit: ["หน่วย", "unit", "uom"],
  item_code: ["รหัสสินค้า", "รหัส", "code", "itemcode", "sku", "model", "รุ่น", "partno"],
  group_name: ["หมวด", "หมวดหมู่", "กลุ่ม", "กลุ่มงาน", "group", "category", "section"],
  description: ["รายละเอียด", "รายการ", "description", "item", "ชื่อสินค้า", "สินค้า", "product", "name", "detail"],
};
const norm = (s: string) => s.toLowerCase().replace(/[\s._\-:()]/g, "");
const MATERIAL = /วัสดุ|ค่าของ|material/i;
const LABOUR = /ค่าแรง|แรงงาน|labou?r|ค่าติดตั้ง|installation/i;
const AMOUNT_WORD = /จำนวน\s*เ?งิน|ยอดเงิน|เป็นเงิน|รวม|amount|total/i;
const NOT_PRICE = /กลุ่ม|หมวด|ประเภท|ชนิด|รายละเอียด|group|category|type|spec/i; // "กลุ่มวัสดุ" is a text column
const PERCENT_DISC = /(ส่วนลด|disc).*%|%.*(ส่วนลด|disc)/i;
export const HEADER_JOIN = " › ";

export function suggestMapping(header: string[]): Mapping {
  const cols = header.map((h) => norm(h ?? ""));
  const used = new Set<number>();
  const out: Mapping = {};
  const take = (key: FieldKey, i: number) => {
    if (out[key] !== undefined || used.has(i)) return;
    out[key] = i;
    used.add(i);
  };
  // material / labour split and percent discounts first: their labels also contain "price" / "amount" / "discount".
  // A repeat of such a column (e.g. a cost table to the right) is kept away from the general fields too.
  const special = new Set<number>();
  header.forEach((raw, i) => {
    if (!raw) return;
    const last = raw.split(HEADER_JOIN).pop() ?? raw;
    if (PERCENT_DISC.test(raw)) {
      take("discount_percent", i);
      special.add(i);
      return;
    }
    const mat = MATERIAL.test(raw);
    const lab = LABOUR.test(raw);
    if (mat === lab || NOT_PRICE.test(raw)) return; // neither, "รวมค่าวัสดุและค่าแรง" (= the line amount), or a category
    const amount = AMOUNT_WORD.test(last) && !/ต่อหน่วย|หน่วยละ|\/\s*หน่วย|unit/i.test(last);
    take(mat ? (amount ? "material_amount" : "material_unit_price") : amount ? "labour_amount" : "labour_unit_price", i);
    special.add(i);
  });
  special.forEach((i) => used.add(i));
  for (const pass of ["exact", "contains"] as const) {
    for (const key of Object.keys(SYNONYMS) as FieldKey[]) {
      if (out[key] !== undefined) continue;
      for (const word of (SYNONYMS[key] ?? []).map(norm)) {
        const idx = cols.findIndex((c, i) => !used.has(i) && c !== "" && (pass === "exact" ? c === word : c.includes(word)));
        if (idx >= 0) {
          take(key, idx);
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
  for (let i = 0; i < limit; i++) if (Object.keys(suggestMapping(rows[i] ?? [])).length >= 2) return i;
  for (let i = 0; i < limit; i++) if ((rows[i] ?? []).filter(Boolean).length >= 2) return i;
  return 0;
}

// ---- table area: header rows (merged cells), column range ------------------------------------------------------
export type Merge = { r1: number; c1: number; r2: number; c2: number }; // 0-based, inclusive
export type TableSpec = { headerRow: number; headerRows: number; colFrom: number; colTo: number; rowTo: number | null };

// a cell's value, or the value of the merged block it belongs to
function mergedValue(rows: string[][], merges: Merge[], r: number, c: number): string {
  const v = (rows[r]?.[c] ?? "").trim();
  if (v) return v;
  const m = merges.find((x) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2);
  return m ? (rows[m.r1]?.[m.c1] ?? "").trim() : "";
}

// one label per column from 1-3 header rows: "ค่าวัสดุ › ราคาต่อหน่วย". Columns outside the range are "".
export function combinedHeader(rows: string[][], merges: Merge[], t: Pick<TableSpec, "headerRow" | "headerRows" | "colFrom" | "colTo">): string[] {
  const out: string[] = [];
  for (let c = 0; c <= t.colTo; c++) {
    if (c < t.colFrom) {
      out.push("");
      continue;
    }
    const parts: string[] = [];
    for (let r = t.headerRow; r < t.headerRow + t.headerRows; r++) {
      const v = mergedValue(rows, merges, r, c).replace(/\s+/g, " ");
      if (v && !parts.includes(v)) parts.push(v);
    }
    out.push(parts.join(HEADER_JOIN));
  }
  return out;
}

const isNumberCell = (s: string) => s.trim() !== "" && parseNumber(s) !== null && parseNumber(s) !== "";
export const rowWidth = (rows: string[][], from: number, n = 60) => Math.max(0, ...rows.slice(from, from + n).map((r) => r?.length ?? 0));

// Guess the whole table: header row, how many header rows (merged two-level headers), the columns that belong to the
// quotation (stops after the line amount when the same headings repeat to the right, e.g. internal cost columns),
// and the mapping. The user can change every part.
export function suggestTable(rows: string[][], merges: Merge[] = []): { table: TableSpec; mapping: Mapping; cutAfter: number | null } {
  const headerRow = suggestHeaderRow(rows);
  const width = Math.max(1, rowWidth(rows, headerRow));
  let headerRows = 1;
  const spans = merges.some((m) => m.r1 === headerRow && m.c2 > m.c1);
  for (let k = 1; k <= 2; k++) {
    const r = rows[headerRow + k] ?? [];
    const texts = r.filter((c) => c && c.trim());
    if (!texts.length || texts.some(isNumberCell)) break;
    const words = Object.keys(suggestMapping(r)).length;
    if (!(words >= 2 || (spans && words >= 1))) break;
    headerRows = k + 1;
  }
  const full: TableSpec = { headerRow, headerRows, colFrom: 0, colTo: width - 1, rowTo: null };
  const labels = combinedHeader(rows, merges, full);
  let mapping = suggestMapping(labels);
  let cutAfter: number | null = null;
  const total = mapping.line_total;
  if (total !== undefined) {
    const seen = new Set(labels.slice(0, total + 1).map(norm).filter(Boolean));
    const repeat = labels.slice(total + 1).some((l) => l && (seen.has(norm(l)) || MATERIAL.test(l) || LABOUR.test(l) || /ราคา|price|cost|ต้นทุน/i.test(l)));
    if (repeat) {
      cutAfter = total;
      full.colTo = total;
      mapping = suggestMapping(combinedHeader(rows, merges, full));
    }
  }
  mapping = refineDescription(rows, full, labels, mapping);
  return { table: full, mapping, cutAfter };
}

// One heading merged over several columns (e.g. "รายการ" over B-D): the description is the column holding the
// most text on priced rows; a column of short codes next to it becomes the item code.
function refineDescription(rows: string[][], t: TableSpec, labels: string[], map: Mapping): Mapping {
  const d = map.description;
  if (d === undefined) return map;
  const same = labels.map((l, i) => (l && l === labels[d] && i >= t.colFrom && i <= t.colTo ? i : -1)).filter((i) => i >= 0);
  if (same.length < 2) return map;
  const priceCols = [map.unit_price, map.material_unit_price, map.labour_unit_price, map.line_total, map.quantity].filter((x): x is number => x !== undefined);
  const data = rows.slice(t.headerRow + t.headerRows, t.headerRow + t.headerRows + 300).filter((r) => priceCols.some((c) => isNumberCell(r?.[c] ?? "")));
  const stat = same.map((c) => {
    const vals = data.map((r) => (r?.[c] ?? "").trim()).filter(Boolean);
    return { c, chars: vals.reduce((s, v) => s + v.length, 0), n: vals.length, short: vals.every((v) => v.length <= 24 && !/\s{2,}/.test(v)) };
  });
  const best = stat.reduce((a, b) => (b.chars > a.chars ? b : a));
  const out: Mapping = { ...map, description: best.c };
  if (out.item_code === undefined) {
    const code = stat.filter((s) => s.c !== best.c && s.n > 0 && s.short).sort((a, b) => b.n - a.n)[0];
    if (code) out.item_code = code.c;
  }
  return out;
}

// ---- numbers -------------------------------------------------------------------------------------------------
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

// "10%", "10 %", "10" -> "10"; anything else -> null
export function parsePercent(raw: string | undefined): string | null {
  const s = (raw ?? "").replace(/[\s\u00a0]/g, "").replace(/%$/, "");
  return parseNumber(s);
}

// Why a cell could not be read as a number, in words the user can act on.
export function numberHint(raw: string): string {
  const s = raw.replace(/[\s\u00a0]/g, "");
  if (/^-?\d+,\d{1,2}$/.test(s) || /^-?\d{1,3}(\.\d{3})+,\d+$/.test(s))
    return " — ดูเหมือนใช้ , เป็นจุดทศนิยม แก้ในไฟล์ให้ใช้จุด เช่น 12.50";
  if (s.includes(",")) return " — ใส่ , คั่นหลักไม่ถูกตำแหน่ง (ต้องคั่นทุก 3 หลัก เช่น 1,250.00)";
  return "";
}

// a / b rounded half away from zero (b > 0), like PostgreSQL round(numeric)
function divRound(a: bigint, b: bigint): bigint {
  const neg = a < BigInt(0);
  const abs = neg ? -a : a;
  const q = (abs * BigInt(2) + b) / (b * BigInt(2));
  return neg ? -q : q;
}
const ZERO = BigInt(0);
const satang = (v: string) => toScaled(v, 2) as bigint;
const baht = (v: bigint) => scaledToString(v, 2);
const fmt = (v: bigint) => {
  const s = scaledToString(v < ZERO ? -v : v, 2);
  const [i, f] = s.split(".");
  return `${v < ZERO ? "-" : ""}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
};
export const formatSatang = fmt;

// percent of an amount in satang, rounded half away from zero to the satang (percent with up to 4 decimals)
export function percentOf(amountSatang: bigint, percent: string): bigint | null {
  const p = toScaled(percent, 4);
  if (p === null) return null;
  return divRound(amountSatang * p, BigInt(1000000));
}

// largest values the quotation columns hold: numeric(14,2) money, numeric(14,3) quantity
const MAX_INT_DIGITS = { money: 12, qty: 11 };
const tooBig = (v: string, digits: number) => v.replace(/^-/, "").split(".")[0].replace(/^0+/, "").length > digits;

const SUMMARY_ROW = /^(รวม|ยอดรวม|รวมทั้งสิ้น|รวมเงิน|ภาษี|vat|total|subtotal|sub total|grand total|ส่วนลดท้าย|หัก|ราคารวม)/i;
const END_OF_TABLE = /^(หมายเหตุ|เงื่อนไข|remarks?\b|notes?\b|terms\b|payment\b)/i;
const LUMP = /^(เหมา|ls|l\.s\.?|lot|lump\s*sum|job)$/i;
const DETAIL_LINE = /^([-–•*·]|\(|ขนาด|สี\b|สี[^\s]|วัสดุ|ประกอบด้วย|รายละเอียด|size|dim|color|material|spec)/i;
const HEADING_LIKE = /^(หมวด|งาน|ส่วน|section|ห้อง|ชั้น|zone|โซน|[A-Z]{1,4}-?\d+|\d+(\.\d+)*[.)]?\s)/i;

export type RowKind = "item" | "heading" | "continuation" | "summary" | "invalid" | "ignored";
export type RowOverride = "heading" | "continuation" | "skip";

export type ParsedRow = {
  rowNo: number; // 1-based row number in the sheet, as the user sees it
  cells: string[];
  item: QuotationItemInput | null; // null = not importable
  note: string | null; // why it's skipped / what to check
  kind: RowKind;
  text?: string; // heading / continuation text
  fileAmount?: string; // amount printed in the file for this row (exact decimal), when mapped
  diff?: bigint; // computed - file, in satang, when they differ
  detected?: RowKind; // what the system guessed, when the user overrode it
};

export type BuildOptions = {
  headerRows?: number;
  colFrom?: number;
  colTo?: number;
  rowTo?: number | null; // last data row, 0-based inclusive
  overrides?: Record<number, RowOverride>; // by 1-based row number
};

// Copy of the rows with every cell outside the chosen column range blanked (indexes kept, so letters still match).
export function clipRows(rows: string[][], from: number, to: number): string[][] {
  if (from <= 0 && to >= 10000) return rows;
  return rows.map((r) => (r ?? []).map((c, i) => (i < from || i > to ? "" : c)));
}

export function buildRows(allRows: string[][], headerRow: number, map: Mapping, opts: BuildOptions = {}): ParsedRow[] {
  const rows = clipRows(allRows, opts.colFrom ?? 0, opts.colTo ?? 10000);
  const first = headerRow + (opts.headerRows ?? 1);
  const last = Math.min(rows.length - 1, opts.rowTo ?? rows.length - 1);
  const out: ParsedRow[] = [];
  let currentGroup = "";
  let ended = false;
  const cell = (r: string[], k: FieldKey) => (map[k] === undefined ? "" : (r[map[k] as number] ?? "").trim());
  const has = (k: FieldKey) => map[k] !== undefined;
  const lastItem = () => {
    for (let k = out.length - 1; k >= 0; k--) {
      if (out[k].kind === "item" || out[k].kind === "invalid") return out[k].kind === "item" ? out[k] : null;
      if (out[k].kind !== "continuation") return null;
    }
    return null;
  };
  for (let i = first; i <= last; i++) {
    const r = rows[i];
    if (!r || r.every((c) => !c)) continue;
    const rowNo = i + 1;
    const override = opts.overrides?.[rowNo];
    const desc = cell(r, "description");
    // text of the row for headings: the description, else the first text cell (e.g. a section code left of it)
    const text = desc || r.find((c) => c && !isNumberCell(c))?.trim() || "";
    if (ended) {
      out.push({ rowNo, cells: r, item: null, kind: "ignored", note: "ท้ายตาราง — ไม่นำเข้า", text });
      continue;
    }
    if (override === "skip") {
      out.push({ rowNo, cells: r, item: null, kind: "ignored", note: "ผู้ใช้เลือกไม่นำเข้าแถวนี้", text });
      continue;
    }
    const qtyRaw = cell(r, "quantity");
    const priceRaw = cell(r, "unit_price");
    const matRaw = cell(r, "material_unit_price");
    const labRaw = cell(r, "labour_unit_price");
    const amtRaw = cell(r, "line_total");
    const matAmtRaw = cell(r, "material_amount");
    const labAmtRaw = cell(r, "labour_amount");
    const discRaw = cell(r, "discount_amount");
    const pctRaw = cell(r, "discount_percent");
    const qtyIsLump = LUMP.test(qtyRaw);
    const anyPrice = [priceRaw, matRaw, labRaw, amtRaw, matAmtRaw, labAmtRaw].some((v) => v !== "");
    const anyQty = has("quantity") && qtyRaw !== "" && !qtyIsLump;

    // grand total / notes: the table ends here
    if (!anyQty && !override && text && (TOTAL_PATTERNS[0][1].test(text) || (END_OF_TABLE.test(text) && out.some((o) => o.kind === "item")))) {
      out.push({ rowNo, cells: r, item: null, kind: "summary", note: "แถวสรุปยอด / ท้ายตาราง — ไม่นำเข้า (ระบบคำนวณเอง)", text });
      ended = true;
      continue;
    }
    if (!desc && !override && !anyQty && text && TOTAL_PATTERNS.some(([, re]) => re.test(text))) {
      out.push({ rowNo, cells: r, item: null, kind: "summary", note: "แถวสรุปยอด — ไม่นำเข้า (ระบบคำนวณเอง)", text });
      continue;
    }
    if (desc && SUMMARY_ROW.test(desc) && !anyQty && !override) {
      out.push({ rowNo, cells: r, item: null, kind: "summary", note: "แถวสรุปยอด — ไม่นำเข้า (ระบบคำนวณเอง)", text });
      continue;
    }
    // template filler: no description or quantity, and every number is 0 (e.g. formulas on unused rows)
    if (!desc && !override && (anyPrice || qtyRaw) && [qtyRaw, priceRaw, matRaw, labRaw, amtRaw, matAmtRaw, labAmtRaw, discRaw, pctRaw].every((v) => v === "" || /^-?0*(\.0*)?%?$/.test(v.replace(/[,\s฿]/g, "")))) {
      out.push({ rowNo, cells: r, item: null, kind: "ignored", note: "ไม่มีรายละเอียด และตัวเลขเป็น 0 — ไม่นำเข้า", text });
      continue;
    }
    if (!desc && (anyPrice || qtyRaw) && !override) {
      out.push({ rowNo, cells: r, item: null, kind: "invalid", note: "ไม่มีรายละเอียด", text });
      continue;
    }

    // a row without price and quantity: a heading (group of the rows below) or more text for the item above
    if (override === "heading" || override === "continuation" || (!anyPrice && !anyQty)) {
      if (!text) continue;
      const prev = lastItem();
      let guess: "heading" | "continuation" =
        prev && desc !== "" && !HEADING_LIKE.test(text) && (DETAIL_LINE.test(text) || text.length > 60) ? "continuation" : "heading";
      if (qtyIsLump) guess = "heading";
      const kind = override === "heading" || override === "continuation" ? override : guess;
      const detected = override && override !== guess ? guess : undefined;
      if (kind === "continuation" && prev?.item) {
        prev.item.description = `${prev.item.description}\n${text}`;
        out.push({ rowNo, cells: r, item: null, kind, note: `ต่อรายละเอียดของแถว ${prev.rowNo}`, text, detected });
      } else if (kind === "continuation") {
        out.push({ rowNo, cells: r, item: null, kind: "ignored", note: "ไม่มีรายการด้านบนให้ต่อรายละเอียด — ไม่นำเข้า", text, detected });
      } else {
        if (!has("group_name")) currentGroup = text;
        out.push({ rowNo, cells: r, item: null, kind: "heading", note: has("group_name") ? "ไม่มีราคา — ไม่นำเข้า" : "หัวข้อกลุ่มงานของแถวถัดไป", text, detected });
      }
      continue;
    }

    const problems: string[] = [];
    const notes: string[] = [];
    const num = (raw: string, label: string, kind: "money" | "qty") => {
      const v = parseNumber(raw);
      if (v === null) problems.push(`${label} "${raw}" อ่านเป็นตัวเลขไม่ได้${numberHint(raw)}`);
      else if (v !== "" && Number(v) < 0) problems.push(`${label}ติดลบ`);
      else if (v !== "" && tooBig(v, MAX_INT_DIGITS[kind])) problems.push(`${label}ใหญ่เกินไป`);
      return v;
    };
    // quantity: not mapped, blank with only an amount, or "เหมา" = 1
    let qty = !has("quantity") || qtyIsLump || (qtyRaw === "" && !priceRaw && !matRaw && !labRaw) ? "1" : num(qtyRaw, "จำนวน", "qty");
    if (qty !== null && qty !== "" && Number(qty) > 0 && toScaled(qty, 3) === ZERO) problems.push(`จำนวน ${qty} น้อยกว่า 0.001 ปัดแล้วเป็น 0`);
    else if (qty === "" || (qty !== null && Number(qty) <= 0)) problems.push("จำนวนต้องเป็นตัวเลขมากกว่า 0");
    const price = num(priceRaw, "ราคาต่อหน่วย", "money");
    const mat = num(matRaw, "ค่าวัสดุ", "money");
    const lab = num(labRaw, "ค่าแรง", "money");
    const amt = num(amtRaw, "จำนวนเงิน", "money");
    const matAmt = num(matAmtRaw, "ค่าวัสดุ (จำนวนเงิน)", "money");
    const labAmt = num(labAmtRaw, "ค่าแรง (จำนวนเงิน)", "money");
    const disc = num(discRaw, "ส่วนลด", "money");
    const pct = pctRaw === "" ? "" : parsePercent(pctRaw);
    if (pct === null) problems.push(`ส่วนลด % "${pctRaw}" อ่านเป็นตัวเลขไม่ได้`);
    else if (pct !== "" && (Number(pct) < 0 || Number(pct) > 100)) problems.push("ส่วนลด % ต้องอยู่ระหว่าง 0–100");
    if (disc && pct) problems.push("มีทั้งส่วนลดบาทและ % ในแถวเดียวกัน — เลือกใช้คอลัมน์เดียว");

    // unit price: column, or material + labour, or amount ÷ quantity (lump sum). Never adjusted to fit.
    let unit: string | null = null;
    let material: string | undefined;
    let labour: string | undefined;
    let lump = false;
    const qtyScaled = qty && !problems.length ? toScaled(qty, 3) : null;
    const fromAmount = (a: string, label: string): string | null => {
      if (!qtyScaled) return null;
      const s = satang(a) * BigInt(1000);
      if (s % qtyScaled !== ZERO) {
        problems.push(`${label} ${fmt(satang(a))} หารด้วยจำนวน ${qty} ไม่ลงตัวเป็นสตางค์ — เลือกคอลัมน์ราคาต่อหน่วย`);
        return null;
      }
      return baht(s / qtyScaled);
    };
    if (problems.length) {
      // reported below
    } else if (mat || lab || ((has("material_unit_price") || has("labour_unit_price")) && (matAmt || labAmt) && !price)) {
      const m = mat || (matAmt ? fromAmount(matAmt, "ค่าวัสดุ") : "") || "0";
      const l = lab || (labAmt ? fromAmount(labAmt, "ค่าแรง") : "") || "0";
      if (!problems.length) {
        material = baht(satang(m));
        labour = baht(satang(l));
        unit = baht(satang(m) + satang(l));
        if (/\.\d{3,}$/.test(m) || /\.\d{3,}$/.test(l)) notes.push("ค่าวัสดุ/ค่าแรงมีทศนิยมเกิน 2 ตำแหน่ง ระบบจะปัด");
        if (price && satang(price) !== satang(unit))
          problems.push(`ราคาต่อหน่วยในไฟล์ ${fmt(satang(price))} ไม่เท่ากับค่าวัสดุ + ค่าแรง (${fmt(satang(material))} + ${fmt(satang(labour))} = ${fmt(satang(unit))})`);
      }
    } else if (price) {
      unit = price;
    } else if (amt && Number(qty) === 1) {
      unit = amt;
      lump = true;
      notes.push("ราคาเหมารวม (ใช้จำนวนเงินเป็นราคา จำนวน 1)");
    } else if (amt) {
      unit = fromAmount(amt, "จำนวนเงิน");
    } else problems.push(price === "" ? "ไม่มีราคาต่อหน่วย" : "อ่านราคาไม่ได้");
    if (unit !== null && !problems.length) {
      if (tooBig(unit, MAX_INT_DIGITS.money)) problems.push("ราคาใหญ่เกินไป");
      else if (Number(unit) > 0 && satang(unit) === ZERO) problems.push(`ราคา ${unit} น้อยกว่า 0.01 บาท ปัดแล้วเป็น 0`);
    }
    if (problems.length || unit === null || qty === null) {
      out.push({ rowNo, cells: r, item: null, kind: "invalid", note: problems.join(", ") || "อ่านราคาไม่ได้", text, fileAmount: amt || undefined });
      continue;
    }

    const gross = divRound((toScaled(qty, 3) as bigint) * satang(unit), BigInt(1000));
    let discount = disc ? disc : "";
    if (pct) {
      const d = percentOf(gross, pct) as bigint;
      discount = baht(d);
      notes.push(`ส่วนลด ${pct}% = ${fmt(d)}`);
    }
    const item: QuotationItemInput = {
      item_code: cell(r, "item_code"),
      description: desc,
      group_name: cell(r, "group_name") || currentGroup,
      unit: cell(r, "unit") || (qtyIsLump ? qtyRaw : ""),
      quantity: qty,
      unit_price: unit,
      discount_amount: discount,
      ...(material !== undefined ? { material_unit_price: material, labour_unit_price: labour } : {}),
    };
    const computed = lineTotal(item);
    if (computed < 0) {
      out.push({ rowNo, cells: r, item: null, kind: "invalid", note: "ส่วนลดมากกว่ามูลค่ารายการ", text, fileAmount: amt || undefined });
      continue;
    }
    const row: ParsedRow = { rowNo, cells: r, item, kind: "item", note: null, text };
    const ours = gross - (discount ? satang(discount) : ZERO);
    // compare with the amounts printed in the file and say why they differ
    if (amt === null) notes.unshift(`จำนวนเงินในไฟล์ "${amtRaw}" อ่านเป็นตัวเลขไม่ได้${numberHint(amtRaw)} — ไม่ได้ตรวจเทียบ`);
    else if (amt) {
      row.fileAmount = amt;
      const file = satang(amt);
      if (!lump && file !== ours) {
        row.diff = ours - file;
        notes.unshift(
          `จำนวนเงินในไฟล์ ${fmt(file)} ไม่ตรงกับที่คำนวณได้ ${fmt(ours)} — ${lineReason({ amt, file, ours, gross, qty, unit, unitRaw: price || "", discount, mat: matRaw, lab: labRaw })}`
        );
      }
    }
    if (material !== undefined) {
      const q3 = toScaled(qty, 3) as bigint;
      for (const [label, file, per] of [["ค่าวัสดุ", matAmt, material], ["ค่าแรง", labAmt, labour as string]] as const) {
        if (!file) continue;
        const want = divRound(q3 * satang(per), BigInt(1000));
        if (satang(file) !== want) notes.push(`${label}รวมในไฟล์ ${fmt(satang(file))} ≠ จำนวน × ${label}ต่อหน่วย ${fmt(want)}`);
      }
    }
    if (/\.\d{4,}$/.test(qty)) notes.push("จำนวนมีทศนิยมเกิน 3 ตำแหน่ง ระบบจะปัด");
    if (/\.\d{3,}$/.test(price ?? "")) notes.push("ราคามีทศนิยมเกิน 2 ตำแหน่ง ระบบจะปัด");
    row.note = notes.length ? notes.join(" · ") : null;
    out.push(row);
  }
  return out;
}

// why one line's amount in the file differs from quantity × unit price − discount
function lineReason(x: { amt: string; file: bigint; ours: bigint; gross: bigint; qty: string; unit: string; unitRaw: string; discount: string; mat: string; lab: string }): string {
  const d = x.ours - x.file;
  const abs = d < ZERO ? -d : d;
  if (x.discount && x.file === x.gross) return "ยอดในไฟล์ยังไม่หักส่วนลดรายการ";
  if (x.file === satang(x.unit) && Number(x.qty) !== 1) return "ยอดในไฟล์ไม่ได้คูณจำนวน";
  if (/\.\d{3,}$/.test(x.unitRaw) || /\.\d{3,}$/.test(x.mat) || /\.\d{3,}$/.test(x.lab)) return "ราคาในไฟล์มีทศนิยมเกิน 2 ตำแหน่ง ระบบปัดราคาต่อหน่วยก่อนคูณ";
  if (/\.\d{3,}$/.test(x.amt)) return `ยอดในไฟล์ยังไม่ปัดเศษ (${x.amt})`;
  if (abs <= BigInt(Math.max(1, Math.ceil(Number(x.qty))))) return `ต่าง ${fmt(d)} จากการปัดเศษ`;
  return "ตรวจจำนวน ราคา และส่วนลดของแถวนี้";
}

export const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
export const colIndexOf = (letters: string) => {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

// ---- totals printed in the source document --------------------------------------------------------------------
// The summary block under the items (รวม / ส่วนลด / VAT / รวมทั้งสิ้น). Read so they can be compared with the totals
// the system computes; never used to compute anything. The user can correct or clear each value before importing.
export type TotalKey = "subtotal" | "vat" | "total";
export type DocTotals = Partial<Record<TotalKey | "gross", { value: string; rowNo: number }>> & {
  discount?: { value: string; rowNo: number; percent?: string };
};
export const TOTAL_LABEL: Record<TotalKey, string> = { subtotal: "ยอดก่อน VAT", vat: "VAT", total: "ยอดสุทธิ" };

// checked in this order: "รวมทั้งสิ้น" must win over "รวม"
const TOTAL_PATTERNS: [TotalKey | "discount" | "after", RegExp][] = [
  ["total", /^(รวมทั้งสิ้น|ยอดรวมทั้งสิ้น|จำนวนเงินรวมทั้งสิ้น|รวมเงินทั้งสิ้น|ยอดสุทธิ|รวมสุทธิ|ราคาสุทธิ|ราคารวมภาษี|ยอดรวมภาษี|รวมภาษีมูลค่าเพิ่ม|รวม\s*vat|grand\s*total|net\s*total|total\s*amount|amount\s*due|total\s*incl)/i],
  ["vat", /^(ภาษีมูลค่าเพิ่ม|ภาษี|vat)/i],
  ["after", /^(ยอดหลังหักส่วนลด|ราคาหลังหักส่วนลด|รวมหลังหักส่วนลด|หลังหักส่วนลด|ยอดหลังส่วนลด|after\s*discount)/i],
  ["discount", /^(ส่วนลดท้ายบิล|ส่วนลดพิเศษ|ส่วนลด|หักส่วนลด|discount|less\s*discount)/i],
  ["subtotal", /^(รวมเป็นเงิน|รวมเงิน|ยอดรวม|รวม|ราคารวม|มูลค่าก่อน|ราคาก่อน|sub\s*-?\s*total|total)/i],
];

export function findDocumentTotals(allRows: string[][], headerRow: number, map: Mapping, parsed: ParsedRow[], opts: BuildOptions = {}): DocTotals {
  const rows = clipRows(allRows, opts.colFrom ?? 0, opts.colTo ?? 10000);
  const itemRows = new Set(parsed.filter((r) => r.kind === "item").map((r) => r.rowNo));
  const out: DocTotals = {};
  let after: { value: string; rowNo: number } | undefined;
  let firstSub: { value: string; rowNo: number } | undefined;
  // only this table: up to the chosen last row, and never past its grand total (a second table may follow)
  const last = Math.min(rows.length - 1, opts.rowTo ?? rows.length - 1);
  for (let i = headerRow + (opts.headerRows ?? 1); i <= last && !out.total; i++) {
    const r = rows[i];
    if (!r || itemRows.has(i + 1)) continue;
    // the label may sit in any column (often merged cells left of the amount)
    let key: (typeof TOTAL_PATTERNS)[number][0] | undefined;
    let labelCol = -1;
    let labelText = "";
    for (let c = 0; c < r.length && !key; c++) {
      const text = (r[c] ?? "").trim();
      if (!text || parseNumber(text) !== null) continue;
      const hit = TOTAL_PATTERNS.find(([, re]) => re.test(text));
      if (hit) {
        key = hit[0];
        labelCol = c;
        labelText = text;
      }
    }
    if (!key) continue;
    // amount: the mapped "จำนวนเงิน" column if it holds a number, else the right-most number after the label
    let value: string | null = null;
    if (map.line_total !== undefined && map.line_total !== labelCol) value = parseNumber(r[map.line_total]) || null;
    for (let c = r.length - 1; !value && c > labelCol; c--) value = parseNumber(r[c]) || null;
    if (!value) continue;
    const hit = { value, rowNo: i + 1 };
    if (key === "after") after ??= hit;
    else if (key === "discount") {
      if (!out.discount) {
        // the rate in the label ("ส่วนลด 5%") or in a percentage cell of the same row ("5%")
        const pct = labelText.match(/(\d+(?:\.\d+)?)\s*%/)?.[1] ?? r.map((c) => (c ?? "").trim().match(/^(\d+(?:\.\d+)?)%$/)?.[1]).find(Boolean);
        out.discount = { ...hit, value: value.replace(/^-/, ""), ...(pct ? { percent: pct } : {}) };
      }
    } else if (key === "subtotal") {
      if (!firstSub) firstSub = hit;
      else if (out.discount && !after && firstSub.rowNo < out.discount.rowNo) after = hit; // รวม / ส่วนลด / รวม
    } else if (!out[key]) out[key] = hit; // the first block after the items wins
  }
  // with a bill discount, the "รวม" above it is the amount before the discount
  if (out.discount && firstSub && firstSub.rowNo < out.discount.rowNo) {
    out.gross = firstSub;
    if (after) out.subtotal = after;
  } else if (firstSub) out.subtotal = firstSub;
  else if (after) out.subtotal = after;
  return out;
}

// ---- explaining a difference in the totals (never changing a number) -------------------------------------------
export type TotalsCompare = {
  vatMode: "exclusive" | "inclusive" | "none";
  vatRate: string; // percent
  ours: { gross: bigint; subtotal: bigint; vat: bigint; total: bigint }; // satang
  doc: Partial<Record<TotalKey | "gross", bigint>>; // satang
  discount: bigint; // bill discount used, satang
};

export function explainTotals(parsed: ParsedRow[], excluded: Set<number>, c: TotalsCompare): Partial<Record<TotalKey | "gross", string[]>> {
  const out: Partial<Record<TotalKey | "gross", string[]>> = {};
  const add = (k: TotalKey | "gross", s: string) => (out[k] ??= []).push(s);
  const amountOf = (r: ParsedRow) => satang(parseNumber(r.fileAmount) as string);
  const left = parsed.filter((r) => (r.kind === "invalid" || (r.kind === "item" && excluded.has(r.rowNo))) && r.fileAmount && parseNumber(r.fileAmount));
  const lineDiffs = parsed.filter((r) => r.kind === "item" && !excluded.has(r.rowNo) && r.diff);
  const rowsText = (rs: ParsedRow[]) => rs.slice(0, 8).map((r) => r.rowNo).join(", ") + (rs.length > 8 ? ` และอีก ${rs.length - 8} แถว` : "");
  const rate = c.vatMode === "none" ? ZERO : toScaled(c.vatRate, 2) ?? ZERO;

  for (const key of ["gross", "subtotal"] as const) {
    const doc = c.doc[key];
    if (doc === undefined) continue;
    const ours = key === "gross" ? c.ours.gross : c.ours.subtotal;
    const d = ours - doc;
    if (d === ZERO) continue;
    // 1) rows that were not imported
    const single = left.find((r) => amountOf(r) === -d);
    const leftSum = left.reduce((s, r) => s + amountOf(r), ZERO);
    if (single) add(key, `ยอดต่าง ${fmt(d)} เท่ากับแถว ${single.rowNo} ที่ไม่ได้นำเข้า (${single.note ?? "ผู้ใช้เลือกไม่นำเข้า"})`);
    else if (left.length > 1 && leftSum === -d) add(key, `ยอดต่าง ${fmt(d)} เท่ากับแถวที่ไม่ได้นำเข้ารวมกัน: แถว ${rowsText(left)}`);
    else if (left.length)
      add(key, `มีแถวที่ไม่ได้นำเข้าแต่มีจำนวนเงินในไฟล์ (รวม ${fmt(leftSum)}): แถว ${rowsText(left)} — นอกจากแถวเหล่านี้ยังต่าง ${fmt(d + leftSum)}`);
    // 2) lines whose amount in the file differs
    const lineSum = lineDiffs.reduce((s, r) => s + (r.diff as bigint), ZERO);
    if (lineDiffs.length && lineSum === d) add(key, `ยอดต่าง ${fmt(d)} มาจากแถวที่จำนวนเงินในไฟล์ไม่ตรงกับที่คำนวณ: แถว ${rowsText(lineDiffs)}`);
    else if (lineDiffs.length) add(key, `มีแถวที่จำนวนเงินในไฟล์ไม่ตรง (รวมต่าง ${fmt(lineSum)}): แถว ${rowsText(lineDiffs)}`);
    // 3) the file adds up unrounded line amounts
    const raw = parsed.filter((r) => r.kind === "item" && !excluded.has(r.rowNo) && r.fileAmount);
    if (raw.length) {
      const exact = raw.reduce((s, r) => s + (toScaled(r.fileAmount as string, 10) as bigint), ZERO);
      const rounded = divRound(exact, BigInt(100000000));
      const perLine = raw.reduce((s, r) => s + satang(r.fileAmount as string), ZERO);
      if (rounded !== perLine && rounded === doc) add(key, "ในไฟล์รวมยอดจากตัวเลขที่ยังไม่ปัดเศษ ส่วนระบบปัดทีละบรรทัดเป็น 2 ตำแหน่งก่อนรวม");
      else if (rounded !== perLine && left.length && rounded === doc - leftSum)
        add(key, `ส่วนที่ต่าง ${fmt(d + leftSum)} หลังหักแถวที่ไม่ได้นำเข้า: ในไฟล์รวมยอดจากตัวเลขที่ยังไม่ปัดเศษ ส่วนระบบปัดทีละบรรทัดเป็น 2 ตำแหน่งก่อนรวม`);
    }
    // 4) bill discount / VAT mode
    if (key === "subtotal" && c.discount > ZERO && doc === c.ours.gross) add(key, "ยอดในไฟล์เป็นยอดก่อนหักส่วนลดท้ายบิล");
    if (key === "subtotal" && c.discount === ZERO && c.doc.gross === undefined && doc < ours && !out[key]?.length)
      add(key, `ถ้าไฟล์มีส่วนลดท้ายบิล ${fmt(d)} ให้กรอกในช่องส่วนลดท้ายเอกสาร`);
    if (key === "subtotal" && c.vatMode === "exclusive" && doc === c.ours.total) add(key, "ยอดในไฟล์อาจรวม VAT แล้ว — ลองเลือก “ราคารวม VAT แล้ว”");
    if (key === "subtotal" && c.vatMode === "inclusive" && doc === c.ours.total) add(key, "ราคาในไฟล์รวม VAT แล้ว: ยอดนี้ในไฟล์คือยอดรวม VAT ไม่ใช่ยอดก่อน VAT — เว้นว่างช่องนี้ แล้วเทียบที่ยอดสุทธิ");
  }

  const docVat = c.doc.vat;
  if (docVat !== undefined && docVat !== c.ours.vat) {
    const base = c.doc.subtotal;
    if (c.vatMode === "none") add("vat", "ไฟล์มี VAT แต่เลือก “ไม่มี VAT” — ตรวจรูปแบบ VAT");
    else if (base !== undefined && base !== c.ours.subtotal && docVat === divRound(base * rate, BigInt(10000)))
      add("vat", "VAT ต่างเพราะยอดก่อน VAT ต่าง (VAT ในไฟล์คำนวณถูกจากยอดของไฟล์)");
    else if (c.vatMode === "exclusive" && docVat === (c.ours.subtotal * rate) / BigInt(10000)) add("vat", "ไฟล์ปัด VAT ลง (ตัดเศษ) ส่วนระบบปัดครึ่งขึ้นตามกฎเดิม");
    else if (base !== undefined && rate !== BigInt(700) && docVat === divRound(base * BigInt(700), BigInt(10000))) add("vat", "VAT ในไฟล์เป็น 7% — ตรวจอัตรา VAT");
  }
  const docTotal = c.doc.total;
  if (docTotal !== undefined && docTotal !== c.ours.total) {
    if ((out.subtotal?.length || out.gross?.length) && c.doc.subtotal !== c.ours.subtotal) add("total", "ยอดสุทธิต่างตามยอดก่อน VAT ด้านบน");
    if (out.vat?.length) add("total", "ยอดสุทธิต่างตาม VAT ด้านบน");
    if (c.vatMode === "exclusive" && docTotal === c.ours.subtotal) add("total", "ยอดสุทธิในไฟล์เท่ากับยอดก่อน VAT ของระบบ — ราคาในไฟล์อาจรวม VAT แล้ว");
    if (c.vatMode === "inclusive" && docTotal === c.ours.total + c.ours.vat) add("total", "ราคาในไฟล์อาจเป็นราคาก่อน VAT — ลองเลือก “VAT แยก”");
    if (c.doc.subtotal !== undefined && c.doc.vat !== undefined && docTotal !== c.doc.subtotal + c.doc.vat)
      add("total", `ในไฟล์ ยอดก่อน VAT + VAT = ${fmt(c.doc.subtotal + c.doc.vat)} ไม่เท่ากับยอดสุทธิ ${fmt(docTotal)} ของไฟล์เอง`);
  }
  for (const k of ["gross", "subtotal", "vat", "total"] as const) {
    const doc = c.doc[k];
    const ours = k === "gross" ? c.ours.gross : c.ours[k];
    if (doc !== undefined && doc !== ours && !out[k]?.length) add(k, "ไม่พบสาเหตุอัตโนมัติ — ตรวจแถวที่ไม่ได้นำเข้า การจับคู่คอลัมน์ ส่วนลด และรูปแบบ VAT");
  }
  return out;
}

// ---- saved mappings: structure only (no labels, no customer data, no prices) -----------------------------------
export type MappingSpec = {
  header_start: number; // 1-based row
  header_rows: number;
  col_from: string;
  col_to: string;
  fields: Partial<Record<FieldKey, string>>; // column letters
  options?: { line_discount: "amount" | "percent" };
};

export function toSpec(t: TableSpec, map: Mapping): MappingSpec {
  const fields: Partial<Record<FieldKey, string>> = {};
  for (const k of Object.keys(map) as FieldKey[]) if (map[k]! >= t.colFrom && map[k]! <= t.colTo) fields[k] = colName(map[k]!);
  return {
    header_start: t.headerRow + 1,
    header_rows: t.headerRows,
    col_from: colName(t.colFrom),
    col_to: colName(t.colTo),
    fields,
    options: { line_discount: map.discount_percent !== undefined ? "percent" : "amount" },
  };
}

export function fromSpec(s: MappingSpec, headerRow = s.header_start - 1): { table: TableSpec; mapping: Mapping } {
  const mapping: Mapping = {};
  for (const [k, v] of Object.entries(s.fields)) if (v) mapping[k as FieldKey] = colIndexOf(v);
  return { table: { headerRow, headerRows: s.header_rows, colFrom: colIndexOf(s.col_from), colTo: colIndexOf(s.col_to), rowTo: null }, mapping };
}

// Text the layout fingerprint is computed from: the header labels inside the range, normalised. Only its SHA-256
// is ever stored.
export function headerFingerprint(rows: string[][], merges: Merge[], t: Pick<TableSpec, "headerRow" | "headerRows" | "colFrom" | "colTo">): string {
  return combinedHeader(rows, merges, t).slice(t.colFrom).map(norm).join("|");
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Find a saved mapping whose header layout appears in this sheet (the header may have moved a few rows).
export async function matchSavedMapping<T extends { header_hash: string; spec: MappingSpec }>(
  rows: string[][],
  merges: Merge[],
  saved: T[]
): Promise<{ saved: T; table: TableSpec; mapping: Mapping } | null> {
  for (const s of saved) {
    const base = fromSpec(s.spec);
    const starts = Array.from(new Set([base.table.headerRow, ...Array.from({ length: Math.min(rows.length, 60) }, (_, i) => i)]));
    for (const start of starts) {
      if (!(rows[start] ?? []).some(Boolean)) continue;
      const t = { ...base.table, headerRow: start };
      if ((await sha256Hex(headerFingerprint(rows, merges, t))) === s.header_hash) return { saved: s, table: t, mapping: base.mapping };
    }
  }
  return null;
}
