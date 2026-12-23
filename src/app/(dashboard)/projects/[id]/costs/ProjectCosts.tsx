"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import { formatBaht, formatQty } from "@/lib/quotations";
import { formatMoney } from "@/lib/supplierQuotes";
import { COST_SOURCE_LABEL, LINE_STATUS, compareOptions, lineName, type Costing, type CostWarning, type ProjectCost, type SalesLine } from "@/lib/costing";
import { EmptyState, Panel, StatCard, StatusPill, btnPrimary, btnSecondary, linkText } from "../../ui";

const LINE_COLS = "md:grid-cols-[minmax(0,2.2fr)_120px_120px_120px_minmax(150px,1fr)]";
const COST_COLS = "md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_120px_minmax(0,1.3fr)_100px]";
const control =
  "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";
const smallLink = "inline-flex min-h-[44px] items-center text-sm font-semibold text-[#1676a8] hover:underline md:min-h-8";

// Estimated cost and profit of a project (admin only). Every number comes from get_project_costing; this only shows it.
export function ProjectCosts({ projectId, costing: c, recordedSupplierQuotes, saved }: { projectId: string; costing: Costing; recordedSupplierQuotes: number; saved: boolean }) {
  const router = useRouter();
  const [view, setView] = useState<"line" | "cost">("line");
  const [asking, setAsking] = useState<{ kind: "check" | "remove"; id: string } | null>(null); // a reason is being typed for this row
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = `/projects/${projectId}/costs`;
  const lineOf = new Map(c.lines.map((l) => [l.line_id, l]));
  const costOf = new Map(c.costs.map((x) => [x.id, x]));
  // no cost counted yet: showing the whole value as "profit" would mislead (unless every line was confirmed as having none)
  const noCost = !c.is_complete && !c.costs.some((x) => x.counted);
  const manySets = new Set(c.lines.map((l) => l.series_id)).size > 1;

  async function run(fn: string, args: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    const { error: e } = await createClient().rpc(fn, args);
    setBusy(false);
    if (e) return setError(friendlyDbError(e));
    setAsking(null);
    setReason("");
    router.refresh();
  }
  const setCheck = (l: SalesLine, complete: boolean, why: string | null = null) =>
    run("set_cost_line_check", { p_project_id: projectId, p_line_id: l.line_id, p_quotation_id: l.quotation_id, p_cost_revision: c.cost_revision, p_complete: complete, p_reason: why });
  function ask(kind: "check" | "remove", id: string) {
    setAsking({ kind, id });
    setReason("");
    setError("");
  }

  const reasonForm = (label: string, button: string, submit: () => void) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!reason.trim()) return setError("กรุณาระบุเหตุผล");
        submit();
      }}
      className="mt-2 rounded-[10px] border border-line bg-[#f7f9fb] p-3 md:col-span-full"
      noValidate
    >
      <label htmlFor="cost-reason" className="text-[13px] font-semibold text-ink md:text-xs">{label}</label>
      <input id="cost-reason" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className={`${control} mt-1`} />
      {error && <p role="alert" className="mt-1 text-sm text-[#b2433d]">{error}</p>}
      <div className="mt-2 flex gap-2">
        <button type="submit" disabled={busy} className={btnPrimary}>{button}</button>
        <button type="button" onClick={() => { setAsking(null); setError(""); }} className={btnSecondary}>ไม่ใช่ตอนนี้</button>
      </div>
    </form>
  );

  return (
    <div className="space-y-4">
      {saved && (
        <p role="status" className="rounded-[10px] border border-[#bfe6d2] bg-[#e5f6ed] px-4 py-3 text-sm text-[#105f41]">
          ✓ บันทึกต้นทุนแล้ว — เมื่อใส่ต้นทุนของรายการขายครบ กด &ldquo;ต้นทุนครบแล้ว&rdquo; ที่รายการนั้น
        </p>
      )}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3" data-testid="cost-cards">
        <StatCard label="มูลค่างาน" value={c.revenue === null ? "—" : formatBaht(c.revenue)} detail="ก่อน VAT หลังส่วนลด" accent />
        <StatCard label="ต้นทุนประมาณการ" value={formatBaht(c.total_cost)} detail={`${c.costs.filter((x) => x.counted).length} รายการ · ก่อน VAT`} />
        <StatCard
          label="กำไรประมาณการ"
          value={c.profit === null || noCost ? "—" : formatBaht(c.profit)}
          detail={c.profit === null ? "รอใบเสนอราคาที่ยืนยัน" : noCost ? (c.costs.length > 0 ? "แสดงเมื่อเลือกราคาแล้ว" : "แสดงเมื่อมีต้นทุนรายการแรก") : `${c.profit_pct === null ? "" : `${c.profit_pct}% ของมูลค่างาน · `}${c.is_complete ? "ต้นทุนครบแล้ว" : "ยังไม่ครบ"}`}
        />
        <StatCard label="ต้นทุนครบแล้ว" value={`${c.complete_count}/${c.line_count} รายการ`} detail={c.is_complete ? "พร้อมใช้ตัดสินใจ" : "นับเฉพาะรายการที่ยืนยันแล้ว"} />
      </div>
      {!c.is_complete && c.profit !== null && !noCost && (
        <p className="rounded-[10px] border border-[#f1d9a6] bg-[#fff8e8] px-4 py-3 text-sm text-[#6b4a07]" data-testid="incomplete">
          <span className="font-semibold">ต้นทุนยังไม่ครบ</span> — กำไรที่แสดงอาจลดลงเมื่อใส่ต้นทุนที่เหลือ
        </p>
      )}

      {c.warnings.length > 0 && (
        <section className="rounded-[14px] border border-[#f1d9a6] bg-[#fffbf0] p-4 sm:p-5" data-testid="cost-warnings">
          <h2 className="text-base font-bold text-ink">ต้องตรวจ {c.warnings.length} เรื่อง</h2>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[#3b4a5c]">
            {c.warnings.map((w, i) => (
              <li key={i}>
                {warningText(w, lineOf, costOf)}
                {w.cost_id && <> <Link href={`${base}/${w.cost_id}/edit`} className={linkText}>เปิดต้นทุน</Link></>}
                {w.set_id && <> <Link href={`${base}/compare/${w.set_id}`} className={linkText}>เลือกราคา</Link></>}
                {w.code === "multi_supplier" && <> <Link href={`${base}/compare/new?line=${w.line_id}`} className={linkText}>เทียบราคา</Link></>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {error && !asking && <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>}

      {c.sets.length > 0 && (
        <section className="rounded-[14px] border border-line bg-white p-4 sm:p-5" data-testid="cost-sets">
          <h2 className="text-base font-bold text-ink">เทียบราคา {c.sets.length} ชุด</h2>
          <ul className="mt-1 divide-y divide-line">
            {c.sets.map((s) => {
              const options = compareOptions(s, c.costs);
              const chosen = options.find((o) => o.no === s.chosen_option);
              return (
                <li key={s.id}>
                  <Link href={`${base}/compare/${s.id}`} className="flex min-h-[48px] flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm hover:bg-[#f0f8fc]">
                    <span className="min-w-0"><span className="font-semibold text-ink">{s.name}</span> <span className="text-muted">· {options.length} ทาง</span></span>
                    {chosen ? <span className="text-ink">ใช้ {chosen.name} <span className="tabular-nums">{formatBaht(chosen.total)}</span></span> : <StatusPill tone="warning">รอเลือกราคา</StatusPill>}
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <Panel>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div role="group" aria-label="มุมมอง" className="flex overflow-hidden rounded-[9px] border border-line">
            {([["line", "ตามรายการขาย"], ["cost", "ตามต้นทุน"]] as const).map(([k, t]) => (
              <button
                key={k}
                type="button"
                aria-pressed={view === k}
                onClick={() => setView(k)}
                className={`min-h-[44px] flex-1 whitespace-nowrap px-4 text-sm md:min-h-9 ${view === k ? "bg-[#e7f4fc] font-bold text-[#1677a9]" : "bg-white text-muted hover:text-ink"}`}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {c.costs.length > 0 && <Link href={`${base}/compare/new`} className={btnSecondary}>เทียบราคา</Link>}
            <Link href={`${base}/new`} className={btnPrimary}>+ เพิ่มต้นทุน</Link>
          </div>
        </div>

        {view === "line" &&
          (c.lines.length === 0 ? (
            <EmptyState>
              <p>ยังไม่มีใบเสนอราคาที่ลูกค้ายืนยัน จึงยังจับคู่ต้นทุนกับรายการขายไม่ได้</p>
              <Link href={`/projects/${projectId}?tab=quotes`} className={`${linkText} mt-2 inline-block`}>ไปที่ใบเสนอราคา</Link>
            </EmptyState>
          ) : (
            <div className="overflow-hidden rounded-[11px] border border-line">
              <Head cols={LINE_COLS} right={[1, 2, 3]} cells={["รายการขาย", "มูลค่าขาย", "ต้นทุน", "กำไร*", "สถานะ"]} />
              <ul>
                {c.lines.map((l, i) => (
                  <li key={l.line_id} className="border-t border-line first:border-t-0 md:first:border-t" data-testid="sales-line">
                    {manySets && l.series_id !== c.lines[i - 1]?.series_id && (
                      <p className="bg-[#f7f9fb] px-4 py-1.5 text-xs font-semibold text-muted">{l.series_name} · {l.doc_no} Rev.{l.revision_no}</p>
                    )}
                    <div className={`grid grid-cols-3 gap-x-3 gap-y-2 px-4 py-3 md:items-center md:gap-4 ${LINE_COLS}`}>
                      <div className="col-span-3 min-w-0 md:col-span-1">
                        <p className="font-semibold text-ink">{l.description.split("\n")[0]}</p>
                        <p className="text-xs text-muted">{l.item_code && <span className="font-mono">{l.item_code} · </span>}{formatQty(l.quantity)} {l.unit ?? ""}</p>
                      </div>
                      <Num label="มูลค่าขาย">{formatBaht(l.revenue)}</Num>
                      <Num label="ต้นทุน">{l.cost_count ? formatBaht(l.cost) : "—"}</Num>
                      <Num label="กำไร*" negative={l.profit < 0}>{l.cost_count || l.status === "complete" ? formatBaht(l.profit) : "—"}</Num>
                      <div className="col-span-3 flex flex-wrap items-center gap-x-3 md:col-span-1 md:flex-col md:items-start">
                        {l.undecided ? <StatusPill tone="warning">รอเลือกราคา</StatusPill> : <StatusPill tone={LINE_STATUS[l.status].tone}>{LINE_STATUS[l.status].label}</StatusPill>}
                        {l.status === "stale" && !l.undecided && (
                          <span className="text-xs text-[#8f5c05]">
                            {Number(l.old_quantity) !== Number(l.quantity)
                              ? `จำนวน ${formatQty(l.old_quantity ?? 0)} → ${formatQty(l.quantity)}`
                              : Number(l.old_line_total) !== Number(l.line_total)
                                ? `ราคา ${formatBaht(l.old_line_total)} → ${formatBaht(l.line_total)}`
                                : l.cost_changed
                                  ? "ต้นทุนเปลี่ยนหลังยืนยัน"
                                  : "รายละเอียดเปลี่ยน"}
                          </span>
                        )}
                        {l.status === "complete" && l.no_cost_reason && <span className="text-xs text-muted">ไม่มีต้นทุน: {l.no_cost_reason}</span>}
                      </div>
                      <div className="col-span-3 flex flex-wrap items-center gap-x-4 md:col-span-full">
                        <Link href={`${base}/new?line=${l.line_id}`} className={smallLink} aria-label={`เพิ่มต้นทุนให้ ${lineName(l)}`}>+ เพิ่มต้นทุน</Link>
                        {l.undecided ? null : l.status === "complete" ? (
                          <button type="button" disabled={busy} onClick={() => setCheck(l, false)} className={smallLink}>ยังไม่ครบ</button>
                        ) : l.cost_count > 0 ? (
                          <button type="button" disabled={busy} onClick={() => setCheck(l, true)} className={smallLink} aria-label={`ต้นทุนครบแล้ว ${lineName(l)}`}>
                            {l.status === "stale" ? "ทวนแล้ว ต้นทุนครบ" : "✓ ต้นทุนครบแล้ว"}
                          </button>
                        ) : (
                          <button type="button" onClick={() => ask("check", l.line_id)} className={smallLink} aria-label={`ไม่มีต้นทุน ${lineName(l)}`}>ไม่มีต้นทุน</button>
                        )}
                        {l.cost_count > 0 && (
                          <details className="text-sm open:basis-full">
                            <summary className={`${smallLink} cursor-pointer`}>ดูต้นทุน {l.cost_count} รายการ</summary>
                            <ul className="mb-1 divide-y divide-line rounded-[9px] bg-[#f7f9fb] px-3">
                              {c.costs.filter((x) => x.counted).flatMap((x) => {
                                const s = x.shares.find((y) => y.line_id === l.line_id);
                                return s
                                  ? [
                                      <li key={x.id} className="flex items-center justify-between gap-3 py-2">
                                        <Link href={`${base}/${x.id}/edit`} className="min-w-0 text-ink hover:underline">
                                          {COST_SOURCE_LABEL[x.source_type]} · {x.description.split("\n")[0]}
                                          {x.shares.length > 1 && <span className="text-muted"> (ส่วนแบ่งจาก {formatBaht(x.amount_thb)})</span>}
                                        </Link>
                                        <span className="whitespace-nowrap tabular-nums">{formatBaht(s.amount_thb)}</span>
                                      </li>,
                                    ]
                                  : [];
                              })}
                            </ul>
                          </details>
                        )}
                      </div>
                      {asking?.kind === "check" && asking.id === l.line_id && (
                        <div className="col-span-3 md:col-span-full">
                          {reasonForm("เพราะอะไรรายการนี้ไม่มีต้นทุน *", "ยืนยันว่าไม่มีต้นทุน", () => setCheck(l, true, reason.trim()))}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              <dl className="space-y-1.5 border-t border-line bg-[#f7f9fb] px-4 py-3 text-sm">
                {c.central_cost > 0 && <Total label="ค่าใช้จ่ายส่วนกลางของโปรเจกต์" value={formatBaht(c.central_cost)} />}
                {c.central_pending && (
                  <div className="flex flex-wrap items-center justify-between gap-x-4" data-testid="central-pending">
                    <dt className="text-[#8f5c05]">ส่วนกลางเปลี่ยน ยังไม่ยืนยันว่าครบ</dt>
                    <dd>
                      <button type="button" disabled={busy} onClick={() => run("confirm_central_costs", { p_project_id: projectId, p_cost_revision: c.cost_revision })} className={smallLink}>✓ ส่วนกลางครบแล้ว</button>
                    </dd>
                  </div>
                )}
                {c.orphan_cost > 0 && <Total label="ต้นทุนค้างจากรายการขายที่ถูกตัดออก (ยังนับรวม)" value={formatBaht(c.orphan_cost)} warn />}
                <Total label="ต้นทุนรวม" value={formatBaht(c.total_cost)} strong />
              </dl>
            </div>
          ))}
        {view === "line" && c.lines.length > 0 && <p className="mt-2 text-xs text-muted">* กำไรรายบรรทัดยังไม่หักค่าใช้จ่ายส่วนกลาง</p>}

        {view === "cost" &&
          (c.costs.length === 0 ? (
            <EmptyState>
              <p>ยังไม่มีต้นทุน{recordedSupplierQuotes > 0 && ` — มีราคา Supplier ที่บันทึกแล้ว ${recordedSupplierQuotes} ใบ เลือกมาใช้ได้เลย`}</p>
              <Link href={`${base}/new`} className={`${linkText} mt-2 inline-block`}>+ เพิ่มต้นทุน</Link>
            </EmptyState>
          ) : (
            <div className="overflow-hidden rounded-[11px] border border-line">
              <Head cols={COST_COLS} right={[1, 2]} cells={["ต้นทุน", "จำนวน × ราคา", "ก่อน VAT", "ใช้กับ", ""]} />
              <ul>
                {c.costs.map((x) => (
                  <li key={x.id} className={`flex flex-col gap-1.5 border-t border-line px-4 py-3 first:border-t-0 md:grid md:items-center md:gap-4 md:first:border-t ${COST_COLS}`} data-testid="cost-row">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">
                        <span className="mr-1.5 rounded-md bg-[#eef2f6] px-1.5 py-0.5 text-xs text-[#3b4a5c]">{COST_SOURCE_LABEL[x.source_type]}</span>
                        {x.description.split("\n")[0]}
                      </p>
                      <p className="mt-0.5 text-xs text-muted">{costSub(x)}</p>
                      {x.compare_set_id && (
                        <p className="mt-0.5 text-xs">
                          <Link href={`${base}/compare/${x.compare_set_id}`} className="font-semibold text-[#1676a8] hover:underline">เทียบราคา ทาง {x.option_no}</Link>
                          {!x.counted && <span className="font-semibold text-[#8f5c05]"> · ไม่นับในต้นทุนรวม</span>}
                        </p>
                      )}
                    </div>
                    <p className="text-sm tabular-nums text-ink md:text-right">
                      {formatQty(x.quantity)} {x.unit ?? ""} × {formatMoney(x.unit_cost, x.currency)}
                      {x.currency !== "THB" && <span className="block text-xs text-muted">อัตรา {Number(x.fx_rate)}</span>}
                    </p>
                    <p className={`font-semibold tabular-nums md:text-right ${x.counted ? "text-ink" : "text-muted"}`}>{formatBaht(x.amount_thb)}</p>
                    <p className="text-sm text-ink">
                      <span className="text-muted md:hidden">ใช้กับ </span>
                      {x.shares.length === 0
                        ? "ส่วนกลาง"
                        : x.shares.map((s, i) => {
                            const l = lineOf.get(s.line_id);
                            return (
                              <span key={s.line_id} className={s.orphan ? "text-[#b2433d]" : ""}>
                                {i > 0 && ", "}
                                {l ? l.item_code || lineName(l) : `${s.item_code || s.description?.split("\n")[0]} (ถูกตัดออก)`}
                              </span>
                            );
                          })}
                    </p>
                    <div className="flex gap-4 md:gap-3">
                      <Link href={`${base}/${x.id}/edit`} className={smallLink} aria-label={`แก้ไข ${x.description}`}>แก้ไข</Link>
                      <button type="button" onClick={() => ask("remove", x.id)} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-[#b2433d] hover:underline md:min-h-8" aria-label={`นำออก ${x.description}`}>
                        นำออก
                      </button>
                    </div>
                    {asking?.kind === "remove" && asking.id === x.id &&
                      reasonForm("เหตุผลที่นำต้นทุนนี้ออก * (ประวัติยังเก็บไว้)", "นำออก", () => run("remove_project_cost", { p_id: x.id, p_reason: reason.trim(), p_cost_revision: c.cost_revision }))}
                  </li>
                ))}
              </ul>
              <dl className="border-t border-line bg-[#f7f9fb] px-4 py-3 text-sm"><Total label="ต้นทุนรวม" value={formatBaht(c.total_cost)} strong /></dl>
            </div>
          ))}
      </Panel>
    </div>
  );
}

function costSub(x: ProjectCost): string {
  const parts =
    x.source_type === "supplier"
      ? [`${x.supplier_name}${x.supplier_doc_no ? ` · ${x.supplier_doc_no}` : ""}`, x.supplier_item_code || x.supplier_group || ""]
      : x.source_type === "stock"
        ? [x.product_model ?? "", x.ref_unit_cost === null ? "ไม่มีราคาทุนอ้างอิง" : `ราคาทุนอ้างอิง ${formatBaht(x.ref_unit_cost)}`]
        : [];
  if (x.price_vat === "included") parts.push(`ราคารวม VAT ${Number(x.vat_rate)}%`);
  if (x.import_cost === "missing") parts.push("ยังไม่รวมค่านำเข้า");
  if (x.import_cost === "included") parts.push("รวมค่านำเข้า");
  if (x.note) parts.push(x.note);
  return parts.filter(Boolean).join(" · ");
}

function warningText(w: CostWarning, lines: Map<string, SalesLine>, costs: Map<string, ProjectCost>): string {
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

function Head({ cols, cells, right }: { cols: string; cells: string[]; right: number[] }) {
  return (
    <div className={`hidden bg-[#f7f9fb] px-4 py-2.5 text-xs font-semibold text-muted md:grid md:gap-4 ${cols}`}>
      {cells.map((h, i) => (
        <span key={i} className={right.includes(i) ? "text-right" : ""}>{h}</span>
      ))}
    </div>
  );
}
function Num({ label, children, negative = false }: { label: string; children: React.ReactNode; negative?: boolean }) {
  return (
    <p className={`text-sm tabular-nums md:text-right ${negative ? "font-semibold text-[#b2433d]" : "text-ink"}`}>
      <span className="block text-xs font-normal text-muted md:hidden">{label}</span>
      {children}
    </p>
  );
}
function Total({ label, value, strong = false, warn = false }: { label: string; value: string; strong?: boolean; warn?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "font-bold text-ink" : warn ? "text-[#b2433d]" : "text-[#3b4a5c]"}`}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
