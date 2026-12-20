// "Read with AI" (Phase 2C, AI OFF): what a reader returns for a PDF/photo, and the MOCK reader used until the
// owner approves C1–C6. Nothing here calls an AI provider or sends a file anywhere. A result is turned into a plain
// table so it goes through the same review as Excel/CSV (importMapping.buildRows) and the same database import.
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
  totals: { subtotal?: string; vat?: string; total?: string };
  notes?: string[];
};

export type AiMode = "off" | "mock";
export const MOCK_MODEL = "mock";

// MF_AI_MODE=mock turns on the mock reader for local/preview testing. It is always off in Production, and there is
// no "live" mode in this phase.
export function aiMode(env: Record<string, string | undefined> = process.env): AiMode {
  if (env.VERCEL_ENV === "production") return "off";
  return env.MF_AI_MODE === "mock" ? "mock" : "off";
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
export const AI_TABLE_HEADER = ["รหัสสินค้า", "รายละเอียด", "กลุ่มงาน", "หน่วย", "จำนวน", "ราคาต่อหน่วย", "ส่วนลด", "จำนวนเงิน"];
export function aiResultToRows(r: AiResult): string[][] {
  const s = (v: string | null | undefined) => (v ?? "").toString();
  const rows = [AI_TABLE_HEADER];
  for (const it of r.items ?? [])
    rows.push([s(it.item_code), s(it.description), s(it.group_name), s(it.unit), s(it.quantity), s(it.unit_price), s(it.discount_amount), s(it.line_total)]);
  const t = r.totals ?? {};
  const pad = (label: string, v: string) => ["", label, "", "", "", "", "", v];
  if (t.subtotal) rows.push(pad("รวมเป็นเงิน", t.subtotal));
  if (t.vat) rows.push(pad("ภาษีมูลค่าเพิ่ม", t.vat));
  if (t.total) rows.push(pad("รวมทั้งสิ้น", t.total));
  return rows;
}

// minimal shape check of a stored result before it is shown (the database checks items is an array)
export function isAiResult(v: unknown): v is AiResult {
  const r = v as AiResult;
  return !!r && typeof r === "object" && Array.isArray(r.items) && typeof (r.header ?? {}) === "object";
}
