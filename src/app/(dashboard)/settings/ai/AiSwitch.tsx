"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";

export type AiStatus = {
  mode: "off" | "mock" | "live";
  environment: "production" | "test";
  monthly_budget_usd: number;
  month_spent_usd: number;
  month_held_usd: number;
  month_reads: number;
  daily_reads_per_user: number;
  my_reads_today: number;
  max_pages: number;
  max_bytes: number;
  last_change: { from: string; to: string; at: string; reason: string | null } | null;
};

const MODE_LABEL: Record<AiStatus["mode"], string> = { off: "ปิด", live: "เปิด (OpenAI)", mock: "ข้อมูลจำลอง (ทดสอบ)" };
// costs are fractions of a cent: 4 decimals below one dollar
const usd = (n: number) => `$${Number(n) < 1 ? Number(n).toFixed(4) : Number(n).toFixed(2)}`;

export function AiSwitch({ status, appLive, appMock, model }: { status: AiStatus; appLive: boolean; appMock: boolean; model: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const on = status.mode === "live";

  async function setMode(mode: AiStatus["mode"]) {
    if (busy) return;
    const ask = mode === "live" ? "เปิดการอ่านเอกสารด้วย AI? ไฟล์ที่ Admin กดอ่านจะถูกส่งทั้งไฟล์ (รวมข้อมูลลูกค้าที่พิมพ์ในเอกสาร) ไปยัง OpenAI และมีค่าใช้จ่ายตามจริง" : "ปิดการอ่านเอกสารด้วย AI?";
    if (!window.confirm(ask)) return;
    setBusy(true);
    setError("");
    const { error: e } = await createClient().rpc("set_ai_extract_mode", { p_mode: mode, p_reason: null });
    setBusy(false);
    if (e) return setError(friendlyDbError(e));
    router.refresh();
  }

  const spentPct = status.monthly_budget_usd > 0 ? Math.min(100, (Number(status.month_spent_usd) / Number(status.monthly_budget_usd)) * 100) : 100;
  return (
    <div className="space-y-4">
      <section className="rounded-[14px] border border-gray-200 bg-white p-4" aria-labelledby="ai-state">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 id="ai-state" className="text-sm font-semibold text-gray-900">สถานะ</h2>
            <p className="text-lg font-bold" data-testid="ai-mode">
              <span aria-hidden className={on ? "text-[#22C55E]" : "text-gray-400"}>● </span>
              {MODE_LABEL[status.mode]}
            </p>
          </div>
          {on ? (
            <button type="button" onClick={() => setMode(appMock ? "mock" : "off")} disabled={busy} className="h-12 rounded-[10px] border border-gray-300 px-4 text-sm font-semibold md:h-10">
              ปิด AI
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setMode("live")}
              disabled={busy || !appLive}
              className="h-12 rounded-[10px] bg-[#2B9ED4] px-4 text-sm font-semibold text-white disabled:opacity-50 md:h-10"
            >
              เปิด AI
            </button>
          )}
        </div>
        {!appLive && (
          <p className="mt-2 text-sm text-gray-600">ระบบนี้ยังไม่ได้ตั้งค่า API ของ AI (ผู้ดูแลระบบต้องตั้งค่าใน Vercel ก่อน) จึงเปิดไม่ได้</p>
        )}
        {appLive && model && <p className="mt-2 text-xs text-gray-500">โมเดล: {model}</p>}
        {error && <p role="alert" className="mt-2 text-sm text-[#8e2f2a]">{error}</p>}
        {status.last_change && (
          <p className="mt-2 text-xs text-gray-500">
            เปลี่ยนล่าสุด {new Date(status.last_change.at).toLocaleString("th-TH")} · {MODE_LABEL[status.last_change.from as AiStatus["mode"]] ?? status.last_change.from} → {MODE_LABEL[status.last_change.to as AiStatus["mode"]] ?? status.last_change.to}
          </p>
        )}
      </section>

      <section className="rounded-[14px] border border-gray-200 bg-white p-4" aria-labelledby="ai-cost">
        <h2 id="ai-cost" className="text-sm font-semibold text-gray-900">ค่าใช้จ่ายเดือนนี้</h2>
        <p className="mt-1 text-lg font-bold" data-testid="ai-spent">{usd(status.month_spent_usd)} <span className="text-sm font-normal text-gray-500">จากงบ {usd(status.monthly_budget_usd)}</span></p>
        <div className="mt-2 h-2 rounded-full bg-gray-100" role="progressbar" aria-valuenow={Math.round(spentPct)} aria-valuemin={0} aria-valuemax={100} aria-label="ใช้งบไปแล้ว">
          <div className={`h-2 rounded-full ${spentPct >= 90 ? "bg-[#EF4444]" : spentPct >= 70 ? "bg-[#F59E0B]" : "bg-[#2B9ED4]"}`} style={{ width: `${spentPct}%` }} />
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
          <div><dt className="text-xs text-gray-500">อ่านเดือนนี้</dt><dd>{status.month_reads} ครั้ง</dd></div>
          <div><dt className="text-xs text-gray-500">วันนี้ (ของคุณ)</dt><dd>{status.my_reads_today} / {status.daily_reads_per_user} ครั้ง</dd></div>
          <div><dt className="text-xs text-gray-500">ไฟล์ละไม่เกิน</dt><dd>{status.max_pages} หน้า · {Math.round(status.max_bytes / 1048576)} MB</dd></div>
        </dl>
        {Number(status.month_held_usd) > 0 && (
          <p className="mt-2 text-xs text-[#8f5c05]" data-testid="ai-held">
            รวมยอดที่กันไว้ {usd(status.month_held_usd)} ของการอ่านที่ยังไม่จบ ไม่ได้รับคำตอบ หรือ OpenAI ขัดข้อง (ไม่ทราบค่าใช้จ่ายจริง)
          </p>
        )}
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-gray-500" data-testid="ai-cost-rules">
          <li>ก่อนอ่าน ระบบกันงบไว้ตามค่าประมาณสูงสุดของไฟล์นั้น (ตามจำนวนหน้า) ถ้างบเดือนนี้ไม่พอจะไม่ส่งไฟล์ · PDF ที่ตรวจจำนวนหน้าไม่ได้จะไม่ถูกส่ง</li>
          <li>หลังอ่าน บันทึกค่าใช้จ่ายจริงจากจำนวน token ที่ OpenAI แจ้ง × ราคาของโมเดล (ปกติต่ำกว่ายอดที่กันไว้มาก) · OpenAI ไม่รับคำขอ (HTTP 4xx) = ไม่มีค่าใช้จ่าย · OpenAI ขัดข้อง (HTTP 5xx) หรือไม่ได้รับคำตอบ = นับยอดที่กันไว้</li>
          <li>ยอดที่กันไว้เป็นค่าประมาณ ไฟล์ที่ตัวอักษรแน่นมากอาจมีค่าใช้จ่ายจริงสูงกว่าเล็กน้อย จึงควรตั้งวงเงินในบัญชี OpenAI ไว้ด้วย · ระบบนับเดือนตามเวลาไทย ส่วน OpenAI นับตามเวลา UTC ยอดใกล้สิ้นเดือนจึงอาจต่างกันเล็กน้อย</li>
          <li>ปรับงบและโควตาได้โดยผู้ดูแลฐานข้อมูลเท่านั้น</li>
        </ul>
      </section>
    </div>
  );
}
