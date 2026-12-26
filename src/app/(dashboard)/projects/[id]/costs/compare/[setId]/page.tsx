import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import type { Costing } from "@/lib/costing";
import { PageHeading, btnSecondary, linkText } from "../../../../ui";
import { CompareOptions } from "./CompareOptions";

export const dynamic = "force-dynamic";

// One price comparison: a card per option, and what the whole project earns with each. Admin only (also in the database).
export default async function ComparePage(props: { params: Promise<{ id: string; setId: string }> }) {
  const params = await props.params;
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${params.id}`);
  const { data, error } = await createClient().rpc("get_project_costing", { p_project_id: params.id });
  if (error) throw new Error("โหลดต้นทุนไม่สำเร็จ");
  const costing = data as Costing;
  const set = costing.sets.find((s) => s.id === params.setId);
  if (!set) notFound(); // unknown, closed, or another project's

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-28 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={`/projects/${params.id}?tab=cost`} className={linkText}>← กลับไปที่ต้นทุนและกำไร</Link>
      <PageHeading
        eyebrow="เทียบราคา"
        title={set.name}
        sub="นับเฉพาะทางที่เลือก ทางอื่นเก็บไว้เปรียบเทียบ · ก่อน VAT เป็นบาท"
        actions={<Link href={`/projects/${params.id}/costs/compare/${set.id}/edit`} className={btnSecondary}>แก้ไขชุด</Link>}
      />
      <CompareOptions key={costing.cost_revision} projectId={params.id} costing={costing} set={set} />
    </div>
  );
}
