"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/Button";
import { useLogout } from "./navConfig";

// Shown instead of every signed-in page when the account is not on the allowlist. The database already hides all
// rows from it; without this screen the pages just look empty (0 products), as if the data were gone.
export function NoAccess({ email }: { email: string | undefined }) {
  const logout = useLogout();
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");

  async function switchAccount() {
    setError("");
    setSwitching(true);
    const supabase = createClient();
    await supabase.auth.signOut({ scope: "local" });
    // select_account: without it Google signs the same account in again and never offers the others
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/auth/callback`, queryParams: { prompt: "select_account" } },
    });
    if (error) {
      setError("เปิดหน้าเลือกบัญชีไม่สำเร็จ กรุณาลองใหม่");
      setSwitching(false);
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 flex flex-col items-center justify-center px-4">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-sm border border-gray-100 p-6 flex flex-col gap-4 text-center">
        <div className="w-12 h-12 rounded-xl bg-brand flex items-center justify-center text-white font-bold text-xl mx-auto">M</div>
        <h1 className="text-xl font-bold text-gray-900">บัญชีนี้ไม่มีสิทธิ์ใช้งาน</h1>
        {email && (
          <p className="text-base md:text-sm text-gray-600">
            คุณเข้าสู่ระบบด้วย <span className="font-medium text-gray-900 break-all">{email}</span>
          </p>
        )}
        <p className="text-base md:text-sm text-gray-600">ข้อมูลในระบบไม่ได้หาย กรุณาใช้บัญชีที่ได้รับสิทธิ์ หรือติดต่อผู้ดูแลระบบเพื่อขอสิทธิ์</p>
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        <Button fullWidth loading={switching} onClick={switchAccount}>เลือกบัญชี Google อื่น</Button>
        <Button variant="secondary" fullWidth disabled={switching} onClick={logout}>ออกจากระบบ</Button>
      </div>
    </main>
  );
}
