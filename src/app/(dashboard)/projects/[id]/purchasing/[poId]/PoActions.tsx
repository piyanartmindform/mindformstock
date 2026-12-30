"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatQty } from "@/lib/quotations";
import { firstLine, issueText, type PurchaseOrder } from "@/lib/purchasing";
import { Panel, PanelHead, btnPrimary, btnSecondary } from "../../../ui";
import { useCommand } from "../useCommand";
import { alertBox, btnDanger, control, label } from "../styles";

// What can be done with this PO now: issue a draft; revise, cancel a remainder or void an issued one.
export function PoActions({ projectId, po }: { projectId: string; po: PurchaseOrder }) {
  const router = useRouter();
  const [mode, setMode] = useState<null | "cancel" | "void">(null);
  const [reason, setReason] = useState("");
  const [lineId, setLineId] = useState("");
  const [quantity, setQuantity] = useState("");
  const { run, busy, error, setError } = useCommand();
  const base = `/projects/${projectId}/purchasing/${po.id}`;
  const draft = po.status === "draft";
  const issues = po.issues ?? [];
  const open = po.lines.filter((l) => Number(l.open_quantity) > 0);
  const line = open.find((l) => l.id === lineId);

  function show(m: typeof mode) {
    setMode(mode === m ? null : m);
    setReason("");
    setLineId("");
    setQuantity("");
    setError("");
  }
  async function send(fn: string, args: Record<string, unknown>, saved: string) {
    if (!(await run(fn, args))) return;
    setMode(null);
    router.push(`${base}?saved=${saved}`);
    router.refresh();
  }

  if (draft && mode !== "void")
    return (
      <Panel className="border-brand">
        <PanelHead title="ตรวจก่อนยืนยันสั่งซื้อ" sub="ยืนยันแล้วจะนับเป็นสั่งซื้อ และแก้ได้เฉพาะเป็น Rev. ใหม่" />
        {issues.length === 0 ? (
          <p className="text-sm text-[#105f41]">✓ จำนวนและราคาอยู่ในแผน</p>
        ) : (
          <div data-testid="po-issues">
            <p className="text-sm font-semibold text-[#8f5c05]">มี {issues.length} เรื่องที่ต้องรับทราบ</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[#3b4a5c]">{issues.map((i, k) => <li key={k}>{issueText(i)}</li>)}</ul>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (issues.length && !reason.trim()) return setError("กรุณาระบุเหตุผล เพราะมีเรื่องที่ต้องรับทราบก่อนสั่งซื้อ");
            send("issue_purchase_order", { p_id: po.id, p_version: po.version, p_reason: reason.trim() || null }, "issued");
          }}
          noValidate
        >
          {issues.length > 0 && (
            <div className="mt-3">
              <label htmlFor="issue-reason" className={label}>เหตุผลที่สั่งซื้อ *</label>
              <input id="issue-reason" value={reason} maxLength={1000} onChange={(e) => { setReason(e.target.value); setError(""); }} className={`${control} mt-1`} />
            </div>
          )}
          {error && <p role="alert" className={`${alertBox} mt-3`}>{error}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className={`${btnPrimary} w-full disabled:opacity-60 sm:w-auto`}>{busy ? "กำลังยืนยัน…" : "ยืนยันสั่งซื้อ"}</button>
            <Link href={`${base}/edit`} className={btnSecondary}>แก้ฉบับร่าง</Link>
            <button type="button" onClick={() => show("void")} className={btnSecondary}>ทิ้งฉบับร่าง</button>
          </div>
        </form>
      </Panel>
    );

  return (
    <div className="space-y-3">
      {!draft && (
        <div className="flex flex-wrap gap-2">
          {po.origin === "system" && <Link href={`${base}/print`} className={btnPrimary}>พิมพ์ / PDF</Link>}
          <Link href={`${base}/edit`} className={btnSecondary}>แก้เป็น Rev.{po.revision_no + 1}</Link>
          <button type="button" aria-expanded={mode === "cancel"} onClick={() => show("cancel")} className={btnSecondary}>ยกเลิกยอดค้าง</button>
          <button type="button" aria-expanded={mode === "void"} onClick={() => show("void")} className={btnSecondary}>ยกเลิกทั้งใบ</button>
        </div>
      )}
      {mode === "cancel" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!line) return setError("เลือกรายการที่จะยกเลิก");
            if (!(Number(quantity) > 0) || Number(quantity) > Number(line.open_quantity)) return setError(`ยกเลิกได้มากกว่า 0 และไม่เกิน ${formatQty(line.open_quantity)}`);
            if (!reason.trim()) return setError("กรุณาระบุเหตุผล");
            send("cancel_po_remaining", { p_line_id: line.id, p_version: po.version, p_quantity: quantity.trim(), p_reason: reason.trim() }, "cancelled");
          }}
          className="rounded-[12px] border border-[#f1d9a6] bg-[#fffbf0] p-4"
          noValidate
        >
          <p className="text-sm font-bold text-ink">ยกเลิกยอดที่ยังไม่เอาแล้ว</p>
          <p className="text-xs text-muted">ยอดนี้จะกลับไปเป็น &ldquo;ยังไม่ได้สั่งซื้อ&rdquo; และใบสั่งซื้อเป็น Rev.{po.revision_no + 1}</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-[2fr_1fr]">
            <div>
              <label htmlFor="cancel-line" className={label}>รายการ *</label>
              <select id="cancel-line" value={lineId} onChange={(e) => { const l = open.find((x) => x.id === e.target.value); setLineId(e.target.value); setQuantity(l ? String(Number(l.open_quantity)) : ""); setError(""); }} className={`${control} mt-1`}>
                <option value="">เลือกรายการ</option>
                {open.map((l) => <option key={l.id} value={l.id}>{l.line_no}. {firstLine(l.description)} (ค้าง {formatQty(l.open_quantity)} {l.basis === "amount" ? po.currency : l.unit ?? ""})</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="cancel-qty" className={label}>{line?.basis === "amount" ? "มูลค่าที่ยกเลิก *" : "จำนวนที่ยกเลิก *"}</label>
              <input id="cancel-qty" inputMode="decimal" value={quantity} onChange={(e) => { setQuantity(e.target.value); setError(""); }} className={`${control} mt-1`} />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="cancel-reason" className={label}>เหตุผล *</label>
              <input id="cancel-reason" value={reason} maxLength={1000} onChange={(e) => { setReason(e.target.value); setError(""); }} className={`${control} mt-1`} />
            </div>
          </div>
          {error && <p role="alert" className={`${alertBox} mt-3`}>{error}</p>}
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={busy} className={btnDanger}>ยืนยันยกเลิกยอดนี้</button>
            <button type="button" onClick={() => show(null)} className={btnSecondary}>ไม่ยกเลิก</button>
          </div>
        </form>
      )}
      {mode === "void" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft && !reason.trim()) return setError("กรุณาระบุเหตุผล");
            send("void_purchase_order", { p_id: po.id, p_version: po.version, p_reason: reason.trim() || null }, "voided");
          }}
          className="rounded-[12px] border border-[#f3c9c5] bg-[#fff7f6] p-4"
          noValidate
        >
          <p className="text-sm font-bold text-ink">{draft ? "ทิ้งฉบับร่างนี้" : "ยกเลิกใบสั่งซื้อทั้งใบ"}</p>
          <p className="text-xs text-muted">{draft ? "ยังดูย้อนหลังได้ แต่นำกลับมาใช้ไม่ได้" : "ทุกรายการกลับไปเป็น “ยังไม่ได้สั่งซื้อ” · เลขที่นี้จะไม่ถูกใช้ซ้ำ · นำกลับมาไม่ได้"}</p>
          <label htmlFor="void-reason" className={`${label} mt-2 block`}>เหตุผล{draft ? " (ถ้ามี)" : " *"}</label>
          <input id="void-reason" value={reason} maxLength={1000} onChange={(e) => { setReason(e.target.value); setError(""); }} className={`${control} mt-1`} />
          {error && <p role="alert" className={`${alertBox} mt-3`}>{error}</p>}
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={busy} className={btnDanger}>{draft ? "ทิ้งฉบับร่าง" : "ยืนยันยกเลิกทั้งใบ"}</button>
            <button type="button" onClick={() => show(null)} className={btnSecondary}>ไม่ยกเลิก</button>
          </div>
        </form>
      )}
    </div>
  );
}
