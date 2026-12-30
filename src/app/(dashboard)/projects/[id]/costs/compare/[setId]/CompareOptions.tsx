"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatBaht, formatQty } from "@/lib/quotations";
import { formatMoney } from "@/lib/supplierQuotes";
import { compareOptions, lineName, type CompareSet, type Costing } from "@/lib/costing";
import { MovePurchases } from "../../../purchasing/MovePurchases";
import { useCommand } from "../../../purchasing/useCommand";
import { StatusPill, btnPrimary, btnSecondary, linkText } from "../../../../ui";

export function CompareOptions({ projectId, costing, set }: { projectId: string; costing: Costing; set: CompareSet }) {
  const router = useRouter();
  const { run, busy, error, setError, toMove, setToMove } = useCommand();
  const [wanted, setWanted] = useState(0); // the option whose choice waits for the ordered lines to be moved
  const options = compareOptions(set, costing.costs);
  const current = options.find((o) => o.no === set.chosen_option);
  const lowest = Math.min(...options.map((o) => o.total));
  const rest = Math.round(costing.total_cost * 100) - Math.round((current?.total ?? 0) * 100); // every other counted cost
  const next = Math.max(...options.map((o) => o.no)) + 1;
  const lineOf = new Map(costing.lines.map((l) => [l.line_id, l]));
  const addHref = (no: number) => `/projects/${projectId}/costs/new?source=supplier&set=${set.id}&option=${no}`;

  async function choose(no: number, moves: Record<string, unknown>[] = []) {
    setWanted(no);
    if (!moves.length) setToMove([]);
    if (await run("move_purchases_and_choose_option", { p_set_id: set.id, p_cost_revision: costing.cost_revision, p_option: no, p_moves: moves })) router.refresh();
  }

  return (
    <div className="space-y-4">
      {!current && <p className="rounded-[10px] border border-[#f1d9a6] bg-[#fff8e8] px-4 py-3 text-sm text-[#6b4a07]">ยังไม่ได้เลือกราคา — ชุดนี้ยังไม่รวมในต้นทุน และโปรเจกต์ยังไม่ครบ</p>}
      {error && <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>}
      {toMove.length > 0 && (
        <MovePurchases key={wanted} lines={toMove} targets={costing.costs.filter((x) => (x.compare_set_id === set.id ? x.option_no === wanted : x.counted))} busy={busy} onSubmit={(moves) => choose(wanted, moves)} onCancel={() => { setToMove([]); setError(""); }} />
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {options.map((o) => {
          const on = o.no === set.chosen_option;
          const total = (rest + Math.round(o.total * 100)) / 100;
          return (
            <section key={o.no} className={`flex min-w-0 flex-col rounded-[14px] border p-4 ${on ? "border-brand bg-[#f2faff]" : "border-line bg-white"}`} data-testid={`option-${o.no}`}>
              <div className="flex items-start justify-between gap-2">
                <h2 className="min-w-0 text-base font-bold text-ink"><span className="text-muted">ทาง {o.no} ·</span> {o.name}</h2>
                {on && <StatusPill tone="success">ใช้อยู่</StatusPill>}
              </div>
              <p className="mt-2 text-2xl font-bold tabular-nums text-ink">{formatBaht(o.total)}</p>
              <p className="text-xs text-muted">{options.length < 2 ? "มีทางเดียว ยังไม่มีราคาให้เทียบ" : o.total === lowest ? "ต่ำสุดในชุด" : `สูงกว่าต่ำสุด ${formatBaht((Math.round(o.total * 100) - Math.round(lowest * 100)) / 100)}`}</p>
              <ul className="mt-3 divide-y divide-line border-y border-line text-sm">
                {o.costs.map((x) => (
                  <li key={x.id} className="py-2">
                    <div className="flex justify-between gap-3">
                      <Link href={`/projects/${projectId}/costs/${x.id}/edit`} className="min-w-0 font-semibold text-ink hover:underline">{x.description.split("\n")[0]}</Link>
                      <span className="whitespace-nowrap tabular-nums text-ink">{formatBaht(x.amount_thb)}</span>
                    </div>
                    <p className="text-xs text-muted">
                      {formatQty(x.quantity)} {x.unit ?? ""} × {formatMoney(x.unit_cost, x.currency)}
                      {x.currency !== "THB" && ` · อัตรา ${Number(x.fx_rate)}`} · {x.shares.length ? x.shares.map((s) => lineName(lineOf.get(s.line_id) ?? s)).join(", ") : "ส่วนกลาง"}
                    </p>
                    {x.import_cost === "missing" && <p className="text-xs font-semibold text-[#8f5c05]">ยังไม่รวมค่านำเข้า</p>}
                  </li>
                ))}
              </ul>
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between gap-3"><dt className="text-muted">ต้นทุนทั้งโปรเจกต์</dt><dd className="tabular-nums text-ink">{formatBaht(total)}</dd></div>
                {costing.revenue !== null && <div className="flex justify-between gap-3"><dt className="text-muted">กำไรประมาณการ</dt><dd className="font-semibold tabular-nums text-ink" data-testid="option-profit">{formatBaht((Math.round(costing.revenue * 100) - Math.round(total * 100)) / 100)}</dd></div>}
              </dl>
              <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-4">
                <Link href={addHref(o.no)} className={`${linkText} inline-flex min-h-[44px] items-center md:min-h-9`}>+ เพิ่มรายการในทางนี้</Link>
                {!on && <button type="button" disabled={busy} onClick={() => choose(o.no)} className={btnPrimary} aria-label={`เลือกทาง ${o.no}`}>ใช้ราคานี้</button>}
              </div>
            </section>
          );
        })}
      </div>
      {next <= 9 && <Link href={addHref(next)} className={`${btnSecondary} w-full sm:w-auto`}>+ เพิ่มราคาอีกเจ้า (ทาง {next})</Link>}
      <p className="text-xs text-muted">เปลี่ยนทางแล้ว รายการขายที่เกี่ยวข้องต้องยืนยันว่าต้นทุนครบใหม่</p>
    </div>
  );
}
