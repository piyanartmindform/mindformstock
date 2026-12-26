import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import type { Costing } from "@/lib/costing";
import { PageHeading, linkText } from "../../../../../ui";
import { CompareSetForm } from "../../CompareSetForm";

export const dynamic = "force-dynamic";

export default async function EditComparePage(props: { params: Promise<{ id: string; setId: string }> }) {
  const params = await props.params;
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${params.id}`);
  const { data, error } = await createClient().rpc("get_project_costing", { p_project_id: params.id });
  if (error) throw new Error("โหลดต้นทุนไม่สำเร็จ");
  const costing = data as Costing;
  const set = costing.sets.find((s) => s.id === params.setId);
  if (!set) notFound();

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 px-3 pb-28 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={`/projects/${params.id}/costs/compare/${set.id}`} className={linkText}>← กลับไปที่เทียบราคา</Link>
      <PageHeading eyebrow="เทียบราคา" title="แก้ไขชุดเทียบราคา" sub="ต้นทุนที่ไม่อยู่ในชุดจะนับรวมในต้นทุนตามปกติ" />
      <CompareSetForm
        key={costing.cost_revision}
        projectId={params.id}
        costing={costing}
        setId={set.id}
        initialName={set.name}
        initialMembers={Object.fromEntries(costing.costs.filter((c) => c.compare_set_id === set.id).map((c) => [c.id, c.option_no!]))}
      />
    </div>
  );
}
