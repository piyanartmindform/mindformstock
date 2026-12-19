// Quotations (Phase 2A). Totals are computed and stored by the database (mf_quotation_recalc);
// previewTotals() below mirrors that formula only to show live totals while typing.

export type QuotationStatus = "draft" | "confirmed" | "superseded" | "void";
export type VatMode = "exclusive" | "inclusive" | "none";

export const QUOTATION_STATUS_LABEL: Record<QuotationStatus, string> = {
  draft: "ฉบับร่าง",
  confirmed: "ลูกค้ายืนยันแล้ว",
  superseded: "ถูกแทนที่",
  void: "ยกเลิก",
};

export const QUOTATION_STATUS_TONE: Record<QuotationStatus, "success" | "warning" | "gray" | "danger"> = {
  draft: "warning",
  confirmed: "success",
  superseded: "gray",
  void: "danger",
};

export const VAT_MODE_LABEL: Record<VatMode, string> = {
  exclusive: "VAT แยก (ราคาก่อน VAT)",
  inclusive: "ราคารวม VAT แล้ว",
  none: "ไม่มี VAT",
};

export type QuotationItemInput = {
  item_code: string;
  description: string;
  group_name: string;
  unit: string;
  quantity: string;
  unit_price: string;
  discount_amount: string;
};

export type QuotationHeaderInput = {
  doc_no: string;
  doc_date: string;
  valid_until: string;
  vat_mode: VatMode;
  vat_rate: string;
  discount_amount: string;
  notes: string;
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const toNum = (s: string) => {
  const n = Number(String(s).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};

export function lineTotal(i: Pick<QuotationItemInput, "quantity" | "unit_price" | "discount_amount">): number {
  return round2(round2(toNum(i.quantity) * round2(toNum(i.unit_price))) - round2(toNum(i.discount_amount)));
}

export function previewTotals(header: Pick<QuotationHeaderInput, "vat_mode" | "vat_rate" | "discount_amount">, items: QuotationItemInput[]) {
  const gross = round2(items.reduce((s, i) => s + lineTotal(i), 0));
  const after = round2(gross - round2(toNum(header.discount_amount)));
  const rate = header.vat_mode === "none" ? 0 : toNum(header.vat_rate);
  let subtotal: number;
  let vat: number;
  if (header.vat_mode === "exclusive") {
    subtotal = after;
    vat = round2((subtotal * rate) / 100);
  } else if (header.vat_mode === "inclusive") {
    subtotal = round2((after * 100) / (100 + rate));
    vat = round2(after - subtotal);
  } else {
    subtotal = after;
    vat = 0;
  }
  return { gross, subtotal, vat, total: round2(subtotal + vat) };
}

export function formatBaht(n: number | string | null | undefined): string {
  const v = Number(n ?? 0);
  return `฿${v.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatQty(n: number | string): string {
  return Number(n).toLocaleString("th-TH", { maximumFractionDigits: 3 });
}

export const QUOTATION_EVENT_LABEL: Record<string, string> = {
  created: "สร้างฉบับร่าง",
  edited: "แก้ไขฉบับร่าง",
  confirmed: "ลูกค้ายืนยัน",
  superseded: "ถูกแทนที่ด้วยฉบับใหม่",
  reconfirmed: "กลับมาใช้ฉบับนี้",
  voided: "ยกเลิก",
  revision_created: "สร้างจากฉบับก่อนหน้า",
};
