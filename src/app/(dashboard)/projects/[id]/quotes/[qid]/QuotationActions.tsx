"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import { formatBaht, type QuotationStatus } from "@/lib/quotations";
import { btnPrimary, btnSecondary } from "../../../ui";

type Mode = null | "confirm" | "void";

// compact from tablet up; phones keep the 44px touch size
const btnP = `${btnPrimary} md:min-h-9 md:px-3`;
const btnS = `${btnSecondary} md:min-h-9 md:px-3`;
// own class string: btnSecondary's text colour would win over an added one (cn only joins classes)
const btnDangerOutline =
  "inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] border border-[#f3c9c5] md:min-h-9 md:px-3 bg-white px-4 text-sm font-semibold text-[#b2433d] hover:bg-[#fdebe9] focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#9dd8f4]";

// Confirm / new revision / cancel. Every action is a single database function call (admin-checked there);
// the page reloads from the database afterwards, so nothing is shown as done before it is saved.
export function QuotationActions({
  projectId,
  quotationId,
  status,
  subtotal,
  hasDraftInSeries,
  confirmedInSeries,
}: {
  projectId: string;
  quotationId: string;
  status: QuotationStatus;
  subtotal: number;
  hasDraftInSeries: boolean;
  confirmedInSeries: string | null; // "QT-001 Rev.0" when another revision of the set is confirmed
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = `/projects/${projectId}/quotes`;

  async function run(fn: string, args: Record<string, unknown>, after: (data: any) => string) {
    if (busy) return;
    setBusy(true);
    setError("");
    const { data, error: rpcError } = await createClient().rpc(fn, args);
    if (rpcError) {
      setBusy(false);
      setError(friendlyDbError(rpcError));
      return;
    }
    router.push(after(data));
    router.refresh();
  }

  const canConfirm = status === "draft" || status === "superseded";
  const canRevise = (status === "confirmed" || status === "superseded") && !hasDraftInSeries;
  const canVoid = status === "draft" || status === "confirmed";

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap md:justify-end">
        {status === "draft" && (
          <Link href={`${base}/${quotationId}/edit`} className={btnS}>แก้ไขฉบับร่าง</Link>
        )}
        {canRevise && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run("create_quotation_revision", { p_id: quotationId }, (d) => `${base}/${d.id}/edit`)}
            className={btnS}
          >
            สร้างฉบับแก้ไข
          </button>
        )}
        {canVoid && (
          <button type="button" onClick={() => { setMode("void"); setError(""); }} className={btnDangerOutline}>
            ยกเลิกใบเสนอราคา
          </button>
        )}
        {canConfirm && (
          <button type="button" onClick={() => { setMode("confirm"); setError(""); }} className={btnP}>
            {status === "superseded" ? "กลับมาใช้ฉบับนี้" : "ลูกค้ายืนยันฉบับนี้"}
          </button>
        )}
      </div>

      {mode === "confirm" && (
        <div role="region" aria-label="ยืนยันใบเสนอราคา" className="rounded-[12px] border border-[#b9def1] bg-[#f2faff] p-4 text-sm">
          <p className="font-semibold text-ink">ยืนยันว่าลูกค้าตกลงฉบับนี้?</p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[#3b4a5c]">
            <li>มูลค่างานของชุดนี้จะเป็น {formatBaht(subtotal)} (ก่อน VAT)</li>
            {confirmedInSeries && <li>ฉบับ {confirmedInSeries} ที่ยืนยันไว้จะเปลี่ยนเป็น &ldquo;ถูกแทนที่&rdquo; และไม่ถูกนับซ้ำ</li>}
            <li>หลังยืนยันแล้วแก้ไขไม่ได้ ถ้าต้องเปลี่ยนให้สร้างฉบับแก้ไข</li>
          </ul>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              disabled={busy}
              aria-busy={busy}
              onClick={() => run("confirm_quotation", { p_id: quotationId }, () => `${base}/${quotationId}?confirmed=1`)}
              className={btnP}
            >
              ยืนยัน
            </button>
            <button type="button" disabled={busy} onClick={() => setMode(null)} className={btnS}>ไม่ใช่ตอนนี้</button>
          </div>
        </div>
      )}

      {mode === "void" && (
        <form
          aria-label="ยกเลิกใบเสนอราคา"
          onSubmit={(e) => {
            e.preventDefault();
            if (!reason.trim()) return setError("กรุณาระบุเหตุผลในการยกเลิก");
            run("void_quotation", { p_id: quotationId, p_reason: reason.trim() }, () => `${base}/${quotationId}?voided=1`);
          }}
          className="rounded-[12px] border border-[#f3c9c5] bg-[#fff7f6] p-4 text-sm"
          noValidate
        >
          <label htmlFor="void-reason" className="font-semibold text-ink">เหตุผลในการยกเลิก *</label>
          <textarea
            id="void-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="เช่น ลูกค้ายกเลิกงานส่วนนี้, ออกเลขผิด"
            className="mt-1.5 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 py-2.5 text-base text-ink md:py-2 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]"
          />
          {status === "confirmed" && (
            <p className="mt-1.5 text-[#9b2f29]">ฉบับนี้เป็นฉบับที่ยืนยันอยู่ เมื่อยกเลิก ชุดนี้จะไม่มีมูลค่างานจนกว่าจะยืนยันฉบับอื่น</p>
          )}
          <p className="mt-1 text-muted">ใบที่ยกเลิกยังเก็บไว้ในประวัติ ไม่ถูกลบ</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button
              type="submit"
              disabled={busy}
              aria-busy={busy}
              className="inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] border border-[#b2433d] md:min-h-9 md:px-3 bg-[#b2433d] px-4 text-sm font-semibold text-white hover:bg-[#9b2f29] disabled:opacity-60"
            >
              ยืนยันการยกเลิก
            </button>
            <button type="button" disabled={busy} onClick={() => setMode(null)} className={btnS}>ไม่ยกเลิก</button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>
      )}
    </div>
  );
}
