"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import type { SupplierQuoteStatus } from "@/lib/supplierQuotes";
import { btnPrimary, btnSecondary } from "../../../ui";

type Mode = null | "record" | "void";

const btnDangerOutline =
  "inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] border border-[#f3c9c5] md:min-h-9 md:px-3 bg-white px-4 text-sm font-semibold text-[#b2433d] hover:bg-[#fdebe9] focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#9dd8f4]";

// Record (checked against the document) / cancel a supplier price. Each is one database function call (admin-checked
// there); the page reloads from the database afterwards. Mirrors QuotationActions.
export function SupplierQuoteActions({ projectId, supplierQuoteId, status, replaces }: { projectId: string; supplierQuoteId: string; status: SupplierQuoteStatus; replaces: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const href = `/projects/${projectId}/supplier-quotes/${supplierQuoteId}`;

  async function run(fn: string, args: Record<string, unknown>, after: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    const { error: rpcError } = await createClient().rpc(fn, args);
    if (rpcError) {
      setBusy(false);
      setError(friendlyDbError(rpcError));
      return;
    }
    router.push(after);
    router.refresh();
  }

  if (status === "void" || status === "superseded") return null;

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap md:justify-end">
        <button type="button" onClick={() => { setMode("void"); setError(""); }} className={btnDangerOutline}>
          ยกเลิกราคานี้
        </button>
        {status === "draft" && replaces && <Link href={`${href}/replace`} className={btnPrimary}>ตรวจและแทนที่ฉบับเดิม</Link>}
        {status === "draft" && !replaces && (
          <button type="button" onClick={() => { setMode("record"); setError(""); }} className={btnPrimary}>
            ตรวจแล้ว บันทึกราคา
          </button>
        )}
      </div>

      {mode === "record" && (
        <div role="region" aria-label="บันทึกราคา Supplier" className="rounded-[12px] border border-[#b9def1] bg-[#f2faff] p-4 text-sm">
          <p className="font-semibold text-ink">ตรวจรายการและยอดกับเอกสารของ Supplier แล้ว?</p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[#3b4a5c]">
            <li>บันทึกเป็นราคาที่ใช้อ้างอิงได้ (ต้นทุน) — ไม่นับรวมในมูลค่างานขาย</li>
            <li>หลังบันทึกแล้วแก้ไขไม่ได้ ถ้าผิดให้ยกเลิกแล้วนำเข้าใหม่</li>
          </ul>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              disabled={busy}
              aria-busy={busy}
              onClick={() => run("record_supplier_quote", { p_id: supplierQuoteId }, `${href}?recorded=1`)}
              className={btnPrimary}
            >
              บันทึก
            </button>
            <button type="button" disabled={busy} onClick={() => setMode(null)} className={btnSecondary}>ไม่ใช่ตอนนี้</button>
          </div>
        </div>
      )}

      {mode === "void" && (
        <form
          aria-label="ยกเลิกราคา Supplier"
          onSubmit={(e) => {
            e.preventDefault();
            if (!reason.trim()) return setError("กรุณาระบุเหตุผลในการยกเลิก");
            run("void_supplier_quote", { p_id: supplierQuoteId, p_reason: reason.trim() }, `${href}?voided=1`);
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
            placeholder="เช่น Supplier ส่งราคาใหม่, นำเข้าผิดไฟล์"
            className="mt-1.5 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 py-2.5 text-base text-ink md:py-2 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]"
          />
          <p className="mt-1 text-muted">ราคาที่ยกเลิกยังเก็บไว้ในประวัติ ไม่ถูกลบ</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button
              type="submit"
              disabled={busy}
              aria-busy={busy}
              className="inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] border border-[#b2433d] md:min-h-9 md:px-3 bg-[#b2433d] px-4 text-sm font-semibold text-white hover:bg-[#9b2f29] disabled:opacity-60"
            >
              ยืนยันการยกเลิก
            </button>
            <button type="button" disabled={busy} onClick={() => setMode(null)} className={btnSecondary}>ไม่ยกเลิก</button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>
      )}
    </div>
  );
}
