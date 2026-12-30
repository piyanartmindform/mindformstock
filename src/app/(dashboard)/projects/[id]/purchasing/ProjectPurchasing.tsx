"use client";

import { useState } from "react";
import Link from "next/link";
import { formatBaht, formatQty } from "@/lib/quotations";
import { formatMoney } from "@/lib/supplierQuotes";
import { formatProjectDate } from "@/lib/projects";
import { COST_SOURCE_LABEL } from "@/lib/costing";
import { PO_STATUS_LABEL, PO_STATUS_TONE, firstLine, poName, type PlanCost, type Purchasing } from "@/lib/purchasing";
import { EmptyState, Panel, StatCard, StatusPill, btnPrimary, linkText, type Tone } from "../../ui";

const COST_COLS = "lg:grid-cols-[minmax(0,2fr)_150px_120px_120px_130px_90px]";
const PO_COLS = "lg:grid-cols-[150px_minmax(0,1.6fr)_110px_150px_130px]";

function progress(c: PlanCost): { text: string; tone: Tone } {
  if (Number(c.over) > 0) return { text: `เกินแผน ${formatQty(c.over)}`, tone: "warning" };
  if (Number(c.used) === 0) return { text: "ยังไม่สั่งซื้อ", tone: "gray" };
  return Number(c.left_quantity) > 0 ? { text: "สั่งบางส่วน", tone: "info" } : { text: "สั่งครบ", tone: "success" };
}

// What was planned, what was ordered and what is still to buy (admin only). Every number comes from get_project_purchasing.
export function ProjectPurchasing({ projectId, data: d }: { projectId: string; data: Purchasing }) {
  const [view, setView] = useState<"cost" | "po">("cost");
  const base = `/projects/${projectId}/purchasing`;
  const issued = d.orders.filter((o) => o.status === "issued").length;
  const drafts = d.orders.filter((o) => o.status === "draft");
  const over = d.costs.filter((c) => Number(c.over) > 0);
  const checks = drafts.length + over.length + (d.undecided ? 1 : 0) + (issued && !d.budget ? 1 : 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3" data-testid="purchasing-cards">
        <StatCard label="ต้นทุนตามแผน" value={formatBaht(d.plan_thb)} detail={d.budget ? `งบที่ยืนยัน ฉบับ ${d.budget.version}: ${formatBaht(d.budget.total_cost)}` : "ยังไม่ได้ยืนยันงบ"} />
        <StatCard label="สั่งซื้อแล้ว" value={formatBaht(d.committed_thb)} detail={`${issued} ใบ · ก่อน VAT`} accent />
        <StatCard label="ยังไม่ได้สั่งซื้อ" value={formatBaht(d.remaining_thb)} detail="ตามราคาในแผน" />
        <StatCard label="สั่งนอกแผน" value={formatBaht(d.outside_thb)} detail="รวมอยู่ในสั่งซื้อแล้ว" />
      </div>

      {checks > 0 && (
        <section className="rounded-[14px] border border-[#f1d9a6] bg-[#fffbf0] p-4 sm:p-5" data-testid="purchasing-checks">
          <h2 className="text-base font-bold text-ink">ต้องตรวจ {checks} เรื่อง</h2>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[#3b4a5c]">
            {drafts.map((o) => (
              <li key={o.id}>ใบสั่งซื้อของ {o.supplier.name} ยังเป็นฉบับร่าง ยังไม่นับเป็นสั่งซื้อ <Link href={`${base}/${o.id}`} className={linkText}>เปิดฉบับร่าง</Link></li>
            ))}
            {over.map((c) => <li key={c.id}>{firstLine(c.description)} — สั่งเกินแผน {formatQty(c.over)} {c.unit ?? ""}</li>)}
            {d.undecided > 0 && <li>มีชุดเทียบราคา {d.undecided} ชุดที่ยังไม่ได้เลือก จึงยังสั่งซื้อไม่ได้ <Link href={`/projects/${projectId}?tab=cost`} className={linkText}>ไปเลือกราคา</Link></li>}
            {issued > 0 && !d.budget && <li>สั่งซื้อไปแล้วโดยยังไม่มีงบต้นทุนที่ยืนยัน <Link href={`/projects/${projectId}?tab=cost`} className={linkText}>ไปยืนยันงบ</Link></li>}
          </ul>
        </section>
      )}

      <Panel>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div role="group" aria-label="มุมมอง" className="flex overflow-hidden rounded-[9px] border border-line">
            {([["cost", "ตามต้นทุน"], ["po", `ตามใบสั่งซื้อ (${d.orders.length})`]] as const).map(([k, t]) => (
              <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)} className={`min-h-[44px] flex-1 whitespace-nowrap px-4 text-sm md:min-h-9 ${view === k ? "bg-[#e7f4fc] font-bold text-[#1677a9]" : "bg-white text-muted hover:text-ink"}`}>{t}</button>
            ))}
          </div>
          <Link href={`${base}/new`} className={btnPrimary}>+ สร้างใบสั่งซื้อ</Link>
        </div>

        {view === "cost" &&
          (d.costs.length === 0 ? (
            <EmptyState>
              <p>ยังไม่มีต้นทุนในแผน — เพิ่มต้นทุนก่อน แล้วจึงเลือกมาสั่งซื้อ</p>
              <Link href={`/projects/${projectId}?tab=cost`} className={`${linkText} mt-2 inline-block`}>ไปที่ต้นทุนและกำไร</Link>
            </EmptyState>
          ) : (
            <div className="overflow-hidden rounded-[11px] border border-line">
              <Head cols={COST_COLS} right={[1, 2, 3]} cells={["ต้นทุน", "สั่งแล้ว / แผน", "สั่งซื้อแล้ว", "ยังไม่ได้สั่ง", "สถานะ", ""]} />
              <ul>
                {d.costs.map((c) => {
                  const p = progress(c);
                  return (
                    <li key={c.id} className={`grid grid-cols-3 gap-x-3 gap-y-2 border-t border-line px-4 py-3 first:border-t-0 lg:items-center lg:gap-4 lg:first:border-t ${COST_COLS}`} data-testid="plan-cost">
                      <div className="col-span-3 min-w-0 lg:col-span-1">
                        <p className="font-semibold text-ink">{firstLine(c.description)}</p>
                        <p className="text-xs text-muted">{[c.supplier_name ?? COST_SOURCE_LABEL[c.source_type], c.set_name].filter(Boolean).join(" · ")}</p>
                      </div>
                      <Num label="สั่งแล้ว / แผน">{formatQty(c.used)} / {formatQty(c.quantity)} {c.unit ?? ""}</Num>
                      <Num label="สั่งซื้อแล้ว">{formatBaht(c.committed_thb)}</Num>
                      <Num label="ยังไม่ได้สั่ง">{formatBaht(c.remaining_thb)}</Num>
                      <div className="col-span-2 self-center lg:col-span-1"><StatusPill tone={p.tone}>{p.text}</StatusPill></div>
                      <div className="text-right">
                        {Number(c.left_quantity) > 0 && <Link href={`${base}/new?cost=${c.id}`} className={`${linkText} inline-flex min-h-[44px] items-center lg:min-h-8`} aria-label={`สั่งซื้อ ${firstLine(c.description)}`}>สั่งซื้อ</Link>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

        {view === "po" &&
          (d.orders.length === 0 ? (
            <EmptyState>ยังไม่มีใบสั่งซื้อในโปรเจกต์นี้</EmptyState>
          ) : (
            <div className="overflow-hidden rounded-[11px] border border-line">
              <Head cols={PO_COLS} right={[3]} cells={["เลขที่", "Supplier", "วันที่", "ยอดรวม (รวม VAT)", "สถานะ"]} />
              <ul>
                {d.orders.map((o) => (
                  <li key={o.id} className="border-t border-line first:border-t-0 lg:first:border-t" data-testid="po-row">
                    <Link href={`${base}/${o.id}`} className={`grid grid-cols-2 gap-x-3 gap-y-1 px-4 py-3.5 hover:bg-[#f0f8fc] active:bg-[#e7f4fc] lg:items-center lg:gap-4 ${PO_COLS}`}>
                      <p className="break-all font-semibold text-ink">{poName(o)}{o.revision_no > 0 && <span className="font-normal text-muted"> Rev.{o.revision_no}</span>}</p>
                      <p className="col-span-2 row-start-2 min-w-0 text-sm text-ink lg:col-span-1 lg:row-start-auto">{o.supplier.name}</p>
                      <p className="text-sm text-muted">{o.doc_date ? formatProjectDate(o.doc_date) : "—"}</p>
                      <p className="text-right text-sm font-semibold tabular-nums text-ink">{formatMoney(o.total, o.currency)}</p>
                      <div className="col-start-2 row-start-1 text-right lg:col-start-auto lg:row-start-auto lg:text-left"><StatusPill tone={PO_STATUS_TONE[o.status]}>{PO_STATUS_LABEL[o.status]}</StatusPill></div>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </Panel>
    </div>
  );
}

function Head({ cols, cells, right }: { cols: string; cells: string[]; right: number[] }) {
  return (
    <div className={`hidden bg-[#f7f9fb] px-4 py-2.5 text-xs font-semibold text-muted lg:grid lg:gap-4 ${cols}`}>
      {cells.map((h, i) => <span key={i} className={right.includes(i) ? "text-right" : ""}>{h}</span>)}
    </div>
  );
}
function Num({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="text-sm tabular-nums text-ink lg:text-right">
      <span className="block text-xs text-muted lg:hidden">{label}</span>
      {children}
    </p>
  );
}
