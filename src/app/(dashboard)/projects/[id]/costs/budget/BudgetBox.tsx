import Link from "next/link";
import { formatBaht } from "@/lib/quotations";
import type { BudgetPreview, Costing } from "@/lib/costing";
import { StatusPill, btnPrimary, btnSecondary } from "../../../ui";

// The cost budget in the cost tab: what is missing, ready to confirm, or how today differs from what was confirmed.
export function BudgetBox({ projectId, costing: c, budget }: { projectId: string; costing: Costing; budget: BudgetPreview | null }) {
  const base = `/projects/${projectId}/costs/budget`;
  const box = "rounded-[14px] border border-line bg-white p-4 sm:p-5";
  if (!budget) {
    return (
      <section className={box} data-testid="budget-box">
        <h2 className="text-base font-bold text-ink">งบต้นทุน</h2>
        <p role="alert" className="mt-1 text-sm text-[#9b2f29]">โหลดงบต้นทุนไม่สำเร็จ — ลองรีเฟรชหน้าอีกครั้ง ต้นทุนด้านล่างยังถูกต้อง</p>
      </section>
    );
  }
  const { latest, diff } = budget;
  const open = c.line_count - c.complete_count;
  const missing = [
    c.line_count === 0 && "ไม่มีใบเสนอราคาที่ยืนยันแล้ว",
    open > 0 && `ยังไม่ยืนยันว่าต้นทุนครบ ${open} รายการขาย`,
    c.sets.some((s) => s.chosen_option === null) && "ยังมีชุดเทียบราคาที่ไม่ได้เลือก",
    c.costs.some((x) => x.counted && x.import_cost === "missing") && "ยังมีต้นทุนที่ไม่รวมค่านำเข้า",
    c.orphan_cost > 0 && "ยังมีต้นทุนค้างจากรายการขายที่ถูกตัดออก",
    c.central_pending && "ยังไม่ยืนยันว่าค่าใช้จ่ายส่วนกลางครบ",
  ].filter(Boolean) as string[];
  const delta = diff ? diff.new_total_cost - diff.old_total_cost : 0;

  return (
    <section className={box} data-testid="budget-box">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-ink">งบต้นทุน{latest && ` ฉบับ ${latest.version}`}</h2>
            {!latest ? (
              <StatusPill tone={budget.is_complete ? "info" : "gray"}>{budget.is_complete ? "พร้อมยืนยัน" : "ยังยืนยันไม่ได้"}</StatusPill>
            ) : diff?.changed ? (
              <StatusPill tone="warning">{Math.round(delta * 100) !== 0 ? "ต้นทุนเปลี่ยนจากงบ" : "ข้อมูลเปลี่ยนจากงบ"}</StatusPill>
            ) : !budget.is_complete ? (
              <StatusPill tone="warning">ต้นทุนปัจจุบันยังไม่ครบ</StatusPill>
            ) : (
              <StatusPill tone="success">ตรงกับงบ</StatusPill>
            )}
          </div>
          {latest ? (
            <p className="mt-1 text-sm text-ink">
              ต้นทุนในงบ <span className="font-semibold tabular-nums">{formatBaht(latest.total_cost)}</span>
              {diff?.changed && <> · ปัจจุบัน <span className="font-semibold tabular-nums">{formatBaht(diff.new_total_cost)}</span> <span className="whitespace-nowrap tabular-nums">({signed(delta)})</span></>}
              <span className="block text-xs text-muted">ยืนยันเมื่อ {when(latest.confirmed_at)}</span>
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted">เก็บต้นทุนและกำไรที่ตกลงไว้เป็นหลักฐาน เพื่อเทียบกับที่เปลี่ยนภายหลัง</p>
          )}
          {!budget.is_complete && (
            <div className="mt-2 text-sm text-[#6b4a07]" data-testid="budget-missing">
              <p className="font-semibold">{!latest ? "ต้องทำก่อนยืนยันงบ" : diff?.changed ? "ต้นทุนปัจจุบันยังไม่ครบ ส่วนต่างอาจเปลี่ยนอีก" : "ต้นทุนปัจจุบันยังไม่ครบ แม้ยอดยังตรงกับงบ"}</p>
              <ul className="list-disc pl-5">{missing.map((m) => <li key={m}>{m}</li>)}</ul>
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
          {latest && <Link href={`${base}/${latest.id}`} className={btnSecondary}>ดูงบ</Link>}
          {budget.is_complete && (!latest || diff?.changed) && <Link href={`${base}/new`} className={btnPrimary}>{latest ? "ยืนยันงบฉบับใหม่" : "ตรวจและยืนยันงบ"}</Link>}
        </div>
      </div>
    </section>
  );
}

/** +฿1,000.00 / −฿1,000.00 / ฿0.00 */
export function signed(n: number): string {
  const v = Math.round(n * 100) / 100;
  return v === 0 ? formatBaht(0) : `${v > 0 ? "+" : "−"}${formatBaht(Math.abs(v))}`;
}

/** Date and time in Bangkok, also when rendered on a server in another time zone. */
export const when = (d: string) =>
  new Date(d).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });
