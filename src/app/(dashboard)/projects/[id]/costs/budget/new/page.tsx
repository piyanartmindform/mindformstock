import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import type { BudgetPreview } from "@/lib/costing";
import { EmptyState, PageHeading, Panel, linkText } from "../../../../ui";
import { BudgetCards, BudgetChanges, BudgetLines } from "../BudgetParts";
import { BudgetConfirm } from "./BudgetConfirm";

export const dynamic = "force-dynamic";

// Everything that goes into the budget, before confirming it. Admin only (also in the database).
export default async function NewBudgetPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${params.id}`);
  const { data, error } = await createClient().rpc("get_budget_preview", { p_project_id: params.id });
  if (error) throw new Error("โหลดงบต้นทุนไม่สำเร็จ");
  const p = data as BudgetPreview;
  const stop = !p.is_complete
    ? "ต้นทุนยังไม่ครบ จึงยังยืนยันงบไม่ได้ ดูสิ่งที่ต้องทำในแท็บต้นทุนและกำไร"
    : p.latest && !p.diff?.changed
      ? `ต้นทุนยังตรงกับงบฉบับ ${p.latest.version} ไม่ต้องยืนยันใหม่`
      : null;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 px-3 pb-28 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={`/projects/${params.id}?tab=cost`} className={linkText}>← กลับไปที่ต้นทุนและกำไร</Link>
      <PageHeading eyebrow="ต้นทุนและกำไร" title={p.latest ? `ยืนยันงบต้นทุนฉบับ ${p.latest.version + 1}` : "ตรวจและยืนยันงบต้นทุน"} sub="ตรวจยอดด้านล่างก่อนยืนยัน · ก่อน VAT เป็นบาท" />
      {stop ? (
        <Panel><EmptyState><p>{stop}</p><Link href={`/projects/${params.id}?tab=cost`} className={`${linkText} mt-2 inline-block`}>ไปที่ต้นทุนและกำไร</Link></EmptyState></Panel>
      ) : (
        <>
          <BudgetCards s={p.snapshot} />
          {p.latest && p.diff && <BudgetChanges d={p.diff} title={`เปลี่ยนจากงบฉบับ ${p.latest.version}`} />}
          <BudgetLines s={p.snapshot} />
          <BudgetConfirm projectId={params.id} preview={p} />
        </>
      )}
    </div>
  );
}
