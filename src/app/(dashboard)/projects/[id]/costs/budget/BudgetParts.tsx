import { formatBaht, formatQty } from "@/lib/quotations";
import { COST_SOURCE_LABEL, IMPORT_COST_LABEL, PRICE_VAT_LABEL, SHARE_METHOD_LABEL, lineName, warningText, type BudgetDiff, type BudgetSnapshot, type FieldChange, type ProjectCost } from "@/lib/costing";
import { Panel, PanelHead, StatCard, StatusPill } from "../../../ui";
import { signed } from "./BudgetBox";

const KIND = { added: { label: "เพิ่ม", tone: "info" }, removed: { label: "นำออก", tone: "gray" }, changed: { label: "เปลี่ยน", tone: "warning" } } as const;

// Names of the terms a cost or a line can change in. Quantity, amounts and the supplier's document number have their own place in the row.
const FIELD: Record<string, string> = {
  item_code: "รหัส", description: "รายละเอียด", group_name: "กลุ่ม", unit: "หน่วย", no_cost_reason: "เหตุผลที่ไม่มีต้นทุน", source_type: "ประเภท",
  supplier_name: "Supplier", supplier_item_code: "รหัสของ Supplier", supplier_group: "กลุ่มของ Supplier", supplier_valid_until: "ยืนราคาถึง",
  unit_cost: "ราคาต่อหน่วย", currency: "สกุลเงิน", fx_rate: "อัตราแลกเปลี่ยน", fx_date: "วันที่อัตราแลกเปลี่ยน", price_vat: "VAT ของราคา", vat_rate: "อัตรา VAT (%)",
  import_cost: "ค่านำเข้า", ref_unit_cost: "ราคาทุนอ้างอิง", share_method: "วิธีแบ่ง", note: "หมายเหตุ",
};
const VALUE: Record<string, Record<string, string>> = { source_type: COST_SOURCE_LABEL, price_vat: PRICE_VAT_LABEL, import_cost: IMPORT_COST_LABEL, share_method: { ...SHARE_METHOD_LABEL, central: "ส่วนกลาง" } };
const ELSEWHERE = ["quantity", "revenue", "amount", "amount_thb", "supplier_doc_no"];
function fieldTexts(fields: FieldChange[]): string[] {
  const show = (f: string, v: string | number | null) => (v === null || v === "" ? "ไม่มี" : VALUE[f]?.[v] ?? (f === "unit_cost" || f === "ref_unit_cost" ? formatQty(Number(v)) : String(v)));
  const named = fields.filter((x) => FIELD[x.field]).map((x) => `${FIELD[x.field]}: ${show(x.field, x.old)} → ${show(x.field, x.new)}`);
  // e.g. another line of the same supplier quote with the same name and price
  return named.length || fields.every((x) => ELSEWHERE.includes(x.field)) ? named : ["เปลี่ยนที่มาของราคา"];
}

export function BudgetCards({ s }: { s: BudgetSnapshot }) {
  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3 lg:gap-3" data-testid="budget-cards">
      <StatCard label="มูลค่างาน" value={formatBaht(s.revenue)} detail="ก่อน VAT หลังส่วนลด" accent />
      <StatCard label="ต้นทุน" value={formatBaht(s.total_cost)} detail={`${s.costs.length} รายการ · ก่อน VAT`} />
      <StatCard label="กำไร" value={formatBaht(s.profit)} detail={s.profit_pct === null ? "" : `${Number(s.profit_pct).toFixed(1)}% ของมูลค่างาน`} />
    </div>
  );
}

// The costs of a budget under the sales line they belong to; overhead at the end. Read only.
export function BudgetLines({ s, keepReasons = {} }: { s: BudgetSnapshot; keepReasons?: Record<string, string> }) {
  const central = s.costs.filter((x) => x.share_method === "central");
  const cost = (x: ProjectCost, amount: number) => (
    <li key={x.id} className="flex items-start justify-between gap-3 py-2">
      <span className="min-w-0 text-ink">
        {COST_SOURCE_LABEL[x.source_type]} · {x.description.split("\n")[0]}
        <span className="block text-xs text-muted">
          {[x.supplier_name, x.supplier_doc_no, `จำนวน ${formatQty(x.quantity)} ${x.unit ?? ""}`.trim(), x.shares.length > 1 && `ส่วนแบ่งจาก ${formatBaht(x.amount_thb)}`].filter(Boolean).join(" · ")}
        </span>
        {keepReasons[x.id] && <span className="block text-xs text-[#8f5c05]">ใช้ราคาฉบับเก่า: {keepReasons[x.id]}</span>}
      </span>
      <span className="whitespace-nowrap tabular-nums">{formatBaht(amount)}</span>
    </li>
  );
  return (
    <Panel>
      <PanelHead title="ต้นทุนตามรายการขาย" sub="กำไรรายบรรทัดยังไม่หักค่าใช้จ่ายส่วนกลาง" />
      <ul className="divide-y divide-line rounded-[11px] border border-line" data-testid="budget-lines">
        {s.lines.map((l) => (
          <li key={l.line_id} className="px-4 py-3 text-sm">
            <p className="font-semibold text-ink">{lineName(l)}</p>
            <p className="text-xs text-muted">{l.doc_no} Rev.{l.revision_no} · {formatQty(l.quantity)} {l.unit ?? ""}</p>
            <dl className="mt-1.5 grid grid-cols-3 gap-3">
              {([["มูลค่าขาย", l.revenue], ["ต้นทุน", l.cost], ["กำไร", l.profit]] as const).map(([t, v]) => (
                <div key={t}><dt className="text-xs text-muted">{t}</dt><dd className={`tabular-nums ${v < 0 ? "text-[#b2433d]" : "text-ink"}`}>{formatBaht(v)}</dd></div>
              ))}
            </dl>
            {l.no_cost_reason && <p className="mt-1 text-xs text-muted">ไม่มีต้นทุน: {l.no_cost_reason}</p>}
            <ul className="mt-1 divide-y divide-line">
              {s.costs.flatMap((x) => x.shares.filter((y) => y.line_id === l.line_id).map((y) => cost(x, y.amount_thb)))}
            </ul>
          </li>
        ))}
        {central.length > 0 && (
          <li className="px-4 py-3 text-sm">
            <p className="font-semibold text-ink">ค่าใช้จ่ายส่วนกลาง</p>
            <ul className="divide-y divide-line">{central.map((x) => cost(x, x.amount_thb))}</ul>
          </li>
        )}
      </ul>
    </Panel>
  );
}

export function BudgetChanges({ d, title, sub, incomplete }: { d: BudgetDiff; title: string; sub?: string; incomplete?: boolean }) {
  // null: no confirmed quotation today, so neither the value nor the profit is known
  const totals = [["มูลค่างาน", d.old_revenue, d.new_revenue], ["ต้นทุน", d.old_total_cost, d.new_total_cost], ["กำไร", d.old_profit, d.new_profit]] as const;
  const row = (key: string, kind: keyof typeof KIND, name: string, x: BudgetDiff["lines"][number] | BudgetDiff["costs"][number], detail: string) => (
    <li key={key} className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-start sm:justify-between sm:gap-4" data-testid="budget-change">
      <span className="flex min-w-0 items-start gap-2">
        <StatusPill tone={KIND[kind].tone} className="shrink-0">{KIND[kind].label}</StatusPill>
        <span className="min-w-0 text-ink">{name}{detail && <span className="block text-xs text-muted">{detail}</span>}
          {fieldTexts(x.fields).map((t) => <span key={t} className="block break-words text-xs text-muted">{t}</span>)}
        </span>
      </span>
      <span className="tabular-nums text-ink sm:whitespace-nowrap sm:text-right">
        {kind === "changed" ? (Number(x.old_amount) === Number(x.new_amount) ? `${formatBaht(x.new_amount)} (เท่าเดิม)` : `${formatBaht(x.old_amount)} → ${formatBaht(x.new_amount)}`) : signed((x.new_amount ?? 0) - (x.old_amount ?? 0))}
      </span>
    </li>
  );
  const qty = (x: { kind: string; old_quantity: number | null; new_quantity: number | null; unit: string | null }) =>
    x.kind === "changed" && Number(x.old_quantity) !== Number(x.new_quantity) ? `จำนวน ${formatQty(x.old_quantity ?? 0)} → ${formatQty(x.new_quantity ?? 0)} ${x.unit ?? ""}`.trim() : "";
  return (
    <Panel>
      <div data-testid="budget-diff">
        <PanelHead title={title} sub={sub} />
        {incomplete && <p className="mb-3 rounded-[10px] border border-[#f1d9a6] bg-[#fff8e8] px-4 py-3 text-sm text-[#6b4a07]">ต้นทุนปัจจุบันยังไม่ครบ ส่วนต่างและกำไรอาจเปลี่ยนอีก</p>}
        <dl className="grid gap-2 sm:grid-cols-3 sm:gap-3">
          {totals.map(([t, a, b]) => (
            <div key={t} className="rounded-[10px] bg-[#f7f9fb] px-3 py-2 text-sm">
              <dt className="text-xs text-muted">{t}</dt>
              <dd className="tabular-nums text-ink">{formatBaht(a)} → {b === null ? "—" : formatBaht(b)}</dd>
              <dd className="font-semibold tabular-nums text-ink">{b === null ? "—" : signed(b - a)}</dd>
            </div>
          ))}
        </dl>
        {d.quotes.length + d.sets.length + d.warnings.length > 0 && (
          <>
            <h3 className="mb-1.5 mt-4 text-sm font-bold text-ink">เอกสารและเรื่องที่ต้องตรวจ</h3>
            <ul className="divide-y divide-line rounded-[11px] border border-line text-sm text-ink [&>li]:flex [&>li]:items-start [&>li]:gap-2 [&>li]:px-4 [&>li]:py-3" data-testid="budget-other">
              {d.quotes.map((x) => (
                <li key={x.series_id}><StatusPill tone="warning" className="shrink-0">เปลี่ยน</StatusPill><span className="min-w-0">ใบเสนอราคา {x.series_name}: {x.old_doc_no} Rev.{x.old_revision_no} → {x.new_doc_no} Rev.{x.new_revision_no}</span></li>
              ))}
              {d.sets.map((x) => (
                <li key={x.set_id}><StatusPill tone={KIND[x.kind].tone} className="shrink-0">{KIND[x.kind].label}</StatusPill><span className="min-w-0">ชุดเทียบราคา {x.name}</span></li>
              ))}
              {d.warnings.map((w, i) => (
                <li key={`w${i}`}>
                  <StatusPill tone={w.kind === "added" ? "warning" : "gray"} className="shrink-0">{w.kind === "added" ? "คำเตือนใหม่" : "คำเตือนที่หมดไป"}</StatusPill>
                  <span className="min-w-0">{warningText(w, new Map([[w.line_id!, { item_code: w.line_item_code, description: w.line_description ?? "" }]]), new Map([[w.cost_id!, { description: w.cost_description ?? "" }]]))}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {d.costs.length > 0 && (
          <>
            <h3 className="mb-1.5 mt-4 text-sm font-bold text-ink">ต้นทุน</h3>
            <ul className="divide-y divide-line rounded-[11px] border border-line">
              {d.costs.map((x) =>
                row(x.cost_id, x.kind, `${COST_SOURCE_LABEL[x.source_type]} · ${x.description.split("\n")[0]}`, x,
                  [x.supplier_name, x.kind === "changed" && x.old_doc_no !== x.new_doc_no ? `${x.old_doc_no ?? "-"} → ${x.new_doc_no ?? "-"}` : x.new_doc_no ?? x.old_doc_no, qty(x), x.moved && "ย้ายไปรายการขายอื่นหรือแบ่งใหม่"].filter(Boolean).join(" · ")))}
            </ul>
          </>
        )}
        {d.lines.length > 0 && (
          <>
            <h3 className="mb-1.5 mt-4 text-sm font-bold text-ink">รายการขาย</h3>
            <ul className="divide-y divide-line rounded-[11px] border border-line">{d.lines.map((x) => row(x.line_id, x.kind, lineName(x), x, qty(x)))}</ul>
          </>
        )}
      </div>
    </Panel>
  );
}
