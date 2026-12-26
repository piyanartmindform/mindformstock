"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import { lineName, warningText, type BudgetPreview } from "@/lib/costing";
import { Panel, PanelHead, btnPrimary, btnSecondary } from "../../../../ui";

const area =
  "mt-1 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 py-2.5 text-base text-ink md:px-2.5 md:py-2 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";
const label = "text-[13px] font-semibold text-ink md:text-xs";

// Warnings to acknowledge, reasons, and the button. The token stands for everything shown on the page: when anything changed
// meanwhile the database refuses, the admin loads the new data here and what was typed stays.
export function BudgetConfirm({ projectId, preview }: { projectId: string; preview: BudgetPreview }) {
  const router = useRouter();
  const { snapshot: s, latest, token } = preview;
  const [requestId] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState("");
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [seen, setSeen] = useState(""); // the token the warnings were acknowledged for: new data asks again
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refusedToken, setRefusedToken] = useState("");
  const lineOf = new Map(s.lines.map((l) => [l.line_id, l]));
  const costOf = new Map(s.costs.map((x) => [x.id, x]));
  const kept = s.warnings.filter((w) => w.code === "superseded_price");
  const others = s.warnings.filter((w) => w.code !== "superseded_price");
  const loss = Number(s.profit) < 0;
  const needNote = !!latest || others.length > 0 || loss;
  const noteLabel = latest ? "เหตุผลที่ยืนยันงบฉบับใหม่" : "หมายเหตุ";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (kept.some((w) => !keep[w.cost_id!]?.trim())) return setError("กรุณาระบุเหตุผลของทุกรายการที่ยังใช้ราคา Supplier ฉบับเก่า");
    if ((others.length > 0 || loss) && seen !== token) return setError("กรุณาตรวจเรื่องที่ต้องรับทราบ แล้วติ๊กยืนยัน");
    if (needNote && !note.trim()) return setError(`กรุณาระบุ${noteLabel}`);
    setBusy(true);
    setError("");
    const { data, error: e2 } = await createClient().rpc("confirm_project_budget", {
      p_project_id: projectId,
      p_token: token,
      p_note: note.trim() || null,
      p_keep_reasons: Object.fromEntries(kept.map((w) => [w.cost_id!, keep[w.cost_id!].trim()])),
      p_request_id: requestId,
    });
    if (e2) {
      setBusy(false);
      setRefusedToken(token);
      return setError(friendlyDbError(e2));
    }
    router.push(`/projects/${projectId}/costs/budget/${(data as { id: string }).id}?confirmed=1`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} onChange={() => setError("")} className="space-y-4" noValidate>
      {kept.length > 0 && (
        <Panel>
          <PanelHead title="ยังใช้ราคา Supplier ฉบับเก่า" sub="ราคาเหล่านี้มีฉบับใหม่แล้ว ระบุเหตุผลที่ยังใช้ราคาเดิมทีละรายการ" />
          <ul className="space-y-4">
            {kept.map((w) => {
              const x = costOf.get(w.cost_id!);
              return (
                <li key={w.cost_id}>
                  <label htmlFor={`keep-${w.cost_id}`} className={label}>เหตุผลที่ใช้ราคาเดิมของ {x?.description.split("\n")[0]} ({w.detail}) *</label>
                  <textarea id={`keep-${w.cost_id}`} rows={2} maxLength={500} value={keep[w.cost_id!] ?? ""} onChange={(e) => setKeep((k) => ({ ...k, [w.cost_id!]: e.target.value }))} placeholder="เช่น Supplier ยืนราคาเดิมให้งานนี้" className={area} />
                  {x && x.shares.length > 0 && <p className="mt-0.5 text-xs text-muted">ใช้กับ {x.shares.map((y) => lineName(lineOf.get(y.line_id) ?? y)).join(", ")}</p>}
                </li>
              );
            })}
          </ul>
        </Panel>
      )}
      <Panel>
        <PanelHead title="ยืนยันงบต้นทุน" sub="ยืนยันแล้วแก้หรือลบงบฉบับนี้ไม่ได้ แต่ต้นทุนของโปรเจกต์ยังแก้ต่อได้" />
        {(others.length > 0 || loss) && (
          <div className="mb-4 rounded-[10px] border border-[#f1d9a6] bg-[#fffbf0] px-4 py-3" data-testid="budget-warnings">
            <p className="text-sm font-semibold text-ink">เรื่องที่ต้องรับทราบ</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[#3b4a5c]">
              {loss && <li>ต้นทุนมากกว่ามูลค่างาน งานนี้ขาดทุนตามงบ</li>}
              {others.map((w, i) => <li key={i}>{warningText(w, lineOf, costOf)}</li>)}
            </ul>
            <label className="mt-2 flex min-h-[48px] cursor-pointer items-center gap-3 text-sm font-semibold text-ink md:min-h-9">
              <input type="checkbox" checked={seen === token} onChange={(e) => setSeen(e.target.checked ? token : "")} className="h-5 w-5 shrink-0 accent-[#2B9ED4]" />
              ตรวจทุกเรื่องแล้ว และยอมรับให้ยืนยันงบตามนี้
            </label>
          </div>
        )}
        <label htmlFor="budget-note" className={label}>{noteLabel}{needNote ? " *" : " (ไม่บังคับ)"}</label>
        <textarea id="budget-note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={area} />
        {error && (
          <div role="alert" className="mt-3 rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
            {error}
            {refusedToken === token && <button type="button" onClick={() => { setError(""); router.refresh(); }} className={`${btnSecondary} mt-2 flex`}>โหลดข้อมูลล่าสุด</button>}
          </div>
        )}
        <div className="mt-4 flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
          <button type="submit" disabled={busy} className={`${btnPrimary} min-h-[48px] w-full disabled:opacity-60 sm:w-auto`}>{busy ? "กำลังบันทึก…" : `ยืนยันงบต้นทุนฉบับ ${(latest?.version ?? 0) + 1}`}</button>
          <Link href={`/projects/${projectId}?tab=cost`} className={`${btnSecondary} w-full sm:w-auto`}>ยังไม่ยืนยัน</Link>
        </div>
      </Panel>
    </form>
  );
}
