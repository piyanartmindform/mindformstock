import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { allowedAiModes } from "@/lib/aiExtract";
import { readerModel } from "@/lib/aiOpenAI";
import { AiSwitch, type AiStatus } from "./AiSwitch";

export const dynamic = "force-dynamic";

// Settings › AI อ่านเอกสาร (admin): turn AI reading of PDF/photo documents on or off, and see this month's spend.
// The switch is stored in the database (runtime_settings_mf, every change audited). Budget, quota and size limits
// are set by the system owner in the database only.
export default async function AiSettingsPage() {
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect("/settings");
  const supabase = createClient();
  const { data, error } = await supabase.rpc("get_ai_reading_status");
  const allowed = allowedAiModes();
  return (
    <div className="mx-auto w-full max-w-lg space-y-6 p-4">
      <div className="pt-2">
        <Link href="/settings" className="text-sm font-semibold text-[#1676a8] hover:underline">← ตั้งค่า</Link>
        <h1 className="mt-1 text-xl font-bold text-gray-900">AI อ่านเอกสาร</h1>
        <p className="text-sm text-gray-500">อ่านใบเสนอราคา PDF/รูปภาพ เป็นตารางให้ตรวจก่อนนำเข้า (เฉพาะ Admin กดอ่านเอง)</p>
      </div>
      {error || !data ? (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#8e2f2a]">โหลดสถานะไม่สำเร็จ</p>
      ) : (
        <AiSwitch status={data as AiStatus} appLive={allowed.includes("live")} appMock={allowed.includes("mock")} model={readerModel()} />
      )}
    </div>
  );
}
