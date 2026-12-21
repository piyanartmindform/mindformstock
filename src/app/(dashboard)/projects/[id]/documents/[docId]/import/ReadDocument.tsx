"use client";

// First step for a PDF/photo: read it into a table of items. Two readers (chosen by the admin switch in Settings):
//  - live: the file is sent to OpenAI. The cost and what is left this month are shown before pressing the button;
//    the database refuses the read if it would go over the monthly budget or the daily quota.
//  - mock (test databases only): fixed fake data, the file is not read or sent anywhere.
// Nothing is created; the result is reviewed on the next screen.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { btnPrimary, btnSecondary } from "../../../../ui";

export type LiveInfo = {
  model: string;
  typicalUsd: number;
  maxUsd: number;
  spentUsd: number;
  budgetUsd: number;
  readsToday: number;
  readsPerDay: number;
  maxPages: number;
};

const usd = (n: number) => `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;

export function ReadDocument({ documentId, fileName, cancelHref, live }: { documentId: string; fileName: string; cancelHref: string; live: LiveInfo | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // one id per visit: pressing again after a dropped connection returns the same result, never a second paid read
  const [requestId] = useState(() => crypto.randomUUID());

  const left = live ? Math.max(0, live.budgetUsd - live.spentUsd) : 0;
  const blocked = live ? (left < live.maxUsd ? "งบ AI เดือนนี้เหลือไม่พอสำหรับการอ่านครั้งนี้" : live.readsToday >= live.readsPerDay ? "วันนี้อ่านด้วย AI ครบโควตาแล้ว" : "") : "";

  async function read() {
    if (busy || blocked) return;
    setBusy(true);
    setError("");
    const res = await fetch("/api/documents/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ document_id: documentId, request_id: requestId }),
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
      <p className="text-sm text-muted">{fileName} · ระบบจะดึงรายการออกมาเป็นตารางให้ตรวจก่อน ยังไม่สร้างอะไรจนกว่าจะกดบันทึก</p>
      {live ? (
        <div className="mt-3 space-y-2 text-sm" data-testid="ai-live-info">
          <p className="rounded-[9px] border border-line bg-[#f6f9fb] px-3 py-2 text-ink">
            ไฟล์นี้จะถูกส่งไปอ่านด้วย AI (OpenAI · {live.model}) เฉพาะตัวไฟล์ ไม่ส่งข้อมูลลูกค้าหรือโปรเจกต์ และไม่ให้ผู้ให้บริการเก็บผลไว้
          </p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
            <div><dt className="text-xs text-muted">ค่าใช้จ่ายโดยประมาณ</dt><dd className="font-semibold">~{usd(live.typicalUsd)}</dd></div>
            <div><dt className="text-xs text-muted">สูงสุดต่อครั้ง</dt><dd>{usd(live.maxUsd)}</dd></div>
            <div><dt className="text-xs text-muted">งบเดือนนี้คงเหลือ</dt><dd data-testid="ai-budget-left">{usd(left)} / {usd(live.budgetUsd)}</dd></div>
            <div><dt className="text-xs text-muted">อ่านวันนี้ (ของคุณ)</dt><dd>{live.readsToday} / {live.readsPerDay} ครั้ง</dd></div>
          </dl>
          <p className="text-xs text-muted">ไม่เกิน {live.maxPages} หน้าต่อไฟล์ · AI คัดลอกตัวเลขตามที่พิมพ์ ไม่คำนวณหรือเดาเอง ตรวจทุกแถวกับต้นฉบับก่อนบันทึก</p>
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
        <button type="button" onClick={read} disabled={busy || !!blocked} className={btnPrimary}>
          {busy ? (live ? "กำลังอ่านด้วย AI… (อาจใช้เวลาถึง 1 นาที)" : "กำลังอ่าน…") : live ? "อ่านด้วย AI" : "อ่านข้อมูล (จำลอง)"}
        </button>
      </div>
    </section>
  );
}
