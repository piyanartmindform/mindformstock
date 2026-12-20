"use client";

// First step for a PDF/photo: read it into a table of items (Phase 2C: the mock reader, enabled only outside
// Production with MF_AI_MODE=mock). Nothing is created; the result is reviewed on the next screen.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { btnPrimary, btnSecondary } from "../../../../ui";

export function ReadDocument({ documentId, fileName, cancelHref }: { documentId: string; fileName: string; cancelHref: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // one id per visit: pressing again after a dropped connection returns the same result, not a second one
  const [requestId] = useState(() => crypto.randomUUID());

  async function read() {
    if (busy) return;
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
      <p className="mt-3 rounded-[9px] border border-[#f1d9a6] bg-[#fff8e8] px-3 py-2 text-sm text-[#6b4a07]">
        <span className="font-semibold">โหมดทดสอบ: ข้อมูลจำลอง</span> — ยังไม่ได้เปิดใช้ AI จริง ระบบไม่ได้อ่านไฟล์และไม่ได้ส่งไฟล์ออกนอกระบบ
        ผลที่ได้เป็นรายการตัวอย่างสำหรับทดสอบขั้นตอนเท่านั้น
      </p>
      {error && (
        <p role="alert" className="mt-3 rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#8e2f2a]">{error}</p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Link href={cancelHref} className={btnSecondary}>ยกเลิก</Link>
        <button type="button" onClick={read} disabled={busy} className={btnPrimary}>
          {busy ? "กำลังอ่าน…" : "อ่านข้อมูล (จำลอง)"}
        </button>
      </div>
    </section>
  );
}
