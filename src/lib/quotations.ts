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
  // optional split of unit_price (Smart Import): both set and material + labour = unit_price, or both empty
  material_unit_price?: string;
  labour_unit_price?: string;
  // the line's permanent id (kept across drafts and revisions: project costs are linked to it); null/absent = a new line
  line_id?: string | null;
};

// unit price from a material / labour split, exact in satang; null when the split is empty or not two numbers
export function splitUnitPrice(i: Pick<QuotationItemInput, "material_unit_price" | "labour_unit_price">): string | null {
  const m = (i.material_unit_price ?? "").trim();
  const l = (i.labour_unit_price ?? "").trim();
  if (m === "" && l === "") return null;
  const ms = toScaled(m, 2);
  const ls = toScaled(l, 2);
  if (m === "" || l === "" || ms === null || ls === null) return null;
  return scaledToString(ms + ls, 2);
}

export type QuotationHeaderInput = {
  doc_no: string;
  doc_date: string;
  valid_until: string;
  vat_mode: VatMode;
  vat_rate: string;
  discount_amount: string;
  notes: string;
};

// ---- exact money arithmetic --------------------------------------------------------------------------------
// Same rules as the database (mf_quotation_put_items / mf_quotation_recalc), done on integers so floating point
// can never change a rounding: quantity in thousandths, money in satang, VAT rate in hundredths of a percent.
// Rounding is half away from zero, like PostgreSQL round(numeric). Cross-checked against the database by
// supabase/tests/quotations_phase2a/rounding.mjs.

// "1,234.5675" -> 123457n at 2 dp. Empty -> 0n. Anything that isn't a plain decimal -> null.
export function toScaled(input: string | number | null | undefined, dp: number): bigint | null {
  const raw = String(input ?? "").replace(/,/g, "").trim();
  if (raw === "") return BigInt(0);
  const m = raw.match(/^([+-]?)(\d*)(?:\.(\d*))?$/);
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) return null;
  const frac = (m[3] ?? "").padEnd(dp + 1, "0");
  let v = BigInt((m[2] || "0") + frac.slice(0, dp));
  if (Number(frac[dp]) >= 5) v += BigInt(1); // half away from zero (sign applied below)
  return m[1] === "-" ? -v : v;
}

// a / b rounded half away from zero (b > 0)
function divRound(a: bigint, b: bigint): bigint {
  const neg = a < BigInt(0);
  const abs = neg ? -a : a;
  const q = (abs * BigInt(2) + b) / (b * BigInt(2));
  return neg ? -q : q;
}

const THOUSAND = BigInt(1000);
const TEN_THOUSAND = BigInt(10000);

// scaled integer -> plain decimal string the database parses exactly ("10.005", "-3.10")
export function scaledToString(v: bigint, dp: number): string {
  const neg = v < BigInt(0);
  const digits = (neg ? -v : v).toString().padStart(dp + 1, "0");
  const out = dp ? `${digits.slice(0, -dp)}.${digits.slice(-dp)}` : digits;
  return neg ? `-${out}` : out;
}

// VAT rate in hundredths of a percent (7 -> 700n), or null when it is not a number from 0 to 100.
// "none" is always 0. An invalid rate must never reach the arithmetic (inclusive VAT divides by 100 + rate).
export function vatRateScaled(header: Pick<QuotationHeaderInput, "vat_mode" | "vat_rate">): bigint | null {
  if (header.vat_mode === "none") return BigInt(0);
  if (String(header.vat_rate ?? "").trim() === "") return null;
  const rate = toScaled(header.vat_rate, 2);
  if (rate === null || rate < BigInt(0) || rate > TEN_THOUSAND) return null;
  return rate;
}

function lineSatang(i: Pick<QuotationItemInput, "quantity" | "unit_price" | "discount_amount">): bigint {
  const qty = toScaled(i.quantity, 3) ?? BigInt(0);
  const price = toScaled(i.unit_price, 2) ?? BigInt(0);
  const disc = toScaled(i.discount_amount, 2) ?? BigInt(0);
  return divRound(qty * price, THOUSAND) - disc;
}

export function lineTotal(i: Pick<QuotationItemInput, "quantity" | "unit_price" | "discount_amount">): number {
  return Number(lineSatang(i)) / 100;
}

export function previewTotals(header: Pick<QuotationHeaderInput, "vat_mode" | "vat_rate" | "discount_amount">, items: QuotationItemInput[]) {
  const gross = items.reduce((s, i) => s + lineSatang(i), BigInt(0));
  const after = gross - (toScaled(header.discount_amount, 2) ?? BigInt(0));
  const checked = vatRateScaled(header);
  const rate = checked ?? BigInt(0); // invalid rate: preview without VAT, the form shows the error

  let sub: bigint;
  let vat: bigint;
  if (header.vat_mode === "exclusive") {
    sub = after;
    vat = divRound(sub * rate, TEN_THOUSAND);
  } else if (header.vat_mode === "inclusive") {
    sub = divRound(after * TEN_THOUSAND, TEN_THOUSAND + rate);
    vat = after - sub;
  } else {
    sub = after;
    vat = BigInt(0);
  }
  const baht = (v: bigint) => Number(v) / 100;
  return { gross: baht(gross), subtotal: baht(sub), vat: baht(vat), total: baht(sub + vat), vatValid: checked !== null };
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
  imported: "นำเข้ารายการจากไฟล์",
};
