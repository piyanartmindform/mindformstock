"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import { formatBaht, formatQty } from "@/lib/quotations";
import { formatMoney } from "@/lib/supplierQuotes";
import {
  COST_SOURCES,
  COST_SOURCE_LABEL,
  IMPORT_COST_LABEL,
  PRICE_VAT_LABEL,
  SHARE_METHOD_LABEL,
  codesLookAlike,
  lineName,
  manualNet,
  shareWeight,
  splitAmount,
  supplierNet,
  type Costing,
  type CostSource,
  type ImportCost,
  type PriceVat,
  type ProjectCost,
  type ShareMethod,
} from "@/lib/costing";
import { StatusPill, btnSecondary, linkText } from "../../ui";

export type SupplierItem = {
  id: string;
  supplier_quote_id: string;
  supplier_name: string;
  doc_no: string | null;
  currency: string;
  item_code: string | null;
  group_name: string | null;
  description: string;
  quantity: number;
  unit: string | null;
  unit_price: number;
  net: number; // the whole line before VAT after its share of the bill discount, in the quote's currency
  used_by: string | null;
  superseded: boolean; // the quote was replaced; only offered to the cost already on it
};
// adding an option to a price comparison: which set, which option, and the sales lines its other options are for
export type CompareTarget = { id: string; name: string; option: number; counted: boolean; central: boolean; lines: string[] };
export type CostProduct = { id: string; name: string; model: string | null; unit: string; current_stock: number; cost_thb: number | null };

const control =
  "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink placeholder:text-[#8793a2] md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";
const label = "text-[13px] font-semibold text-ink md:text-xs";
const field = "flex min-w-0 flex-col gap-1";
const section = "min-w-0 rounded-[14px] border border-line bg-white p-4";
const box = "h-5 w-5 shrink-0 accent-[#2B9ED4]";
const ZERO = BigInt(0);
const baht = (v: bigint) => formatBaht(Number(v) / 100);
const has = (hay: (string | null)[], needle: string) => hay.some((h) => (h ?? "").toLowerCase().includes(needle.trim().toLowerCase()));

// Add costs (one or many supplier lines at once) or edit one. The amounts shown are a preview; the database computes and
// stores them, checks double use, and refuses anything not confirmed.
export function CostForm({
  projectId,
  source,
  costing,
  supplierItems = [],
  products = [],
  existing,
  presetLine,
  compare,
}: {
  projectId: string;
  source: CostSource;
  costing: Costing;
  supplierItems?: SupplierItem[];
  products?: CostProduct[];
  existing?: ProjectCost;
  presetLine?: string;
  compare?: CompareTarget;
}) {
  const router = useRouter();
  const back = compare ? `/projects/${projectId}/costs/compare/${compare.id}` : `/projects/${projectId}?tab=cost`;
  const isSupplier = source === "supplier";
  const isStock = source === "stock";
  const isManual = !isSupplier && !isStock;

  const [picked, setPicked] = useState<Record<string, string>>(existing?.supplier_quote_item_id ? { [existing.supplier_quote_item_id]: String(existing.quantity) } : {}); // item -> quantity used
  const [fx, setFx] = useState<Record<string, { rate: string; date: string }>>(existing && existing.currency !== "THB" ? { [existing.currency]: { rate: String(existing.fx_rate), date: existing.fx_date ?? "" } } : {});
  const [itemSearch, setItemSearch] = useState("");
  const [productId, setProductId] = useState(existing?.product_id ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [quantity, setQuantity] = useState(existing ? String(existing.quantity) : "1");
  const [unit, setUnit] = useState(existing?.unit ?? (source === "labour" ? "คน-วัน" : source === "transport" ? "เที่ยว" : ""));
  const [unitCost, setUnitCost] = useState(existing ? String(existing.unit_cost) : "");
  const [priceVat, setPriceVat] = useState<PriceVat | "">(existing?.price_vat ?? "");
  const [vatRate, setVatRate] = useState(existing && existing.price_vat !== "none" ? String(existing.vat_rate) : "7");
  const [importCost, setImportCost] = useState<ImportCost | "">(existing?.import_cost ?? "");
  const [note, setNote] = useState(existing?.note ?? "");

  const [central, setCentral] = useState(existing ? existing.shares.length === 0 : compare ? compare.central : costing.lines.length === 0);
  const [lines, setLines] = useState<Record<string, string>>(
    existing ? Object.fromEntries(existing.shares.map((s) => [s.line_id, String(s.weight)])) : compare ? Object.fromEntries(compare.lines.map((l) => [l, "1"])) : presetLine && costing.lines.some((l) => l.line_id === presetLine) ? { [presetLine]: "1" } : {}
  ); // sales line -> custom weight
  const [method, setMethod] = useState<Exclude<ShareMethod, "central">>(existing && existing.share_method !== "central" ? existing.share_method : "value");
  const [lineSearch, setLineSearch] = useState("");
  const [confirmed, setConfirmed] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // one id per visit: pressing save again after a dropped connection never adds the costs twice
  const [requestId] = useState(() => crypto.randomUUID());

  const product = products.find((p) => p.id === productId);
  const items = supplierItems.filter((i) => i.id in picked);
  const currencies = Array.from(new Set(items.map((i) => i.currency))).filter((c) => c !== "THB");

  // sales lines on offer: the current ones, plus lines a later revision dropped that this cost still sits on
  const orphans = (existing?.shares ?? []).filter((s) => s.orphan).map((s) => ({ line_id: s.line_id, item_code: s.item_code ?? null, description: s.description ?? "", orphan: true as const }));
  const options = [...orphans, ...costing.lines.map((l) => ({ ...l, orphan: false as const }))];
  const chosen = central ? [] : options.filter((o) => o.line_id in lines);
  const codes = items.flatMap((i) => [i.item_code, i.group_name]);

  // --- live preview (mirrors the database) ---
  const amounts = isSupplier
    ? items.map((i) => supplierNet(i.net, picked[i.id], i.quantity, fx[i.currency]?.rate ?? "", i.currency))
    : [manualNet(quantity, unitCost, priceVat, vatRate)];
  const ready = amounts.length > 0 && amounts.every((a) => a !== null);
  const total = ready ? amounts.reduce<bigint>((s, a) => s + a!, ZERO) : null;
  const weights = chosen.map((o) => ({ line_id: o.line_id, weight: shareWeight(method, chosen.length, o.orphan ? undefined : o, lines[o.line_id]) }));
  const splits = ready ? amounts.map((a) => splitAmount(a!, weights)) : [];
  const shareOf = (id: string) => (splits.length && splits.every(Boolean) ? splits.reduce<bigint>((s, m) => s + (m!.get(id) ?? ZERO), ZERO) : null);
  // an option of a comparison that isn't the chosen one is saved but not counted
  const counts = existing ? existing.counted : !compare || compare.counted;
  const newTotal = total === null ? null : counts ? costing.total_cost - (existing?.amount_thb ?? 0) + Number(total) / 100 : costing.total_cost;

  // the confirmation belongs to exactly what is on screen: any change asks for it again
  const basis = JSON.stringify([costing.cost_revision, picked, fx, productId, quantity, unitCost, priceVat, vatRate, importCost, central, lines, method]);
  const isConfirmed = confirmed === basis;

  function toggleItem(i: SupplierItem) {
    setPicked((p) => {
      if (!(i.id in p)) return { ...p, [i.id]: String(i.quantity) };
      const { [i.id]: _drop, ...rest } = p;
      return rest;
    });
  }
  function toggleLine(id: string) {
    setLines((p) => {
      if (!(id in p)) return { ...p, [id]: "1" };
      const { [id]: _drop, ...rest } = p;
      return rest;
    });
  }
  function chooseProduct(id: string) {
    const p = products.find((x) => x.id === id);
    setProductId(id);
    setDescription(p ? [p.name, p.model].filter(Boolean).join(" ") : "");
    setUnit(p?.unit ?? "");
    setUnitCost(""); // the reference price is never taken over without the admin choosing it
  }

  function validate(): string {
    if (isSupplier) {
      if (!items.length) return "กรุณาเลือกรายการ Supplier อย่างน้อย 1 รายการ";
      for (const c of currencies) {
        if (!(Number(fx[c]?.rate) > 0)) return `กรุณากรอกอัตราแลกเปลี่ยน ${c} เป็นบาท`;
        if (!fx[c]?.date) return `กรุณาเลือกวันที่ของอัตราแลกเปลี่ยน ${c}`;
      }
      const bad = items.findIndex((_, n) => amounts[n] === null);
      if (bad >= 0) return `${items[bad].description.split("\n")[0]}: จำนวนต้องมากกว่า 0 และไม่เกิน ${formatQty(items[bad].quantity)}`;
    } else {
      if (isStock && !productId) return "กรุณาเลือกสินค้า";
      if (!description.trim()) return "กรุณากรอกรายละเอียด";
      if (!unitCost.trim()) return "กรุณากรอกต้นทุนต่อหน่วย";
      if (!priceVat) return "กรุณาระบุว่าราคานี้รวม VAT หรือไม่";
      if (!ready) return "ตรวจจำนวน ราคา และอัตรา VAT ให้เป็นตัวเลขที่ถูกต้อง";
      if (isStock && !/^\d+(\.0*)?$/.test(quantity.trim())) return "จำนวนสินค้าจากสต็อกต้องเป็นจำนวนเต็ม";
    }
    if (!isManual && !importCost) return "กรุณาระบุเรื่องค่านำเข้า";
    if (!central) {
      if (!chosen.length) return "กรุณาเลือกรายการขาย หรือเลือก “ส่วนกลางของโปรเจกต์”";
      if (weights.some((w) => w.weight <= ZERO))
        return method === "custom" ? "สัดส่วนต้องมากกว่า 0 ทุกรายการที่เลือก" : "แบ่งด้วยวิธีนี้ไม่ได้ เพราะมีรายการที่มูลค่าเป็น 0 หรือถูกตัดออกแล้ว ให้เลือกวิธีอื่น";
    }
    if (!isManual && !isConfirmed) return isSupplier ? "ตรวจการจับคู่ แล้วติ๊กยืนยันก่อนบันทึก" : "ตรวจราคาทุน VAT และค่านำเข้า แล้วติ๊กยืนยันก่อนบันทึก";
    return "";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const problem = validate();
    setError(problem);
    if (problem) return;
    setSaving(true);
    const num = (v: string) => v.replace(/,/g, "").trim();
    const common = { note, import_cost: importCost, confirmed: isConfirmed, ...(compare ? { compare_set_id: compare.id, option_no: String(compare.option) } : {}) };
    const costs = isSupplier
      ? items.map((i) => ({
          ...common,
          source_type: source,
          supplier_quote_item_id: i.id,
          quantity: num(picked[i.id]),
          ...(i.currency === "THB" ? {} : { fx_rate: num(fx[i.currency].rate), fx_date: fx[i.currency].date }),
        }))
      : [{ ...common, source_type: source, product_id: productId || null, description, quantity: num(quantity), unit, unit_cost: num(unitCost), price_vat: priceVat, vat_rate: num(vatRate) }];
    const shares = chosen.map((o) => ({ line_id: o.line_id, weight: num(lines[o.line_id]) }));
    const p_method = central ? "central" : method;
    const supabase = createClient();
    const { error: e2 } = existing
      ? await supabase.rpc("update_project_cost", { p_id: existing.id, p_version: existing.version, p_cost: costs[0], p_method, p_shares: shares, p_cost_revision: costing.cost_revision })
      : await supabase.rpc("save_project_costs", { p_project_id: projectId, p_costs: costs, p_method, p_shares: shares, p_request_id: requestId, p_cost_revision: costing.cost_revision });
    if (e2) {
      setSaving(false);
      // someone changed the project's costs meanwhile: load them under what was typed, and have it checked again
      const outdated = !!e2.message?.startsWith("ต้นทุนของโปรเจกต์นี้เปลี่ยนไป");
      setError(outdated ? "ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ ยังไม่ได้บันทึก — โหลดยอดล่าสุดให้แล้ว ตรวจอีกครั้งก่อนกดบันทึก" : friendlyDbError(e2));
      if (outdated) router.refresh();
      return;
    }
    router.push(compare ? back : `${back}&costSaved=1`);
    router.refresh();
  }

  const quotes = Array.from(new Set(supplierItems.map((i) => i.supplier_quote_id)));
  const importField = (
    <div className={field}>
      <label htmlFor="cost-import" className={label}>ค่านำเข้า (ขนส่งระหว่างประเทศ ภาษีนำเข้า) *</label>
      <select id="cost-import" value={importCost} onChange={(e) => setImportCost(e.target.value as ImportCost)} className={control}>
        <option value="">— เลือก —</option>
        {(Object.keys(IMPORT_COST_LABEL) as ImportCost[]).map((k) => (
          <option key={k} value={k}>{IMPORT_COST_LABEL[k]}</option>
        ))}
      </select>
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-4 pb-28 md:pb-0" noValidate>
      {!existing && (
        <nav aria-label="แหล่งต้นทุน" className="flex flex-wrap gap-2">
          {COST_SOURCES.map((s) => (
            <Link
              key={s}
              href={`/projects/${projectId}/costs/new?source=${s}${presetLine ? `&line=${presetLine}` : ""}${compare ? `&set=${compare.id}&option=${compare.option}` : ""}`}
              aria-current={s === source ? "page" : undefined}
              className={`inline-flex min-h-[44px] items-center rounded-[9px] border px-4 text-sm font-semibold md:min-h-9 ${s === source ? "border-brand bg-[#e7f4fc] text-[#1677a9]" : "border-line bg-white text-ink hover:bg-[#f1f7fb]"}`}
            >
              {COST_SOURCE_LABEL[s]}
            </Link>
          ))}
        </nav>
      )}

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <section className={section}>
          <h2 className="mb-3 text-base font-bold text-ink md:text-sm">1. ต้นทุน</h2>

          {isSupplier && supplierItems.length === 0 && (
            <p className="text-sm text-muted">
              ยังไม่มีราคา Supplier ที่ตรวจและบันทึกแล้วในโปรเจกต์นี้ <Link href={`/projects/${projectId}?tab=supplier`} className={linkText}>ไปที่ราคา Supplier</Link>
            </p>
          )}
          {isSupplier && supplierItems.length > 0 && (
            <div className="space-y-3">
              {!existing && supplierItems.length > 8 && (
                <input aria-label="ค้นหารายการ Supplier" value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} placeholder="ค้นหารหัส รายละเอียด หรือ Supplier" className={control} />
              )}
              <div className="max-h-[520px] space-y-3 overflow-y-auto">
                {quotes.map((qid) => {
                  const all = supplierItems.filter((i) => i.supplier_quote_id === qid);
                  const shown = all.filter((i) => i.id in picked || has([i.item_code, i.group_name, i.description, i.supplier_name], itemSearch));
                  if (!shown.length) return null;
                  return (
                    <div key={qid} className="overflow-hidden rounded-[11px] border border-line">
                      <p className="bg-[#f7f9fb] px-3 py-2 text-xs font-semibold text-[#3b4a5c]">{all[0].supplier_name}{all[0].doc_no && ` · ${all[0].doc_no}`}</p>
                      <ul>
                        {shown.map((i) => {
                          const on = i.id in picked;
                          const locked = !existing && !!i.used_by;
                          return (
                            <li key={i.id} className={`border-t border-line px-3 py-2 ${on ? "bg-[#f2faff]" : ""}`} data-testid="supplier-item">
                              <label className={`flex min-h-[44px] items-center gap-3 md:min-h-9 ${locked ? "text-muted" : "cursor-pointer"}`}>
                                {!existing && <input type="checkbox" checked={on} disabled={locked} onChange={() => toggleItem(i)} className={box} />}
                                <span className="min-w-0 flex-1 text-sm">
                                  <span className={`font-semibold ${locked ? "" : "text-ink"}`}>{i.description.split("\n")[0]}</span>
                                  <span className="block text-xs text-muted">
                                    {[i.item_code, i.group_name].filter(Boolean).join(" · ")}
                                    {(i.item_code || i.group_name) && " · "}
                                    {formatQty(i.quantity)} {i.unit ?? ""} × {formatMoney(i.unit_price, i.currency)}
                                  </span>
                                  {i.superseded && <span className="block text-xs font-semibold text-[#8f5c05]">ใบนี้ถูกแทนที่ด้วยราคาใหม่แล้ว</span>}
                                  {locked && <span className="block text-xs font-semibold text-[#8f5c05]">ใช้เป็นต้นทุนแล้ว</span>}
                                </span>
                                <span className="whitespace-nowrap text-right text-sm tabular-nums">{formatMoney(i.net, i.currency)}</span>
                              </label>
                              {on && (
                                <div className="mb-1 ml-8 flex items-center gap-2 text-sm">
                                  <label htmlFor={`use-${i.id}`} className="text-xs font-semibold text-muted">จำนวนที่ใช้</label>
                                  <input id={`use-${i.id}`} inputMode="decimal" value={picked[i.id]} onChange={(e) => setPicked((p) => ({ ...p, [i.id]: e.target.value }))} className={`${control} !w-28 text-right`} />
                                  <span className="text-xs text-muted">จาก {formatQty(i.quantity)}</span>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-muted">มูลค่าขวามือเป็นยอดก่อน VAT หลังหักส่วนลดท้ายบิลของใบนั้น</p>
              {currencies.map((c) => (
                <div key={c} className="grid grid-cols-2 gap-3">
                  <div className={field}>
                    <label htmlFor={`fx-${c}`} className={label}>1 {c} = กี่บาท *</label>
                    <input id={`fx-${c}`} inputMode="decimal" value={fx[c]?.rate ?? ""} onChange={(e) => setFx((f) => ({ ...f, [c]: { date: f[c]?.date ?? "", rate: e.target.value } }))} className={control} />
                  </div>
                  <div className={field}>
                    <label htmlFor={`fxd-${c}`} className={label}>อัตราของวันที่ *</label>
                    <input id={`fxd-${c}`} type="date" value={fx[c]?.date ?? ""} onChange={(e) => setFx((f) => ({ ...f, [c]: { rate: f[c]?.rate ?? "", date: e.target.value } }))} className={control} />
                  </div>
                </div>
              ))}
              {importField}
            </div>
          )}

          {!isSupplier && (
            <div className="grid grid-cols-2 gap-3">
              {isStock && (
                <div className={`${field} col-span-2`}>
                  <label htmlFor="cost-product" className={label}>สินค้า *</label>
                  <select id="cost-product" value={productId} disabled={!!existing} onChange={(e) => chooseProduct(e.target.value)} className={`${control} disabled:bg-[#f7f9fb] disabled:text-muted`}>
                    <option value="">— เลือกสินค้า —</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>{[p.name, p.model].filter(Boolean).join(" · ")}</option>
                    ))}
                  </select>
                  {product && (
                    <div className="mt-1 rounded-[9px] border border-line bg-[#f7f9fb] px-3 py-2 text-sm text-[#3b4a5c]" data-testid="stock-reference">
                      <p>
                        ราคาทุนอ้างอิง <strong className="text-ink">{product.cost_thb === null ? "ไม่มีข้อมูล" : formatBaht(product.cost_thb)}</strong> · คงเหลือ {formatQty(product.current_stock)} {product.unit}
                        {product.cost_thb !== null && (
                          <button type="button" onClick={() => setUnitCost(String(product.cost_thb))} className={`${linkText} ml-2 min-h-[44px] md:min-h-0`}>ใช้ราคานี้</button>
                        )}
                      </p>
                      <p className="mt-0.5 text-xs text-muted">ราคาอ้างอิงในระบบมีทั้งแบบรวมและไม่รวม VAT/ค่านำเข้า ตรวจกับเอกสารก่อนใช้ · การบันทึกนี้ไม่แก้ข้อมูลสินค้าและไม่ตัดสต็อก</p>
                    </div>
                  )}
                </div>
              )}
              <div className={`${field} col-span-2`}>
                <label htmlFor="cost-desc" className={label}>รายละเอียด *</label>
                <input id="cost-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} placeholder={source === "labour" ? "เช่น ทีมติดตั้ง" : source === "transport" ? "เช่น รถ 6 ล้อ" : ""} className={control} />
              </div>
              <div className={field}>
                <label htmlFor="cost-qty" className={label}>จำนวน *</label>
                <input id="cost-qty" inputMode={isStock ? "numeric" : "decimal"} value={quantity} onChange={(e) => setQuantity(e.target.value)} className={control} />
              </div>
              <div className={field}>
                <label htmlFor="cost-unit" className={label}>หน่วย</label>
                <input id="cost-unit" value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={40} className={control} />
              </div>
              <div className={`${field} col-span-2 sm:col-span-1`}>
                <label htmlFor="cost-price" className={label}>ต้นทุนต่อหน่วย (บาท) *</label>
                <input id="cost-price" inputMode="decimal" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} className={control} />
              </div>
              <div className={`${field} col-span-2 sm:col-span-1`}>
                <label htmlFor="cost-vat" className={label}>ราคานี้รวม VAT หรือไม่ *</label>
                <div className="flex gap-2">
                  <select id="cost-vat" value={priceVat} onChange={(e) => setPriceVat(e.target.value as PriceVat)} className={control}>
                    <option value="">— เลือก —</option>
                    {(Object.keys(PRICE_VAT_LABEL) as PriceVat[]).map((k) => (
                      <option key={k} value={k}>{PRICE_VAT_LABEL[k]}</option>
                    ))}
                  </select>
                  {priceVat === "included" && <input aria-label="อัตรา VAT (%)" inputMode="decimal" value={vatRate} onChange={(e) => setVatRate(e.target.value)} className={`${control} !w-16 shrink-0 text-right`} />}
                </div>
              </div>
              {isStock && <div className="col-span-2">{importField}</div>}
            </div>
          )}
          <div className={`${field} mt-3`}>
            <label htmlFor="cost-note" className={label}>หมายเหตุ</label>
            <input id="cost-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={control} />
          </div>
        </section>

        <section className={section}>
          <h2 className="mb-3 text-base font-bold text-ink md:text-sm">2. ใช้กับรายการขายใด</h2>
          <div role="radiogroup" aria-label="ใช้กับ" className="mb-3 flex flex-wrap gap-x-5">
            {([[false, "เลือกรายการขาย"], [true, "ส่วนกลางของโปรเจกต์"]] as const).map(([v, t]) => (
              <label key={t} className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-semibold text-ink md:min-h-9">
                <input type="radio" name="central" checked={central === v} onChange={() => setCentral(v)} className={box} /> {t}
              </label>
            ))}
          </div>
          {central && <p className="text-sm text-muted">นับในต้นทุนรวมของโปรเจกต์ แต่ไม่แบ่งลงรายการขาย เช่น ค่าขนส่งทั้งงาน</p>}
          {!central && options.length === 0 && <p className="text-sm text-muted">ยังไม่มีใบเสนอราคาที่ลูกค้ายืนยัน ตอนนี้เพิ่มได้เฉพาะต้นทุนส่วนกลาง</p>}
          {!central && options.length > 0 && (
            <>
              {options.length > 8 && <input aria-label="ค้นหารายการขาย" value={lineSearch} onChange={(e) => setLineSearch(e.target.value)} placeholder="ค้นหารหัสหรือรายละเอียด" className={`${control} mb-3`} />}
              <ul className="max-h-[520px] overflow-y-auto rounded-[11px] border border-line">
                {options
                  .filter((o) => o.line_id in lines || has([o.item_code, o.description], lineSearch))
                  .map((o) => {
                    const on = o.line_id in lines;
                    const hint = !o.orphan && isSupplier && codes.some((c) => codesLookAlike(c, o.item_code));
                    return (
                      <li key={o.line_id} className={`border-t border-line px-3 py-2 first:border-t-0 ${on ? "bg-[#f2faff]" : ""}`} data-testid="line-option">
                        <label className="flex min-h-[44px] cursor-pointer items-center gap-3 md:min-h-9">
                          <input type="checkbox" checked={on} onChange={() => toggleLine(o.line_id)} className={box} />
                          <span className="min-w-0 flex-1 text-sm">
                            <span className="font-semibold text-ink">{o.description.split("\n")[0]}</span>
                            <span className="block text-xs text-muted">
                              {o.item_code && <span className="font-mono">{o.item_code} · </span>}
                              {o.orphan ? "ถูกตัดออกจากฉบับปัจจุบัน" : `${formatQty(o.quantity)} ${o.unit ?? ""} · ขาย ${formatBaht(o.revenue)}${o.cost_count ? ` · ต้นทุนเดิม ${formatBaht(o.cost)}` : ""}`}
                            </span>
                          </span>
                          {hint && <StatusPill tone="info">รหัสใกล้เคียง</StatusPill>}
                        </label>
                        {on && method === "custom" && chosen.length > 1 && (
                          <div className="mb-1 ml-8 flex items-center gap-2">
                            <label htmlFor={`w-${o.line_id}`} className="text-xs font-semibold text-muted">สัดส่วน</label>
                            <input id={`w-${o.line_id}`} inputMode="decimal" value={lines[o.line_id]} onChange={(e) => setLines((p) => ({ ...p, [o.line_id]: e.target.value }))} className={`${control} !w-28 text-right`} />
                          </div>
                        )}
                      </li>
                    );
                  })}
              </ul>
              {isSupplier && <p className="mt-2 text-xs text-muted">&ldquo;รหัสใกล้เคียง&rdquo; เป็นเพียงคำแนะนำ รหัสต่างกันก็เลือกจับคู่ได้</p>}
              {chosen.length > 1 && (
                <div className={`${field} mt-3`}>
                  <label htmlFor="cost-method" className={label}>แบ่งต้นทุนอย่างไร</label>
                  <select id="cost-method" value={method} onChange={(e) => setMethod(e.target.value as typeof method)} className={control}>
                    {(Object.keys(SHARE_METHOD_LABEL) as (typeof method)[]).map((m) => (
                      <option key={m} value={m}>{SHARE_METHOD_LABEL[m]}</option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <section className={section} data-testid="cost-preview">
        <h2 className="mb-2 text-base font-bold text-ink md:text-sm">3. ตรวจก่อนบันทึก</h2>
        {total === null ? (
          <p className="text-sm text-muted">กรอกต้นทุนให้ครบ แล้วระบบจะแสดงยอดที่จะบันทึก</p>
        ) : (
          <div className="grid gap-4 text-sm md:grid-cols-2">
            <div className="min-w-0">
              {isSupplier && (
                <>
                  <p className="text-xs font-semibold text-muted">จาก Supplier</p>
                  <ul className="mb-2 mt-1 space-y-0.5 text-ink">
                    {items.map((i) => <li key={i.id}>{i.item_code || i.group_name ? <span className="font-mono text-xs">{i.item_code || i.group_name} · </span> : null}{i.description.split("\n")[0]} × {picked[i.id]}</li>)}
                  </ul>
                </>
              )}
              <p className="text-xs font-semibold text-muted">ใช้กับ</p>
              <ul className="mt-1 divide-y divide-line">
                {central && <li className="flex justify-between gap-3 py-1.5"><span>ส่วนกลางของโปรเจกต์</span><span className="tabular-nums">{baht(total)}</span></li>}
                {chosen.map((o) => {
                  const s = shareOf(o.line_id);
                  return <li key={o.line_id} className="flex justify-between gap-3 py-1.5"><span className="min-w-0">{lineName(o)}</span><span className="whitespace-nowrap tabular-nums">{s === null ? "—" : baht(s)}</span></li>;
                })}
                {!central && !chosen.length && <li className="py-1.5 text-muted">ยังไม่ได้เลือก</li>}
              </ul>
            </div>
            <dl className="space-y-1.5">
              {!counts && <p className="text-[#8f5c05]" data-testid="not-counted">บันทึกเป็นทางเลือกเพื่อเทียบราคา ยังไม่นับในต้นทุนรวม</p>}
              <div className="flex justify-between gap-4 font-bold text-ink"><dt>ต้นทุนก่อน VAT</dt><dd className="tabular-nums" data-testid="preview-total">{baht(total)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted">ต้นทุนรวมหลังบันทึก</dt><dd className="tabular-nums">{formatBaht(newTotal)}</dd></div>
              {costing.revenue !== null && <div className="flex justify-between gap-4"><dt className="text-muted">กำไรประมาณการหลังบันทึก</dt><dd className="tabular-nums">{formatBaht(costing.revenue - newTotal!)}</dd></div>}
            </dl>
          </div>
        )}
        {!isManual && (
          <label className="mt-3 flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
            <input type="checkbox" checked={isConfirmed} onChange={(e) => setConfirmed(e.target.checked ? basis : "")} className={box} />
            {isSupplier ? "ตรวจแล้วว่ารายการ Supplier ตรงกับรายการขายที่เลือก" : "ยืนยันราคาทุน VAT และค่านำเข้าของรายการนี้"}
          </label>
        )}
      </section>

      {error && <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>}

      <div className="fixed bottom-above-nav left-0 right-0 z-30 flex gap-2 border-t border-line bg-white p-3 md:static md:justify-end md:border-0 md:bg-transparent md:p-0">
        <Link href={back} className={`${btnSecondary} hidden md:inline-flex`}>ยกเลิก</Link>
        <button
          type="submit"
          disabled={saving}
          aria-busy={saving}
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[9px] border border-brand bg-brand px-6 text-base font-semibold text-white hover:bg-[#1676a8] disabled:cursor-not-allowed disabled:opacity-60 md:min-h-10 md:w-auto md:px-5 md:text-sm"
        >
          {saving ? "กำลังบันทึก…" : `บันทึกต้นทุน${isSupplier && items.length > 1 ? ` ${items.length} รายการ` : ""}`}
        </button>
      </div>
    </form>
  );
}
