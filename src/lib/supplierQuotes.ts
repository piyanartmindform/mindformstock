// Supplier quotations (Phase 2C): prices a supplier quoted us = COSTS. Stored apart from sales quotations
// (supplier_quotes_mf) and never counted in a project's sales value. Amounts stay in the quoted currency;
// exchange rates and cost-vs-sales comparisons are Phase 3.

export type SupplierQuoteStatus = "draft" | "recorded" | "void";

export const SUPPLIER_QUOTE_STATUS_LABEL: Record<SupplierQuoteStatus, string> = {
  draft: "ฉบับร่าง (รอตรวจ)",
  recorded: "บันทึกแล้ว",
  void: "ยกเลิก",
};
export const SUPPLIER_QUOTE_STATUS_TONE: Record<SupplierQuoteStatus, "warning" | "success" | "gray"> = {
  draft: "warning",
  recorded: "success",
  void: "gray",
};
export const SUPPLIER_QUOTE_EVENT_LABEL: Record<string, string> = {
  imported: "นำเข้าจากเอกสาร",
  recorded: "ตรวจแล้ว บันทึกราคา",
  voided: "ยกเลิก",
};

// common choices; any 3-letter ISO code is accepted by the database
export const CURRENCIES = ["THB", "USD", "CNY", "EUR", "JPY", "HKD", "SGD", "TWD", "KRW", "GBP"];
export const isCurrency = (c: string) => /^[A-Z]{3}$/.test(c);

// "฿12,505.00" for THB, "12,505.00 USD" otherwise — never converted
export function formatMoney(n: number | string | null | undefined, currency: string): string {
  const v = Number(n ?? 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === "THB" ? `฿${v}` : `${v} ${currency}`;
}
