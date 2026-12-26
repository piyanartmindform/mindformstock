// Estimated project costs (Phase 3A-1). The database computes and stores every amount (get_project_costing,
// save_project_costs); the functions here only mirror it for the live preview while the admin is choosing.
// Cross-checked against the database by supabase/tests/cost_mapping/run.mjs.
import { toScaled } from "@/lib/quotations";

export type CostSource = "supplier" | "stock" | "labour" | "transport" | "other";
export type PriceVat = "excluded" | "included" | "none";
export type ImportCost = "included" | "separate" | "missing" | "na";
export type ShareMethod = "central" | "value" | "quantity" | "equal" | "custom";
export type LineStatus = "none" | "open" | "complete" | "stale";

export const COST_SOURCE_LABEL: Record<CostSource, string> = {
  supplier: "Supplier",
  stock: "สต็อก",
  labour: "ค่าแรง",
  transport: "ค่าขนส่ง",
  other: "อื่น ๆ",
};
export const COST_SOURCES = Object.keys(COST_SOURCE_LABEL) as CostSource[];
export const PRICE_VAT_LABEL: Record<PriceVat, string> = {
  excluded: "ราคาก่อน VAT",
  included: "ราคารวม VAT แล้ว",
  none: "ไม่มี VAT",
};
export const IMPORT_COST_LABEL: Record<ImportCost, string> = {
  included: "รวมค่านำเข้าแล้ว",
  separate: "ไม่รวม แต่บันทึกค่านำเข้าเป็นต้นทุนแยกแล้ว",
  missing: "ยังไม่รวม ต้องเพิ่มภายหลัง",
  na: "ไม่ใช่สินค้านำเข้า",
};
export const SHARE_METHOD_LABEL: Record<Exclude<ShareMethod, "central">, string> = {
  value: "ตามมูลค่าขาย",
  quantity: "ตามจำนวน",
  equal: "เท่ากัน",
  custom: "กำหนดเอง",
};
export const LINE_STATUS: Record<LineStatus, { label: string; tone: "gray" | "warning" | "success" }> = {
  none: { label: "ยังไม่มีต้นทุน", tone: "warning" },
  open: { label: "ยังไม่ยืนยันว่าครบ", tone: "gray" },
  complete: { label: "ต้นทุนครบแล้ว", tone: "success" },
  stale: { label: "รอทวน", tone: "warning" },
};

export type SalesLine = {
  line_id: string;
  series_id: string;
  series_name: string;
  quotation_id: string;
  doc_no: string;
  revision_no: number;
  line_no: number;
  item_code: string | null;
  description: string;
  group_name: string | null;
  unit: string | null;
  quantity: number;
  revenue: number;
  cost: number;
  profit: number;
  cost_count: number;
  status: LineStatus;
  no_cost_reason: string | null;
  cost_changed: boolean; // a cost changed after the line was confirmed
  old_quantity: number | null;
  old_line_total: number | null;
  line_total: number;
  undecided: boolean; // part of a comparison without a chosen option
};
export type CostShare = { line_id: string; weight: number; amount_thb: number; orphan: boolean; item_code?: string | null; description?: string };
export type ProjectCost = {
  id: string;
  version: number;
  source_type: CostSource;
  supplier_quote_item_id: string | null;
  product_id: string | null;
  description: string;
  quantity: number;
  unit: string | null;
  unit_cost: number;
  price_vat: PriceVat;
  vat_rate: number;
  import_cost: ImportCost;
  ref_unit_cost: number | null;
  currency: string;
  fx_rate: number;
  fx_date: string | null;
  amount: number;
  amount_thb: number;
  share_method: ShareMethod;
  note: string | null;
  supplier_quote_id: string | null;
  supplier_name: string | null;
  supplier_doc_no: string | null;
  supplier_item_code: string | null;
  supplier_group: string | null;
  supplier_quantity: number | null;
  product_name: string | null;
  product_model: string | null;
  product_cost_now: number | null;
  supplier_status: string | null;
  counted: boolean; // false: an option of a comparison that isn't the chosen one
  compare_set_id: string | null;
  option_no: number | null;
  shares: CostShare[];
};
export type CostWarning = { code: string; line_id: string | null; cost_id: string | null; detail: string | null; set_id?: string };
export type CompareSet = { id: string; name: string; chosen_option: number | null };
export type Costing = {
  revenue: number | null; // null: no confirmed quotation
  total_cost: number;
  central_cost: number;
  orphan_cost: number;
  profit: number | null;
  profit_pct: number | null;
  line_count: number;
  complete_count: number;
  is_complete: boolean;
  central_pending: boolean; // overhead changed since it was last confirmed
  cost_revision: number; // sent back with a confirmation: refused if a cost changed meanwhile
  sets: CompareSet[]; // open price comparisons
  lines: SalesLine[];
  costs: ProjectCost[];
  warnings: CostWarning[];
};

// The options of a comparison with their totals, in option order. Money is added in satang.
export function compareOptions(set: CompareSet, costs: ProjectCost[]): { no: number; name: string; total: number; costs: ProjectCost[] }[] {
  const nos = Array.from(new Set(costs.filter((x) => x.compare_set_id === set.id).map((x) => x.option_no!))).sort((a, b) => a - b);
  return nos.map((no) => {
    const own = costs.filter((x) => x.compare_set_id === set.id && x.option_no === no);
    return {
      no,
      name: Array.from(new Set(own.map((x) => x.supplier_name ?? COST_SOURCE_LABEL[x.source_type]))).join(" + "),
      total: own.reduce((s, x) => s + Math.round(Number(x.amount_thb) * 100), 0) / 100,
      costs: own,
    };
  });
}

// first line of a (possibly multi-line) description, with its code: "A-01 · ตู้"
export function lineName(l: { item_code?: string | null; description?: string }): string {
  const d = (l.description ?? "").split("\n")[0];
  return l.item_code ? `${l.item_code} · ${d}` : d;
}

// what to look at, in words. Works on today's costs and on the copy kept in a budget.
export function warningText(w: CostWarning, lines: Map<string, Pick<SalesLine, "item_code" | "description">>, costs: Map<string, Pick<ProjectCost, "description">>): string {
  const l = w.line_id ? lines.get(w.line_id) : undefined;
  const line = l ? lineName(l) : "";
  const cost = w.cost_id ? costs.get(w.cost_id)?.description.split("\n")[0] ?? "" : "";
  switch (w.code) {
    case "orphan": return `${cost} — ผูกกับรายการขายที่ถูกตัดออก ยังนับเป็นต้นทุน ให้ย้ายไปรายการอื่นหรือนำออก`;
    case "import_missing": return `${cost} — ยังไม่รวมค่านำเข้า ให้เพิ่มเป็นต้นทุนแยก แล้วแก้สถานะที่ต้นทุนนี้`;
    case "undecided": return `${w.detail} — ยังไม่ได้เลือกว่าจะใช้ราคาไหน จึงยังไม่รวมในต้นทุน`;
    case "superseded_price": return `${cost} — ยังใช้ราคาเดิมของ ${w.detail} ที่ถูกแทนที่แล้ว ตรวจว่ายังใช้ราคานี้ หรือนำออกแล้วเลือกจากฉบับใหม่`;
    case "multi_supplier": return `${line} — ใช้ราคาจากหลายใบ (${w.detail}) ตรวจว่าไม่ใช่ราคาเปรียบเทียบของสิ่งเดียวกัน`;
    case "stock_and_supplier": return `${line} — มีทั้งของจากสต็อกและจาก Supplier ตรวจว่าไม่ได้นับของชิ้นเดียวกันสองครั้ง`;
    case "same_product": return `${w.detail} — สินค้าในสต็อกเดียวกันถูกใส่มากกว่าหนึ่งรายการ`;
    case "transport_twice": return `${w.detail} — ราคา Supplier มีค่าขนส่งอยู่แล้ว และมีค่าขนส่งที่กรอกเองด้วย`;
    case "labour_missing": return `${line} — ขายค่าแรงไว้ แต่ยังไม่มีต้นทุนค่าแรง`;
    case "stock_price_changed": return `${cost} — ราคาทุนอ้างอิงในสินค้าเปลี่ยนไปหลังบันทึก ต้นทุนที่ยืนยันไว้ยังใช้ค่าเดิม`;
    case "supplier_expired": return `${w.detail} — เลยวันยืนราคาของ Supplier แล้ว`;
    default: return [line, cost, w.detail].filter(Boolean).join(" · ");
  }
}

// Cost budget (Phase 3A-3): the copy an admin confirmed, and its difference to today. Both come from the database.
export type BudgetSnapshot = Pick<Costing, "revenue" | "total_cost" | "central_cost" | "profit" | "profit_pct" | "sets" | "lines" | "costs" | "warnings">;
type Change = { kind: "added" | "removed" | "changed"; description: string; unit: string | null; old_quantity: number | null; new_quantity: number | null; old_amount: number | null; new_amount: number | null; fields: FieldChange[] };
export type FieldChange = { field: string; old: string | number | null; new: string | number | null };
export type BudgetDiff = {
  changed: boolean; // also when every amount is the same
  quotes: { series_id: string; series_name: string; old_doc_no: string; old_revision_no: number; new_doc_no: string; new_revision_no: number }[];
  lines: (Change & { line_id: string; item_code: string | null })[];
  costs: (Change & { cost_id: string; source_type: CostSource; supplier_name: string | null; old_doc_no: string | null; new_doc_no: string | null; moved: boolean })[];
  sets: { set_id: string; name: string; kind: Change["kind"] }[];
  warnings: (CostWarning & { kind: "added" | "removed"; cost_description: string | null; line_item_code: string | null; line_description: string | null })[];
  old_revenue: number;
  new_revenue: number | null;
  old_total_cost: number;
  new_total_cost: number;
  old_profit: number;
  new_profit: number | null;
};
export type Budget = { id: string; project_id: string; version: number; revenue: number; total_cost: number; profit: number; note: string | null; confirmed_by: string; confirmed_at: string };
export type BudgetPreview = { snapshot: BudgetSnapshot; token: string; is_complete: boolean; latest: Budget | null; diff: BudgetDiff | null };

const ZERO = BigInt(0);
const TWO = BigInt(2);
const roundDiv = (a: bigint, b: bigint) => (a * TWO + b) / (b * TWO); // a >= 0, b > 0, half up

// Split an amount (satang) by weight so the parts add up to it exactly. Same order (line id) and rounding as
// mf_project_cost_split. null when a weight is missing or not positive.
export function splitAmount(total: bigint, parts: { line_id: string; weight: bigint }[]): Map<string, bigint> | null {
  if (!parts.length || parts.some((p) => p.weight <= ZERO)) return null;
  const sum = parts.reduce((s, p) => s + p.weight, ZERO);
  const out = new Map<string, bigint>();
  let cum = ZERO;
  let prev = ZERO;
  for (const p of [...parts].sort((a, b) => (a.line_id < b.line_id ? -1 : 1))) {
    cum += p.weight;
    const upTo = roundDiv(total * cum, sum);
    out.set(p.line_id, upTo - prev);
    prev = upTo;
  }
  return out;
}

export function shareWeight(method: ShareMethod, count: number, line: { revenue?: number; quantity?: number } | undefined, custom: string): bigint {
  if (count === 1 || method === "equal") return BigInt(1000000);
  if (method === "custom") return (custom.trim() && toScaled(custom, 6)) || ZERO;
  return toScaled(String((method === "value" ? line?.revenue : line?.quantity) ?? 0), 6) ?? ZERO;
}

// a typed cost before VAT, in satang; null while the input isn't a valid number
export function manualNet(quantity: string, unitCost: string, vat: PriceVat | "", vatRate: string): bigint | null {
  const q = toScaled(quantity, 3);
  const u = toScaled(unitCost, 2);
  if (!quantity.trim() || !unitCost.trim() || q === null || u === null || q <= ZERO || u < ZERO || !vat) return null;
  const gross = roundDiv(q * u, BigInt(1000));
  if (vat !== "included") return gross;
  const r = toScaled(vatRate, 2);
  if (!vatRate.trim() || r === null || r < ZERO || r > BigInt(10000)) return null;
  return roundDiv(gross * BigInt(10000), BigInt(10000) + r);
}

// part of a supplier line (net: the whole line before VAT, from the database) in THB satang
export function supplierNet(net: number, used: string, full: number, fx: string, currency: string): bigint | null {
  const u = toScaled(used, 3);
  const f = toScaled(String(full), 3);
  const rate = currency === "THB" ? BigInt(1000000) : toScaled(fx, 6);
  if (!used.trim() || u === null || !f || rate === null || u <= ZERO || u > f || rate <= ZERO) return null;
  const amount = roundDiv((toScaled(String(net), 2) ?? ZERO) * u, f);
  return roundDiv(amount * rate, BigInt(1000000));
}

// Do two codes look alike ("SF4.3" and "SF4.3-3FL")? Only used to SHOW a hint next to a sales line; it never ticks one.
export function codesLookAlike(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9ก-๙.]/g, "");
  const [x, y] = [n(a), n(b)];
  return x.length >= 3 && y.length >= 3 && (x.startsWith(y) || y.startsWith(x));
}

// Which line of the previous revision each imported line probably is ("" = none): same code and/or same description,
// and only when that is unambiguous on both sides. A suggestion: the admin checks the pairs before anything is saved.
export function suggestLineMatches(
  items: { item_code: string; description: string }[],
  base: { line_id: string; item_code: string | null; description: string }[]
): string[] {
  const n = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const out = items.map(() => "");
  const used = new Set<string>();
  const keys: ((x: { item_code: string | null; description: string }) => string)[] = [
    (x) => (n(x.item_code) ? `${n(x.item_code)}|${n(x.description)}` : ""),
    (x) => n(x.item_code),
    (x) => n(x.description),
  ];
  for (const key of keys) {
    items.forEach((it, i) => {
      const k = key(it);
      if (out[i] || !k || items.filter((x) => key(x) === k).length > 1) return;
      const hits = base.filter((b) => key(b) === k);
      if (hits.length === 1 && !used.has(hits[0].line_id)) {
        out[i] = hits[0].line_id;
        used.add(hits[0].line_id);
      }
    });
  }
  return out;
}
