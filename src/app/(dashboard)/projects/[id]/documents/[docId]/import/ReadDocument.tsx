"use client";

// First step for a PDF/photo: read it into a table of items. Two readers (chosen by the admin switch in Settings):
//  - live: the WHOLE file is sent to OpenAI, with everything printed on it. The admin is told exactly that and must
//    tick a confirmation before each read (the route refuses a live read without it). This file's page count, what
//    reading it usually costs, what is reserved and what is left this month are shown first; the database refuses
//    the read if the reserve would go over the monthly budget or the daily quota.
//  - mock (test databases only): fixed fake data, the file is not read or sent anywhere.
// Nothing is created; the result is reviewed on the next screen.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { btnPrimary, btnSecondary } from "../../../../ui";

export type LiveInfo = {
  model: string;
  pages: number | null; // null = this PDF's page count could not be read: it is not sent
  typicalLowUsd: number;
  typicalHighUsd: number;
  reserveUsd: number | null;
  spentUsd: number;
  budgetUsd: number;
  readsToday: number;
  readsPerDay: number;
  maxPages: number;
};

const usd = (n: number) => `$${n < 1 ? n.toFixed(4) : n.toFixed(2)}`;

export function ReadDocument({ documentId, fileName, cancelHref, live }: { documentId: string; fileName: string; cancelHref: string; live: LiveInfo | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [agreed, setAgreed] = useState(false);
  // one id per visit: pressing again after a dropped connection returns the same result, never a second paid read
  const [requestId] = useState(() => crypto.randomUUID());

  const left = live ? Math.max(0, live.budgetUsd - live.spentUsd) : 0;
  const blocked = !live
    ? ""
    : live.pages === null
      ? "ตรวจจำนวนหน้าของ PDF นี้ไม่ได้ จึงไม่ส่งไปอ่านด้วย AI (คุมค่าใช้จ่ายและจำนวนหน้าไม่ได้) — ลองสั่งพิมพ์/บันทึกเป็น PDF ใหม่ หรือถ่ายรูปเฉพาะหน้าที่มีรายการ"
      : live.pages > live.maxPages
        ? `ไฟล์นี้มี ${live.pages} หน้า เกินกำหนด ${live.maxPages} หน้า — แยกไฟล์เฉพาะหน้าที่มีรายการ`
        : live.reserveUsd !== null && left < live.reserveUsd
          ? `งบ AI เดือนนี้เหลือไม่พอสำหรับไฟล์นี้ (เหลือ ${usd(left)} ต้องกันไว้ ${usd(live.reserveUsd)})`
          : live.readsToday >= live.readsPerDay
            ? "วันนี้อ่านด้วย AI ครบโควตาแล้ว"
            : "";

  async function read() {
    if (busy || blocked || (live && !agreed)) return;
    setBusy(true);
    setError("");
    const res = await fetch("/api/documents/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ document_id: documentId, request_id: requestId, ...(live ? { confirm_send_file: true } : {}) }),
    }).catch(() => null);
    if (!res?.ok) {
      const body = await res?.json().catch(() => null);
      setBusy(false);
      return setError(body?.error ?? "อ่านข้อมูลไม่สำเร็จ ลองใหม่อีกครั้ง");
    }
    router.refresh();
  }

  return (
    <section className="rounded-[14px] border border-line bg-white p-4" aria-labelledby="read-title">
      <h2 id="read-title" className="mb-0.5 text-base font-bold text-ink md:text-sm">1. อ่านข้อมูลจากเอกสาร</h2>
      <p className="text-sm text-muted">{fileName} · ระบบจะดึงรายการออกมาเป็นตารางให้ตรวจและแก้ก่อน ยังไม่สร้างอะไรจนกว่าจะกดบันทึก</p>
      {live ? (
        <div className="mt-3 space-y-3 text-sm" data-testid="ai-live-info">
          <div className="rounded-[9px] border border-[#f1d9a6] bg-[#fff8e8] px-3 py-2 text-[#6b4a07]" data-testid="ai-send-notice">
            <p className="font-semibold">ไฟล์ทั้งไฟล์จะถูกส่งไปยังผู้ให้บริการภายนอก (OpenAI · {live.model})</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              <li>ส่งตามที่เป็นอยู่ทุกหน้า รวมทุกอย่างที่พิมพ์ในเอกสาร เช่น ชื่อลูกค้า ที่อยู่ เบอร์โทร เลขผู้เสียภาษี ราคา หมายเหตุ ลายเซ็น — ระบบไม่ได้ลบหรือปิดบังข้อมูลใดในไฟล์</li>
              <li>ไม่ส่งข้อมูลอื่นจากระบบ (โปรเจกต์ ลูกค้า ผู้ใช้) · ตั้งค่าไม่ให้ OpenAI เก็บผลการอ่าน · OpenAI ไม่นำข้อมูล API ไปฝึกโมเดล แต่อาจเก็บบันทึกเพื่อตรวจการใช้งานผิดวัตถุประสงค์ได้ไม่เกิน 30 วัน</li>
              <li>ถ้าเอกสารมีข้อมูลที่ไม่ควรส่งออกนอกบริษัท อย่าอ่านด้วย AI — นำเข้าจาก Excel หรือกรอกเองแทน</li>
            </ul>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            <div><dt className="text-xs text-muted">จำนวนหน้า</dt><dd data-testid="ai-pages">{live.pages === null ? "ตรวจไม่ได้" : `${live.pages} หน้า`}</dd></div>
            <div>
              <dt className="text-xs text-muted">ปกติประมาณ</dt>
              <dd className="font-semibold" data-testid="ai-typical">{usd(live.typicalLowUsd)}–{usd(live.typicalHighUsd)}</dd>
            </div>
            <div><dt className="text-xs text-muted">กันงบไว้ก่อนอ่าน</dt><dd data-testid="ai-reserve">{live.reserveUsd === null ? "—" : usd(live.reserveUsd)}</dd></div>
            <div><dt className="text-xs text-muted">อ่านวันนี้ (ของคุณ)</dt><dd>{live.readsToday} / {live.readsPerDay} ครั้ง</dd></div>
            <div className="col-span-2"><dt className="text-xs text-muted">งบเดือนนี้คงเหลือ (เวลาไทย)</dt><dd data-testid="ai-budget-left">{usd(left)} / {usd(live.budgetUsd)}</dd></div>
          </dl>
          <p className="text-xs text-muted">
            ยอดที่กันไว้คือค่าประมาณสูงสุดของไฟล์นี้ หลังอ่านระบบบันทึกค่าใช้จ่ายจริงตามจำนวน token ที่ OpenAI แจ้ง (ปกติต่ำกว่ามาก)
            · ถ้า OpenAI ไม่รับคำขอ ไม่มีค่าใช้จ่าย · ถ้า OpenAI ขัดข้องหรือไม่ได้รับคำตอบ (หมดเวลา) จะนับยอดที่กันไว้ เพราะไม่ทราบว่าถูกคิดเงินหรือไม่
            · ไม่เกิน {live.maxPages} หน้าต่อไฟล์ · AI คัดลอกตัวเลขตามที่พิมพ์ ไม่คำนวณหรือเดาเอง
          </p>
          <label className="flex min-h-[44px] cursor-pointer items-start gap-2 text-ink md:min-h-9">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} disabled={!!blocked} className="mt-0.5 h-5 w-5 shrink-0 accent-[#2B9ED4]" />
            <span>เข้าใจแล้วว่าไฟล์ทั้งไฟล์ (รวมข้อมูลลูกค้าในเอกสาร) จะถูกส่งไปยัง OpenAI และเอกสารนี้ส่งออกนอกบริษัทได้</span>
          </label>
        </div>
      ) : (
        <p className="mt-3 rounded-[9px] border border-[#f1d9a6] bg-[#fff8e8] px-3 py-2 text-sm text-[#6b4a07]">
          <span className="font-semibold">โหมดทดสอบ: ข้อมูลจำลอง</span> — ยังไม่ได้เปิดใช้ AI จริง ระบบไม่ได้อ่านไฟล์และไม่ได้ส่งไฟล์ออกนอกระบบ
          ผลที่ได้เป็นรายการตัวอย่างสำหรับทดสอบขั้นตอนเท่านั้น
        </p>
      )}
      {(error || blocked) && (
        <p role="alert" className="mt-3 rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#8e2f2a]">{error || blocked}</p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Link href={cancelHref} className={btnSecondary}>ยกเลิก</Link>
        <button type="button" onClick={read} disabled={busy || !!blocked || (!!live && !agreed)} className={`${btnPrimary} disabled:cursor-not-allowed disabled:opacity-50`}>
          {busy ? (live ? "กำลังอ่านด้วย AI… (อาจใช้เวลาถึง 1 นาที)" : "กำลังอ่าน…") : live ? "ส่งไฟล์อ่านด้วย AI" : "อ่านข้อมูล (จำลอง)"}
        </button>
      </div>
    </section>
  );
}
