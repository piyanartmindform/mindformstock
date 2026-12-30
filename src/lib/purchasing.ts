// Purchase orders (Phase 3B-1). The database computes and stores every amount and rule (get_project_purchasing,
// save_purchase_order, issue_purchase_order …); this only names things and shows them.
import { formatBaht, formatQty, type VatMode } from "@/lib/quotations";
import { formatMoney } from "@/lib/supplierQuotes";
import type { CostSource } from "@/lib/costing";
import type { Tone } from "@/app/(dashboard)/projects/ui";

export type PoStatus = "draft" | "issued" | "void";
export type PoOrigin = "system" | "external";
export type PoRoute = "stock" | "site" | "service";
export type PoBasis = "quantity" | "amount";

export const PO_STATUS_LABEL: Record<PoStatus, string> = { draft: "ฉบับร่าง", issued: "สั่งซื้อแล้ว", void: "ยกเลิก" };
export const PO_STATUS_TONE: Record<PoStatus, Tone> = { draft: "gray", issued: "success", void: "danger" };
export const PO_ROUTE_LABEL: Record<PoRoute, string> = { site: "ส่งหน้างาน", stock: "เข้าคลัง", service: "งานบริการ" };

export type Supplier = {
  id: string;
  name: string;
  tax_id: string | null;
  branch: string;
  address: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  is_active: boolean;
  version: number;
};
export type PoIssue = { code: "no_budget" | "over_plan" | "price_over" | "source_total"; description?: string; unit?: string | null; over?: number; system?: number; document?: number | null; currency?: string };
export type PoLine = {
  id: string;
  line_no: number;
  cost_id: string | null;
  outside_reason: string | null;
  basis: PoBasis;
  description: string;
  unit: string | null;
  quantity: number;
  cancelled_quantity: number;
  plan_quantity: number | null;
  unit_price: number;
  line_total: number;
  route: PoRoute;
  open_quantity: number; // what is still ordered, after cancellations
  open_total: number;
  open_thb: number;
  cost_description: string | null;
  cost_unit: string | null;
};
export type PurchaseOrder = {
  id: string;
  project_id: string;
  supplier_id: string;
  supplier: Omit<Supplier, "is_active" | "version">;
  origin: PoOrigin;
  status: PoStatus;
  doc_no: string | null;
  doc_date: string | null;
  document_id: string | null;
  file_name: string | null;
  source_total: number | null;
  expected_date: string | null;
  delivery_place: string | null;
  note: string | null;
  currency: string;
  fx_rate: number;
  fx_date: string | null;
  vat_mode: VatMode;
  vat_rate: number;
  discount_amount: number;
  gross_amount: number;
  subtotal: number;
  vat_amount: number;
  total: number;
  committed_thb: number;
  revision_no: number;
  version: number;
  created_at: string;
  issued_at: string | null;
  void_reason: string | null;
  lines: PoLine[];
  issues?: PoIssue[]; // get_purchase_order only
};
export type PlanCost = {
  id: string;
  source_type: CostSource;
  description: string;
  unit: string | null;
  quantity: number;
  amount: number;
  currency: string;
  amount_thb: number;
  supplier_name: string | null;
  set_name: string | null;
  used: number;
  left_quantity: number;
  over: number;
  remaining_thb: number;
  committed_thb: number;
};
export type Purchasing = {
  plan_thb: number;
  remaining_thb: number;
  committed_thb: number;
  outside_thb: number;
  budget: { id: string; version: number; total_cost: number } | null;
  undecided: number;
  costs: PlanCost[];
  orders: PurchaseOrder[];
};
// a PO line whose cost is leaving the plan (sent by the database with the refusal)
export type LineToMove = {
  line_id: string;
  doc_no: string;
  description: string;
  unit: string | null;
  quantity: number;
  committed_thb: number;
  cost_id: string;
  cost_description: string;
  cost_unit: string | null;
};
export type MoveTarget = { id: string; description: string; unit: string | null };

export const firstLine = (s: string) => s.split("\n")[0];
export const sameUnit = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
export const poName = (p: Pick<PurchaseOrder, "doc_no" | "status">) => p.doc_no ?? (p.status === "void" ? "ร่างที่ยกเลิก" : "ฉบับร่าง");

export function issueText(i: PoIssue): string {
  switch (i.code) {
    case "no_budget": return "โปรเจกต์นี้ยังไม่มีงบต้นทุนที่ยืนยัน";
    case "over_plan": return `${firstLine(i.description ?? "")} — รวมแล้วสั่งเกินแผน ${formatQty(i.over ?? 0)} ${i.unit ?? ""}`.trim();
    case "price_over": return `${firstLine(i.description ?? "")} — แพงกว่าแผน ${formatBaht(i.over)} (ก่อน VAT)`;
    case "source_total": return `ยอดรวมที่คำนวณได้ ${formatMoney(i.system, i.currency ?? "THB")} ไม่ตรงกับเอกสาร ${i.document == null ? "(ยังไม่ได้กรอก)" : formatMoney(i.document, i.currency ?? "THB")}`;
  }
}

// price per unit in the plan, before VAT, in the currency of the PO; "" when that would need a guess
export function planPrice(c: PlanCost, currency: string): string {
  const amount = c.currency === currency ? c.amount : currency === "THB" ? c.amount_thb : null;
  return amount === null || !(Number(c.quantity) > 0) ? "" : (Number(amount) / Number(c.quantity)).toFixed(2);
}
