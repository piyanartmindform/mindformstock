"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatBaht } from "@/lib/quotations";
import { COST_SOURCE_LABEL, lineName, type Costing } from "@/lib/costing";
import { MovePurchases } from "../../purchasing/MovePurchases";
import { useCommand } from "../../purchasing/useCommand";
import { Panel, PanelHead, btnPrimary, btnSecondary } from "../../../ui";

const control =
  "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";
const label = "text-[13px] font-semibold text-ink md:text-xs";

// Which costs are alternatives of each other, and which option is used now. Nothing is chosen for the admin when there is
// more than one option.
export function CompareSetForm({ projectId, costing, setId, initialName, initialMembers }: { projectId: string; costing: Costing; setId?: string; initialName: string; initialMembers: Record<string, number> }) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [members, setMembers] = useState<Record<string, number>>(initialMembers);
  const [picked, setPicked] = useState<string>(String(costing.sets.find((s) => s.id === setId)?.chosen_option ?? ""));
  const { run, busy, error, setError, toMove, setToMove } = useCommand();
  const costs = costing.costs.filter((x) => !x.compare_set_id || x.compare_set_id === setId);
  const nos = Array.from(new Set(Object.values(members))).sort((a, b) => a - b);
  // a single option is the cost already in use, so it stays counted; from two on the admin says which
  const chosen = nos.length === 1 ? nos[0] : nos.includes(Number(picked)) ? Number(picked) : null;
  const sum = (keep: (id: string) => boolean) => costs.filter((x) => keep(x.id)).reduce((s, x) => s + Math.round(x.amount_thb * 100), 0);
  const others = Math.round(costing.total_cost * 100) - costs.filter((x) => x.counted).reduce((s, x) => s + Math.round(x.amount_thb * 100), 0);
  const total = (others + sum((id) => !(id in members) || members[id] === chosen)) / 100;
  const lineOf = new Map(costing.lines.map((l) => [l.line_id, l]));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    await save([]);
  }
  // moves: where the lines already ordered go, when their cost is no longer counted after this
  async function save(moves: Record<string, unknown>[]) {
    if (!name.trim()) return setError("กรุณาตั้งชื่อชุดเทียบราคา");
    if (!setId && nos.length === 0) return setError("กรุณาเลือกต้นทุนอย่างน้อย 1 รายการ แล้วกำหนดว่าเป็นทางไหน");
    const saved = await run("move_purchases_and_save_cost_set", {
      p_project_id: projectId,
      p_set_id: setId ?? null,
      p_cost_revision: costing.cost_revision,
      p_name: name.trim(),
      p_members: Object.entries(members).map(([cost_id, option_no]) => ({ cost_id, option_no })),
      p_chosen: chosen,
      p_moves: moves,
    });
    if (!saved) return;
    router.push(nos.length ? `/projects/${projectId}/costs/compare/${saved.id}` : `/projects/${projectId}?tab=cost`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} onChange={(e) => { setError(""); if (!(e.target as HTMLElement).closest("[data-testid=move-purchases]")) setToMove([]); }} className="space-y-4" noValidate>
      <Panel>
        <PanelHead title="ต้นทุนที่เป็นทางเลือกแทนกัน" sub="ของเดียวกันจากคนละเจ้า ให้เป็นคนละทาง · รายการที่ต้องซื้อด้วยกัน ให้เป็นทางเดียวกัน" />
        <div className="mb-4 max-w-md">
          <label htmlFor="set-name" className={label}>ชื่อชุด *</label>
          <input id="set-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="เช่น ตู้พื้นลามิเนต" className={`${control} mt-1`} />
        </div>
        <ul className="divide-y divide-line rounded-[11px] border border-line">
          {costs.map((x) => (
            <li key={x.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid="set-cost">
              <div className="min-w-0 text-sm">
                <p className="font-semibold text-ink">{x.description.split("\n")[0]}</p>
                <p className="text-xs text-muted">
                  {[x.supplier_name ?? COST_SOURCE_LABEL[x.source_type], x.supplier_doc_no, x.shares.length ? x.shares.map((s) => lineName(lineOf.get(s.line_id) ?? s)).join(", ") : "ส่วนกลาง"].filter(Boolean).join(" · ")}
                </p>
              </div>
              <div className="flex shrink-0 items-center justify-between gap-3">
                <span className="text-sm tabular-nums text-ink">{formatBaht(x.amount_thb)}</span>
                <select
                  aria-label={`ทางของ ${x.description.split("\n")[0]} ${x.supplier_name ?? ""}`.trim()}
                  value={members[x.id] ?? ""}
                  onChange={(e) =>
                    setMembers((m) => {
                      const { [x.id]: _drop, ...rest } = m;
                      return e.target.value ? { ...rest, [x.id]: Number(e.target.value) } : rest;
                    })
                  }
                  className={`${control} !w-40`}
                >
                  <option value="">ไม่อยู่ในชุดนี้</option>
                  {Array.from({ length: Math.min(9, Math.max(0, ...nos) + 1) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>ทาง {n}</option>)}
                </select>
              </div>
            </li>
          ))}
        </ul>
        {nos.length > 1 && (
          <div className="mt-4 max-w-md">
            <label htmlFor="set-chosen" className={label}>ตอนนี้ใช้ทางไหน</label>
            <select id="set-chosen" value={chosen === null ? "" : String(chosen)} onChange={(e) => setPicked(e.target.value)} className={`${control} mt-1`}>
              <option value="">ยังไม่เลือก (ยังไม่รวมในต้นทุน)</option>
              {nos.map((n) => <option key={n} value={n}>ทาง {n} · {formatBaht(sum((id) => members[id] === n) / 100)}</option>)}
            </select>
          </div>
        )}
        <dl className="mt-4 flex flex-wrap justify-between gap-4 border-t border-line pt-3 text-sm">
          <dt className="text-muted">ต้นทุนรวมของโปรเจกต์หลังบันทึก</dt>
          <dd className="font-bold tabular-nums text-ink" data-testid="set-total">{formatBaht(total)}{total !== costing.total_cost && <span className="font-normal text-muted"> (เดิม {formatBaht(costing.total_cost)})</span>}</dd>
        </dl>
        {setId && nos.length === 0 && <p className="mt-2 text-sm text-[#8f5c05]">ไม่เหลือต้นทุนในชุด ชุดนี้จะถูกปิด และต้นทุนทุกรายการจะนับรวมตามปกติ</p>}
      </Panel>
      {error && <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>}
      {toMove.length > 0 && (
        <MovePurchases lines={toMove} targets={costing.costs.filter((x) => (x.id in members ? members[x.id] === chosen : x.counted || x.compare_set_id === setId))} busy={busy} onSubmit={save} onCancel={() => { setToMove([]); setError(""); }} />
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Link href={setId ? `/projects/${projectId}/costs/compare/${setId}` : `/projects/${projectId}?tab=cost`} className={btnSecondary}>ยกเลิก</Link>
        <button type="submit" disabled={busy} aria-busy={busy} className={btnPrimary}>{busy ? "กำลังบันทึก…" : "บันทึกชุดเทียบราคา"}</button>
      </div>
    </form>
  );
}
