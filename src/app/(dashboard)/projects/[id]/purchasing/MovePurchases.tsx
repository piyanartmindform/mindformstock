"use client";

import { useState } from "react";
import { formatBaht, formatQty } from "@/lib/quotations";
import { firstLine, type LineToMove, type MoveTarget } from "@/lib/purchasing";
import { btnPrimary, btnSecondary } from "../../ui";
import { control, label } from "./styles";

type Choice = { to: string; plan: string; why: string };
const OUTSIDE = "outside";

// A cost that was already ordered is leaving the plan: where does each ordered line belong now? Nothing is suggested.
// Not a <form>: it is also shown inside one.
export function MovePurchases({ lines, targets, busy, onSubmit, onCancel }: { lines: LineToMove[]; targets: MoveTarget[]; busy: boolean; onSubmit: (moves: Record<string, unknown>[]) => void; onCancel: () => void }) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [error, setError] = useState("");
  const of = (id: string): Choice => choices[id] ?? { to: "", plan: "", why: "" };
  const set = (id: string, patch: Partial<Choice>) => {
    setError("");
    setChoices((c) => ({ ...c, [id]: { ...of(id), ...patch } }));
  };

  function submit() {
    for (const l of lines) {
      const c = of(l.line_id);
      if (!c.to) return setError(`เลือกว่าจะย้าย "${firstLine(l.description)}" ไปไหน`);
      if (c.to === OUTSIDE ? !c.why.trim() : !(Number(c.plan) > 0)) return setError(c.to === OUTSIDE ? "รายการนอกแผนต้องมีเหตุผล" : "ระบุจำนวนตามแผนที่ครอบคลุม");
    }
    onSubmit(
      lines.map((l) => {
        const c = of(l.line_id);
        return c.to === OUTSIDE ? { line_id: l.line_id, to_cost_id: null, outside_reason: c.why.trim() } : { line_id: l.line_id, to_cost_id: c.to, plan_quantity: c.plan.trim() };
      })
    );
  }

  return (
    <section
      className="rounded-[12px] border border-[#f1d9a6] bg-[#fffbf0] p-4"
      aria-label="ย้ายรายการที่สั่งซื้อแล้ว"
      data-testid="move-purchases"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") e.preventDefault();
      }}
    >
      <h3 className="text-sm font-bold text-ink">ต้นทุนนี้สั่งซื้อไปแล้ว {lines.length} รายการ</h3>
      <p className="mt-0.5 text-xs text-muted">ใบสั่งซื้อไม่เปลี่ยน เลือกเพียงว่าแต่ละรายการนับกับต้นทุนไหนหลังจากนี้</p>
      <ul className="mt-3 space-y-3">
        {lines.map((l) => {
          const c = of(l.line_id);
          const target = targets.find((t) => t.id === c.to);
          return (
            <li key={l.line_id} className="rounded-[10px] border border-line bg-white p-3">
              <p className="text-sm font-semibold text-ink">{firstLine(l.description)}</p>
              <p className="text-xs text-muted">
                {l.doc_no} · ยังสั่งอยู่ {formatQty(l.quantity)} {l.unit ?? ""} · {formatBaht(l.committed_thb)}
              </p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor={`move-${l.line_id}`} className={label}>ย้ายไป *</label>
                  <select id={`move-${l.line_id}`} value={c.to} onChange={(e) => set(l.line_id, { to: e.target.value, plan: "" })} className={`${control} mt-1`}>
                    <option value="">เลือก</option>
                    {targets.map((t) => <option key={t.id} value={t.id}>{firstLine(t.description)}</option>)}
                    <option value={OUTSIDE}>นอกแผน</option>
                  </select>
                </div>
                {c.to === OUTSIDE ? (
                  <div>
                    <label htmlFor={`why-${l.line_id}`} className={label}>เหตุผล *</label>
                    <input id={`why-${l.line_id}`} value={c.why} maxLength={500} onChange={(e) => set(l.line_id, { why: e.target.value })} className={`${control} mt-1`} />
                  </div>
                ) : (
                  target && (
                    <div>
                      <label htmlFor={`plan-${l.line_id}`} className={label}>เท่ากับกี่ {target.unit || "หน่วย"} ของต้นทุนนี้ *</label>
                      <input id={`plan-${l.line_id}`} inputMode="decimal" value={c.plan} onChange={(e) => set(l.line_id, { plan: e.target.value })} className={`${control} mt-1`} />
                    </div>
                  )
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="mt-2 text-sm text-[#b2433d]">{error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={submit} className={btnPrimary}>{busy ? "กำลังบันทึก…" : "ย้ายและบันทึก"}</button>
        <button type="button" onClick={onCancel} className={btnSecondary}>ไม่เปลี่ยน</button>
      </div>
    </section>
  );
}
