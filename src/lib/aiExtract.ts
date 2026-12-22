// "Read with AI": what a reader returns for a PDF/photo, and the MOCK reader used in local tests. The real reader
// (Phase 2D, OpenAI) is in aiOpenAI.ts and returns the same shape. A result is turned into a plain table so it goes
// through the same review as Excel/CSV (importMapping.buildRows) and the same database import. Nothing here calls a
// provider.
import type { DocType } from "./documents";

export type AiItem = {
  item_code?: string | null;
  description: string;
  group_name?: string | null;
  unit?: string | null;
  quantity: string;
  unit_price: string;
  discount_amount?: string | null;
  line_total?: string | null;
  // Phase 2D (real reader): printed separately on some quotations; copied as printed, never computed
  material_unit_price?: string | null;
  labour_unit_price?: string | null;
  discount_percent?: string | null;
  uncertain?: string | null; // what the reader could not read clearly on this line
};
export type AiHeader = {
  doc_no?: string | null;
  doc_date?: string | null; // YYYY-MM-DD
  valid_until?: string | null;
  supplier_name?: string | null;
  currency?: string | null;
  vat_mode?: "exclusive" | "inclusive" | "none" | null;
  vat_rate?: string | null;
};
export type AiResult = {
  mock?: boolean;
  header: AiHeader;
  items: AiItem[];
  // gross = before the bill discount; discount (+ its % when printed) = the bill discount; subtotal = before VAT
  totals: { gross?: string; discount?: string; discount_percent?: string; subtotal?: string; vat?: string; total?: string };
  notes?: string[]; // only what must be checked against the original: unclear parts, printed figures that disagree
  terms?: string[]; // commercial terms printed on the document (deposit, validity, delivery...). Not a warning
};

export type AiMode = "off" | "mock" | "live";
export const MOCK_MODEL = "mock";

// Which readers this deployment may use (MF_AI_MODE, comma-separated): "mock" (fake data, never in Production) and
// "live" (OpenAI, only with OPENAI_API_KEY set). The database picks one of them (runtime_settings_mf, switched by an
// admin): see aiGate.aiReadMode. Unset = none.
export function allowedAiModes(env: Record<string, string | undefined> = process.env): Exclude<AiMode, "off">[] {
  const asked = (env.MF_AI_MODE ?? "").split(",").map((s) => s.trim());
  const out: Exclude<AiMode, "off">[] = [];
  if (asked.includes("mock") && env.VERCEL_ENV !== "production") out.push("mock");
  if (asked.includes("live") && (env.OPENAI_API_KEY ?? "").trim() !== "") out.push("live");
  return out;
}

// Fixed, obviously fake content. It does not depend on the file's bytes: the file is not read at all.
export function mockExtraction(docType: DocType, fileName: string): AiResult {
  const note = `ข้อมูลจำลอง (Mock) — ไม่ได้อ่านจากไฟล์ "${fileName}" จริง ใช้ทดสอบขั้นตอนตรวจและนำเข้าเท่านั้น`;
  if (docType === "supplier_quote") {
    return {
      mock: true,
      header: { supplier_name: "Mock Supplier Co., Ltd.", doc_no: "MOCK-PI-001", doc_date: "2026-12-01", currency: "USD", vat_mode: "none", vat_rate: "0" },
      items: [
        { item_code: "MK-FR-160", description: "Desk frame 160 cm (mock)", unit: "set", quantity: "10", unit_price: "120.50", line_total: "1205.00" },
        { item_code: "MK-TOP-160", description: "Desk top 160x80 (mock)", unit: "pc", quantity: "10", unit_price: "45.00", line_total: "450.00" },
        { description: "Freight to Bangkok (mock)", unit: "lot", quantity: "1", unit_price: "300.00", line_total: "300.00" },
      ],
      totals: { subtotal: "1955.00", total: "1955.00" },
      notes: [note],
    };
  }
  return {
    mock: true,
    header: { doc_no: "MOCK-QT-001", doc_date: "2026-12-01", currency: "THB", vat_mode: "exclusive", vat_rate: "7" },
    items: [
      { item_code: "MK-D-01", description: "โต๊ะทำงาน (จำลอง)", group_name: "เฟอร์นิเจอร์", unit: "ตัว", quantity: "4", unit_price: "5500.00", line_total: "22000.00" },
      { item_code: "MK-C-01", description: "เก้าอี้สำนักงาน (จำลอง)", group_name: "เฟอร์นิเจอร์", unit: "ตัว", quantity: "4", unit_price: "2500.00", line_total: "10000.00" },
      { description: "ค่าขนส่งและติดตั้ง (จำลอง)", group_name: "บริการ", unit: "งาน", quantity: "1", unit_price: "3000.00", line_total: "3000.00" },
    ],
    totals: { subtotal: "35000.00", vat: "2450.00", total: "37450.00" },
    notes: [note],
  };
}

// Header words match importMapping's suggestions exactly, and the totals labels are ones its summary-row rules
// recognise, so the review screen maps and compares a reader result with no manual setup.
// Split (material/labour) and % discount columns appear only when the reader found them.
export const AI_TABLE_HEADER = ["รหัสสินค้า", "รายละเอียด", "กลุ่มงาน", "หน่วย", "จำนวน", "ราคาต่อหน่วย", "ส่วนลด", "จำนวนเงิน"];
const SPLIT_HEADER = ["ค่าวัสดุ ต่อหน่วย", "ค่าแรง ต่อหน่วย"];
const PERCENT_HEADER = ["ส่วนลด %"];
export function aiResultToRows(r: AiResult): string[][] {
  const s = (v: string | null | undefined) => (v ?? "").toString();
  const items = r.items ?? [];
  const split = items.some((it) => s(it.material_unit_price) !== "" || s(it.labour_unit_price) !== "");
  const pct = items.some((it) => s(it.discount_percent) !== "");
  const header = [...AI_TABLE_HEADER.slice(0, 6), ...(split ? SPLIT_HEADER : []), "ส่วนลด", ...(pct ? PERCENT_HEADER : []), "จำนวนเงิน"];
  const rows = [header];
  for (const it of items)
    rows.push([
      s(it.item_code), s(it.description), s(it.group_name), s(it.unit), s(it.quantity), s(it.unit_price),
      ...(split ? [s(it.material_unit_price), s(it.labour_unit_price)] : []),
      // a printed % wins over the baht figure next to it (the review computes the baht and checks the line total)
      s(it.discount_percent) !== "" ? "" : s(it.discount_amount), ...(pct ? [s(it.discount_percent)] : []), s(it.line_total),
    ]);
  const t = r.totals ?? {};
  const pad = (label: string, v: string) => ["", label, ...Array(header.length - 3).fill(""), v];
  if (t.discount) {
    if (t.gross) rows.push(pad("รวมเป็นเงิน", t.gross));
    rows.push(pad(t.discount_percent ? `ส่วนลดท้ายบิล ${t.discount_percent}%` : "ส่วนลดท้ายบิล", t.discount));
    if (t.subtotal) rows.push(pad("รวมหลังหักส่วนลด", t.subtotal));
  } else if (t.subtotal) rows.push(pad("รวมเป็นเงิน", t.subtotal));
  if (t.vat) rows.push(pad("ภาษีมูลค่าเพิ่ม", t.vat));
  if (t.total) rows.push(pad("รวมทั้งสิ้น", t.total));
  return rows;
}

// lines the reader marked as unclear, with their row number in the review table (row 1 = the header)
export function aiDoubts(r: AiResult): { rowNo: number; text: string }[] {
  return (r.items ?? []).flatMap((it, i) => (it.uncertain && it.uncertain.trim() ? [{ rowNo: i + 2, text: it.uncertain.trim() }] : []));
}

// minimal shape check of a stored result before it is shown (the database checks items is an array)
export function isAiResult(v: unknown): v is AiResult {
  const r = v as AiResult;
  return !!r && typeof r === "object" && Array.isArray(r.items) && typeof (r.header ?? {}) === "object";
}
