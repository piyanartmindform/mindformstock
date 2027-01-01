"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { VAT_MODE_LABEL, formatBaht, formatQty, previewTotals, type VatMode } from "@/lib/quotations";
import { CURRENCIES, formatMoney } from "@/lib/supplierQuotes";
import { PO_ROUTE_LABEL, firstLine, planPrice, sameUnit, type PlanCost, type PoBasis, type PoOrigin, type PoRoute, type PurchaseOrder, type Supplier } from "@/lib/purchasing";
import { Panel, PanelHead, btnPrimary, btnSecondary } from "../../ui";
import { SupplierPicker } from "./SupplierPicker";
import { useCommand } from "./useCommand";
import { alertBox, control, label, warnBox } from "./styles";

type Line = {
  key: string;
  id?: string;
  cost_id: string; // "" = outside the plan
  outside_reason: string;
  basis: PoBasis;
  description: string;
  unit: string;
  quantity: string;
  plan_quantity: string;
  ownPlan: boolean; // saved with the plan's unit but another quantity (it was moved): keep asking
  unit_price: string;
  route: PoRoute;
  cancelled: number;
  // quantity = plan_quantity as last said: another quantity keeps this proportion
  rate: Rate | null;
  issued: Issued | null; // the issued line that is being revised, as it was: never changed here
  rateOk: boolean; // the admin confirmed another conversion than that one
};
type Rate = { quantity: number; plan: number };
type Issued = Rate & { basis: PoBasis; unit: string };
type CostOption = Pick<PlanCost, "id" | "description" | "unit"> & { plan?: PlanCost; left: number };
export type PoFile = { id: string; file_name: string };

const str = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(Number(v)));
// what `quantity` covers of the plan at that conversion, as the database keeps it (3 decimals); "" while it can't be said
const scaled = (r: Rate | null, quantity: string) => (r && Number(quantity) > 0 ? String(Math.round(((r.plan * Number(quantity)) / r.quantity) * 1000) / 1000) : "");
const rateOf = (quantity: string, plan: string): Rate | null => (Number(quantity) > 0 && Number(plan) > 0 ? { quantity: Number(quantity), plan: Number(plan) } : null);
const newKey = () => Math.random().toString(36).slice(2);

// A draft (new or saved), or the next revision of an issued PO. A draft counts nothing until it is issued on the next page.
export function PurchaseOrderForm({ projectId, costs, suppliers, files, po, preselect }: { projectId: string; costs: PlanCost[]; suppliers: Supplier[]; files: PoFile[]; po?: PurchaseOrder; preselect?: string }) {
  const router = useRouter();
  const revising = po?.status === "issued";
  const [supplier, setSupplier] = useState(po?.supplier_id ?? "");
  const [origin, setOrigin] = useState<PoOrigin>(po?.origin ?? "system");
  const [h, setH] = useState({
    doc_no: po?.origin === "external" ? po.doc_no ?? "" : "",
    doc_date: po?.doc_date ?? "",
    source_total: str(po?.source_total),
    document_id: po?.document_id ?? "",
    expected_date: po?.expected_date ?? "",
    delivery_place: po?.delivery_place ?? "",
    note: po?.note ?? "",
    currency: po?.currency ?? "THB",
    fx_rate: po && po.currency !== "THB" ? str(po.fx_rate) : "",
    fx_date: po?.fx_date ?? "",
    vat_mode: (po?.vat_mode ?? "exclusive") as VatMode,
    vat_rate: po && po.vat_mode !== "none" ? str(po.vat_rate) : "7",
    discount_amount: po && Number(po.discount_amount) ? str(po.discount_amount) : "",
  });
  const fromPlan = (c: PlanCost): Line => ({
    key: newKey(), cost_id: c.id, outside_reason: "", basis: "quantity", description: c.description, unit: c.unit ?? "", quantity: Number(c.left_quantity) > 0 ? str(c.left_quantity) : "", plan_quantity: "", ownPlan: false,
    // the plan is before VAT, so it isn't a price that includes it
    unit_price: h.vat_mode === "inclusive" ? "" : planPrice(c, h.currency),
    route: c.source_type === "labour" || c.source_type === "transport" ? "service" : "site", cancelled: 0, rate: null, issued: null, rateOk: false,
  });
  const [lines, setLines] = useState<Line[]>(() =>
    po
      ? po.lines.map((l) => ({
          key: l.id, id: l.id, cost_id: l.cost_id ?? "", outside_reason: l.outside_reason ?? "", basis: l.basis, description: l.description, unit: l.unit ?? "", quantity: str(l.quantity), plan_quantity: str(l.plan_quantity),
          ownPlan: l.basis === "quantity" && !!l.cost_id && sameUnit(l.unit, l.cost_unit) && Number(l.plan_quantity) !== Number(l.quantity), unit_price: str(l.unit_price), route: l.route, cancelled: Number(l.cancelled_quantity),
          rate: rateOf(str(l.quantity), str(l.plan_quantity)), issued: po.status === "issued" && l.cost_id ? { quantity: Number(l.quantity), plan: Number(l.plan_quantity), basis: l.basis, unit: l.unit ?? "" } : null, rateOk: false,
        }))
      : costs.filter((c) => c.id === preselect).map(fromPlan)
  );
  const [reason, setReason] = useState("");
  const { run, busy, error, setError } = useCommand();

  // what the plan still has for this PO: its own ordered part is not "used up" for itself
  const own = (id: string) => (revising ? po.lines.filter((l) => l.cost_id === id).reduce((n, l) => n + (Number(l.plan_quantity) * Number(l.open_quantity)) / Number(l.quantity), 0) : 0);
  const options: CostOption[] = costs.map((c) => ({ id: c.id, description: c.description, unit: c.unit, plan: c, left: Math.max(0, Number(c.quantity) - Number(c.used) + own(c.id)) }));
  for (const l of po?.lines ?? []) if (l.cost_id && !options.some((o) => o.id === l.cost_id)) options.push({ id: l.cost_id, description: `${firstLine(l.cost_description ?? "")} (ไม่นับในแผนแล้ว)`, unit: l.cost_unit, left: 0 });
  const optionOf = (id: string) => options.find((o) => o.id === id);
  const asksPlan = (l: Line) => !!l.cost_id && (l.basis === "amount" || l.ownPlan || !sameUnit(l.unit, optionOf(l.cost_id)?.unit));

  // a revision that changes the conversion itself (or the work a lump sum covers): for the whole line, so it is confirmed.
  // Always against the issued line, also after the unit or the way of pricing went to another one and back
  const planNow = (l: Line) => (asksPlan(l) ? l.plan_quantity : l.quantity);
  const sameBasis = (l: Line) => !!l.issued && l.basis === l.issued.basis && (l.basis === "amount" || sameUnit(l.unit, l.issued.unit));
  const rateBefore = (l: Line) => (!l.issued ? "" : l.basis === "amount" ? str(l.issued.plan) : scaled(l.issued, l.quantity));
  const rateChanged = (l: Line) => !!l.issued && Number(l.quantity) > 0 && Number(planNow(l)) > 0 && (!sameBasis(l) || Number(planNow(l)) !== Number(rateBefore(l)));
  // a line moved to this cost keeps asking when it is back to the unit it was issued with
  const moved = (l: Line, basis: PoBasis, unit: string) => !!l.issued && basis === "quantity" && l.issued.basis === basis && sameUnit(unit, l.issued.unit) && l.issued.plan !== l.issued.quantity;
  const covers = (basis: PoBasis, quantity: string | number, unit: string) => (basis === "amount" ? "เหมาทั้งงาน" : `${formatQty(quantity)} ${unit || "หน่วย"}`);

  const setHead = (patch: Partial<typeof h>) => { setError(""); setH((x) => ({ ...x, ...patch })); };
  const setLine = (key: string, patch: Partial<Line>) => { setError(""); setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l))); };
  const add = (l: Line) => { setError(""); setLines((all) => [...all, l]); };

  const external = origin === "external";
  const totals = previewTotals(h, lines.map((l) => ({ quantity: String(Number(l.quantity || 0) - l.cancelled), unit_price: l.basis === "amount" ? "1" : l.unit_price, discount_amount: "" }) as never));
  const uncertain = lines.some((l) => l.cancelled > 0) && Number(h.discount_amount) > 0; // the discount is shared again: only the database says

  function problem(): string {
    if (!supplier) return "กรุณาเลือก Supplier";
    if (external && !(h.doc_no.trim() && h.doc_date && h.source_total.trim())) return "ใบสั่งซื้อที่มีเอกสารแล้ว ต้องมีเลขที่ วันที่ และยอดรวมตามเอกสาร";
    if (h.currency !== "THB" && !(Number(h.fx_rate) > 0 && h.fx_date)) return "ต้องระบุอัตราแลกเปลี่ยนและวันที่ของอัตรา";
    if (!lines.length) return "เพิ่มรายการที่จะซื้ออย่างน้อย 1 รายการ";
    for (const [i, l] of lines.entries()) {
      const at = `รายการที่ ${i + 1}: `;
      if (!l.description.trim()) return `${at}ต้องระบุรายละเอียด`;
      if (!(Number(l.quantity) > 0)) return `${at}${l.basis === "amount" ? "มูลค่างาน" : "จำนวน"}ต้องมากกว่า 0`;
      if (l.basis === "quantity" && !l.unit_price.trim()) return `${at}ต้องระบุราคาต่อหน่วย`;
      if (!l.cost_id && !l.outside_reason.trim()) return `${at}รายการนอกแผนต้องมีเหตุผล`;
      if (asksPlan(l) && !(Number(l.plan_quantity) > 0)) return `${at}ระบุว่าเท่ากับกี่ ${optionOf(l.cost_id)?.unit || "หน่วย"} ของแผน`;
      if (rateChanged(l) && !l.rateOk) return `${at}ยืนยันว่าเปลี่ยนจำนวนที่ครอบคลุมของแผน`;
    }
    if (revising && !reason.trim()) return "ต้องระบุเหตุผลที่แก้ใบสั่งซื้อ";
    return "";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const p = problem();
    if (p) return setError(p);
    const head = { ...h, supplier_id: supplier, origin, vat_rate: h.vat_mode === "none" ? "0" : h.vat_rate };
    const items = lines.map((l) => ({
      ...(l.id ? { id: l.id } : {}), cost_id: l.cost_id || null, outside_reason: l.cost_id ? null : l.outside_reason, basis: l.basis, description: l.description, unit: l.unit, quantity: l.quantity.trim(),
      plan_quantity: !l.cost_id ? null : asksPlan(l) ? l.plan_quantity.trim() : l.quantity.trim(), factor_confirmed: asksPlan(l), unit_price: l.basis === "amount" ? "1" : l.unit_price.trim(), route: l.route,
    }));
    const r = revising
      ? await run("revise_purchase_order", { p_id: po.id, p_version: po.version, p_po: head, p_lines: items, p_reason: reason.trim() })
      : await run("save_purchase_order", { p_project_id: projectId, p_id: po?.id ?? null, p_version: po?.version ?? null, p_po: head, p_lines: items });
    if (!r) return;
    router.push(`/projects/${projectId}/purchasing/${r.id}?saved=${revising ? "revised" : "draft"}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Panel>
        <PanelHead title="ซื้อกับใคร" />
        <fieldset disabled={revising} className="mb-4">
          <legend className={label}>ใบสั่งซื้อ</legend>
          <div className="mt-1 grid gap-2 sm:grid-cols-2">
            {([["system", "ออกใบสั่งซื้อในระบบ", "ระบบให้เลขที่ และพิมพ์ส่ง Supplier ได้"], ["external", "มีเอกสารแล้ว", "สั่งซื้อไปแล้วด้วยเอกสารนอกระบบ"]] as const).map(([k, t, sub]) => (
              <label key={k} className={`flex min-h-[48px] cursor-pointer items-start gap-2.5 rounded-[10px] border p-3 text-sm ${origin === k ? "border-brand bg-[#f2faff]" : "border-line"}`}>
                <input type="radio" name="origin" checked={origin === k} onChange={() => { setOrigin(k); setError(""); }} className="mt-0.5 h-5 w-5" />
                <span><span className="font-semibold text-ink">{t}</span><span className="block text-xs text-muted">{sub}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
        <SupplierPicker initial={suppliers} value={supplier} onChange={(id) => { setSupplier(id); setError(""); }} locked={revising} />
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {external && (
            <Field id="po-no" text="เลขที่ตามเอกสาร *"><input id="po-no" value={h.doc_no} disabled={revising} onChange={(e) => setHead({ doc_no: e.target.value })} maxLength={100} className={`${control} mt-1`} /></Field>
          )}
          <Field id="po-date" text={external ? "วันที่ตามเอกสาร *" : "วันที่เอกสาร (ว่าง = วันที่สั่งซื้อ)"}><input id="po-date" type="date" value={h.doc_date} onChange={(e) => setHead({ doc_date: e.target.value })} className={`${control} mt-1`} /></Field>
          {external && (
            <>
              <Field id="po-source-total" text="ยอดรวมตามเอกสาร (รวม VAT) *"><input id="po-source-total" inputMode="decimal" value={h.source_total} onChange={(e) => setHead({ source_total: e.target.value })} className={`${control} mt-1`} /></Field>
              <Field id="po-file" text="ไฟล์เอกสาร">
                <select id="po-file" value={h.document_id} onChange={(e) => setHead({ document_id: e.target.value })} className={`${control} mt-1`}>
                  <option value="">ไม่มีไฟล์</option>
                  {files.map((f) => <option key={f.id} value={f.id}>{f.file_name}</option>)}
                </select>
                <p className="mt-1 text-xs text-muted">อัปโหลดไฟล์ได้ที่แท็บเอกสาร ประเภท &ldquo;ใบสั่งซื้อ (PO)&rdquo;</p>
              </Field>
            </>
          )}
          <Field id="po-expected" text="วันที่ต้องการของ"><input id="po-expected" type="date" value={h.expected_date} onChange={(e) => setHead({ expected_date: e.target.value })} className={`${control} mt-1`} /></Field>
        </div>
      </Panel>

      <Panel>
        <PanelHead title="รายการที่ซื้อ" sub="เลือกจากต้นทุนในแผน ระบบจะรู้ว่าสั่งไปแล้วเท่าไรและเหลือเท่าไร" />
        {lines.length > 0 && (
          <ul className="space-y-3">
            {lines.map((l, i) => {
              const cost = optionOf(l.cost_id);
              const amount = l.basis === "amount";
              const id = (k: string) => `line-${i}-${k}`;
              const total = previewTotals({ vat_mode: "none", vat_rate: "0", discount_amount: "" }, [{ quantity: l.quantity, unit_price: amount ? "1" : l.unit_price, discount_amount: "" } as never]).gross;
              return (
                <li key={l.key} className="rounded-[12px] border border-line p-3 sm:p-4" data-testid="po-line">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 text-sm">
                      <span className="font-bold text-ink">{i + 1}. {cost ? firstLine(cost.description) : "นอกแผน"}</span>
                      {cost && <span className="block text-xs text-muted">แผนเหลือให้สั่ง {formatQty(cost.left)} {cost.unit ?? ""}{cost.plan && ` · ราคาในแผน ${formatBaht(Number(cost.plan.amount_thb) / Number(cost.plan.quantity))} ต่อ ${cost.unit || "หน่วย"} ก่อน VAT`}</span>}
                      {l.cancelled > 0 && <span className="block text-xs text-[#8f5c05]">ยกเลิกไปแล้ว {formatQty(l.cancelled)} {l.unit} · เปลี่ยนหน่วยไม่ได้ ถ้าต้องการหน่วยอื่น ให้ยกเลิกยอดค้างแล้วเพิ่มรายการใหม่</span>}
                    </p>
                    {!(revising && l.id) && <button type="button" onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))} className="min-h-[44px] shrink-0 text-sm font-semibold text-[#b2433d] hover:underline md:min-h-8" aria-label={`เอารายการที่ ${i + 1} ออก`}>เอาออก</button>}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-3 lg:grid-cols-12">
                    <div className="col-span-2 lg:col-span-12">
                      <label htmlFor={id("desc")} className={label}>รายละเอียดในใบสั่งซื้อ *</label>
                      <textarea id={id("desc")} rows={Math.min(4, Math.max(1, l.description.split("\n").length))} value={l.description} maxLength={2000} onChange={(e) => setLine(l.key, { description: e.target.value })} className={`${control} mt-1 !h-auto min-h-[48px] py-2.5 md:min-h-10 md:py-2`} />
                    </div>
                    <div className="lg:col-span-3">
                      <label htmlFor={id("basis")} className={label}>คิดราคา</label>
                      <select id={id("basis")} value={l.basis} onChange={(e) => { const basis = e.target.value as PoBasis, unit = basis === "amount" ? "งาน" : cost?.unit ?? l.unit; setLine(l.key, { basis, quantity: "", plan_quantity: "", rate: null, rateOk: false, ownPlan: moved(l, basis, unit), unit, route: basis === "amount" && l.route === "stock" ? "service" : l.route }); }} disabled={l.cancelled > 0} className={`${control} mt-1`}>
                        <option value="quantity">ตามจำนวน</option>
                        <option value="amount">เหมาทั้งงาน</option>
                      </select>
                    </div>
                    <div className="lg:col-span-2">
                      <label htmlFor={id("qty")} className={label}>{amount ? "มูลค่างาน *" : "จำนวน *"}</label>
                      {/* another unit: what it covers of the plan follows at the same conversion. A lump sum: another price is the same work */}
                      <input id={id("qty")} inputMode="decimal" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value, ...(amount ? {} : { rateOk: false }), ...(asksPlan(l) && !amount ? { plan_quantity: scaled(l.rate, e.target.value) } : {}) })} className={`${control} mt-1`} />
                    </div>
                    {!amount && (
                      <>
                        <div className="lg:col-span-2">
                          <label htmlFor={id("unit")} className={label}>หน่วย</label>
                          <input id={id("unit")} value={l.unit} maxLength={40} disabled={l.cancelled > 0} onChange={(e) => setLine(l.key, { unit: e.target.value, plan_quantity: "", rate: null, rateOk: false, ownPlan: moved(l, l.basis, e.target.value) })} className={`${control} mt-1`} />
                        </div>
                        <div className="lg:col-span-2">
                          <label htmlFor={id("price")} className={label}>ราคาต่อหน่วย *</label>
                          <input id={id("price")} inputMode="decimal" value={l.unit_price} onChange={(e) => setLine(l.key, { unit_price: e.target.value })} className={`${control} mt-1`} />
                        </div>
                      </>
                    )}
                    <div className="lg:col-span-3">
                      <label htmlFor={id("route")} className={label}>รับที่</label>
                      <select id={id("route")} value={l.route} onChange={(e) => setLine(l.key, { route: e.target.value as PoRoute })} className={`${control} mt-1`}>
                        {(Object.keys(PO_ROUTE_LABEL) as PoRoute[]).filter((r) => !(amount && r === "stock")).map((r) => <option key={r} value={r}>{PO_ROUTE_LABEL[r]}</option>)}
                      </select>
                    </div>
                    {asksPlan(l) && (
                      <div className="col-span-2 rounded-[10px] bg-[#fff8e8] p-3 lg:col-span-12">
                        <label htmlFor={id("plan")} className={`${label} block`}>
                          {amount ? "งานนี้ครอบคลุม" : `${l.quantity || "จำนวนนี้"} ${l.unit || "หน่วย"} เท่ากับ`}กี่ {cost?.unit || "หน่วย"} ของแผน *
                        </label>
                        <input id={id("plan")} inputMode="decimal" value={l.plan_quantity} onChange={(e) => setLine(l.key, { plan_quantity: e.target.value, rate: rateOf(l.quantity, e.target.value) ?? l.rate, rateOk: false })} className={`${control} mt-1 sm:max-w-[220px]`} />
                        <p className="mt-1 text-xs text-muted">{amount ? "ใช้บอกว่างานในแผนเหลือให้สั่งอีกเท่าไร" : `หน่วยไม่ตรงกับแผน (${cost?.unit || "ไม่ระบุ"}) ${l.rate ? "ระบบคำนวณตามอัตราที่ระบุไว้ ตรวจก่อนบันทึก" : "ระบุครั้งแรก แล้วระบบจะปรับตามจำนวนให้"}`}</p>
                      </div>
                    )}
                    {l.issued && rateChanged(l) && (
                      <label className="col-span-2 flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-[10px] bg-[#fff8e8] px-3 py-2 text-sm text-[#8f5c05] lg:col-span-12">
                        <input type="checkbox" checked={l.rateOk} onChange={(e) => setLine(l.key, { rateOk: e.target.checked })} className="h-5 w-5 shrink-0" />
                        <span>
                          {sameBasis(l)
                            ? `ยืนยันเปลี่ยนจาก ${formatQty(rateBefore(l))} เป็น ${formatQty(planNow(l))} ${cost?.unit ?? ""} ของแผน`
                            : `ยืนยันเปลี่ยนจาก ${covers(l.issued.basis, l.issued.quantity, l.issued.unit)} = ${formatQty(l.issued.plan)} ${cost?.unit ?? ""} เป็น ${covers(l.basis, l.quantity, l.unit)} = ${formatQty(planNow(l))} ${cost?.unit ?? ""} ของแผน`}
                          {" "}มีผลทั้งรายการ{l.cancelled > 0 ? " รวมส่วนที่ยกเลิกแล้ว" : ""}
                        </span>
                      </label>
                    )}
                    {!l.cost_id && (
                      <div className="col-span-2 lg:col-span-12">
                        <label htmlFor={id("why")} className={label}>เหตุผลที่ซื้อนอกแผน *</label>
                        <input id={id("why")} value={l.outside_reason} maxLength={500} onChange={(e) => setLine(l.key, { outside_reason: e.target.value })} className={`${control} mt-1`} />
                      </div>
                    )}
                  </div>
                  <p className="mt-2 text-right text-sm text-muted">รวม <span className="font-semibold tabular-nums text-ink">{formatMoney(total, h.currency)}</span></p>
                </li>
              );
            })}
          </ul>
        )}
        <details className="mt-3 rounded-[12px] border border-line" open={lines.length === 0}>
          <summary className="flex min-h-[48px] cursor-pointer items-center px-4 text-sm font-semibold text-[#1676a8]">+ เพิ่มรายการ</summary>
          <ul className="divide-y divide-line border-t border-line">
            {costs.map((c) => {
              const inUse = lines.some((l) => l.cost_id === c.id);
              return (
                <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2" data-testid="pick-cost">
                  <span className="min-w-0 text-sm">
                    <span className="font-semibold text-ink">{firstLine(c.description)}</span>
                    <span className="block text-xs text-muted">{[c.supplier_name, `เหลือ ${formatQty(c.left_quantity)} จาก ${formatQty(c.quantity)} ${c.unit ?? ""}`, inUse ? "อยู่ในใบนี้แล้ว" : ""].filter(Boolean).join(" · ")}</span>
                  </span>
                  <button type="button" onClick={() => add(fromPlan(c))} className={btnSecondary} aria-label={`เพิ่ม ${firstLine(c.description)}`}>เพิ่ม</button>
                </li>
              );
            })}
            {costs.length === 0 && <li className="px-4 py-3 text-sm text-muted">ยังไม่มีต้นทุนที่นับอยู่ในแผน</li>}
            <li className="px-4 py-2">
              <button type="button" onClick={() => add({ key: newKey(), cost_id: "", outside_reason: "", basis: "quantity", description: "", unit: "", quantity: "", plan_quantity: "", ownPlan: false, unit_price: "", route: "site", cancelled: 0, rate: null, issued: null, rateOk: false })} className={btnSecondary}>+ รายการนอกแผน</button>
            </li>
          </ul>
        </details>
      </Panel>

      <Panel>
        <PanelHead title="ราคาและเงื่อนไข" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Field id="po-vat" text="ราคาที่กรอก">
            <select id="po-vat" value={h.vat_mode} onChange={(e) => setHead({ vat_mode: e.target.value as VatMode })} className={`${control} mt-1`}>
              {(Object.keys(VAT_MODE_LABEL) as VatMode[]).map((m) => <option key={m} value={m}>{VAT_MODE_LABEL[m]}</option>)}
            </select>
          </Field>
          {h.vat_mode !== "none" && <Field id="po-vat-rate" text="VAT %"><input id="po-vat-rate" inputMode="decimal" value={h.vat_rate} onChange={(e) => setHead({ vat_rate: e.target.value })} className={`${control} mt-1`} /></Field>}
          <Field id="po-discount" text="ส่วนลดท้ายใบ"><input id="po-discount" inputMode="decimal" value={h.discount_amount} onChange={(e) => setHead({ discount_amount: e.target.value })} className={`${control} mt-1`} /></Field>
          <Field id="po-currency" text="สกุลเงิน">
            {/* the plan's price was put in for the old currency: it is no price in the new one */}
            <select id="po-currency" value={h.currency} disabled={revising} onChange={(e) => { setHead({ currency: e.target.value, fx_rate: "", fx_date: "" }); setLines((all) => all.map((l) => (l.basis === "quantity" ? { ...l, unit_price: "" } : l))); }} className={`${control} mt-1`}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          {h.currency !== "THB" && (
            <>
              <Field id="po-fx" text={`1 ${h.currency} = กี่บาท *`}><input id="po-fx" inputMode="decimal" value={h.fx_rate} onChange={(e) => setHead({ fx_rate: e.target.value })} className={`${control} mt-1`} /></Field>
              <Field id="po-fx-date" text="วันที่ของอัตรา *"><input id="po-fx-date" type="date" value={h.fx_date} onChange={(e) => setHead({ fx_date: e.target.value })} className={`${control} mt-1`} /></Field>
            </>
          )}
          <div className="col-span-2 lg:col-span-4">
            <label htmlFor="po-place" className={label}>สถานที่ส่งของ</label>
            <input id="po-place" value={h.delivery_place} maxLength={500} onChange={(e) => setHead({ delivery_place: e.target.value })} className={`${control} mt-1`} />
          </div>
          <div className="col-span-2 lg:col-span-4">
            <label htmlFor="po-note" className={label}>หมายเหตุถึง Supplier (พิมพ์ในใบสั่งซื้อ)</label>
            <textarea id="po-note" rows={2} value={h.note} maxLength={1000} onChange={(e) => setHead({ note: e.target.value })} className={`${control} mt-1 !h-auto min-h-[64px] py-2`} />
          </div>
        </div>
        <dl className="mt-4 space-y-1.5 border-t border-line pt-3 text-sm" data-testid="po-totals">
          {uncertain ? (
            <p className="text-muted">ใบนี้มียอดที่ยกเลิกแล้วและส่วนลดท้ายใบ ระบบจะแสดงยอดที่ถูกต้องหลังบันทึก</p>
          ) : (
            <>
              <Total text="ก่อน VAT หลังส่วนลด" value={formatMoney(totals.subtotal, h.currency)} />
              {h.vat_mode !== "none" && <Total text={`VAT ${h.vat_rate}%`} value={formatMoney(totals.vat, h.currency)} />}
              <Total text="รวมทั้งสิ้น" value={formatMoney(totals.total, h.currency)} strong />
            </>
          )}
        </dl>
        {external && !uncertain && h.source_total.trim() !== "" && Number(h.source_total) !== totals.total && <p className={`${warnBox} mt-3`}>ยอดรวมไม่ตรงกับเอกสาร ({formatMoney(h.source_total, h.currency)}) — ตรวจรายการ VAT และส่วนลด ถ้าถูกแล้วต้องให้เหตุผลตอนยืนยัน</p>}
      </Panel>

      {revising && (
        <Panel>
          <label htmlFor="po-reason" className={label}>เหตุผลที่แก้ * (เก็บในประวัติ Rev.{po.revision_no + 1})</label>
          <input id="po-reason" value={reason} maxLength={1000} onChange={(e) => { setReason(e.target.value); setError(""); }} className={`${control} mt-1`} />
        </Panel>
      )}
      {error && <p role="alert" className={alertBox}>{error}</p>}
      <div className="fixed bottom-above-nav left-0 right-0 z-20 flex gap-2 border-t border-line bg-white p-3 md:relative md:bottom-auto md:left-auto md:right-auto md:z-auto md:justify-end md:border-0 md:bg-transparent md:p-0">
        <Link href={po ? `/projects/${projectId}/purchasing/${po.id}` : `/projects/${projectId}?tab=purchasing`} className={btnSecondary}>ยกเลิก</Link>
        <button type="submit" disabled={busy} aria-busy={busy} className={`${btnPrimary} flex-1 disabled:opacity-60 md:flex-none`}>{busy ? "กำลังบันทึก…" : revising ? `บันทึกเป็น Rev.${po.revision_no + 1}` : "บันทึกร่างและตรวจ"}</button>
      </div>
    </form>
  );
}

function Field({ id, text, children }: { id: string; text: string; children: React.ReactNode }) {
  return <div className="min-w-0"><label htmlFor={id} className={label}>{text}</label>{children}</div>;
}
function Total({ text, value, strong = false }: { text: string; value: string; strong?: boolean }) {
  return <div className={`flex justify-between gap-4 ${strong ? "text-base font-bold text-ink" : "text-[#3b4a5c]"}`}><dt>{text}</dt><dd className="tabular-nums">{value}</dd></div>;
}
