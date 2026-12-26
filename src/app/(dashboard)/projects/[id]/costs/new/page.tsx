import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { getActiveProductsWithCost } from "@/lib/queries/products";
import { COST_SOURCES, type CostSource, type Costing } from "@/lib/costing";
import { PageHeading, linkText } from "../../../ui";
import { CostForm, type SupplierItem } from "../CostForm";

export const dynamic = "force-dynamic";

export default async function NewCostPage(
  props: { params: Promise<{ id: string }>; searchParams: Promise<{ source?: string; line?: string }> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  // costs are admin-only (also enforced by the database functions and RLS)
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${params.id}`);
  const source: CostSource = COST_SOURCES.includes(searchParams.source as CostSource) ? (searchParams.source as CostSource) : "supplier";

  const supabase = createClient();
  const [{ data: project }, costing, items, products] = await Promise.all([
    supabase.from("projects_mf").select("id, project_code, name").eq("id", params.id).maybeSingle(),
    supabase.rpc("get_project_costing", { p_project_id: params.id }),
    source === "supplier" ? supabase.rpc("get_cost_supplier_items", { p_project_id: params.id }) : null,
    source === "stock" ? getActiveProductsWithCost().catch(() => undefined) : [],
  ]);
  if (!project) notFound();
  const failed = costing.error || items?.error || !products;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={`/projects/${params.id}?tab=cost`} className={linkText}>← กลับไปที่ต้นทุนและกำไร</Link>
      <PageHeading eyebrow={<span className="font-mono">{project.project_code}</span>} title="เพิ่มต้นทุน" sub={`${project.name} · ประมาณการก่อน VAT ไม่กระทบสต็อก`} />
      {failed ? (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">โหลดข้อมูลไม่สำเร็จ — ลองรีเฟรชหน้าอีกครั้ง</p>
      ) : (
        <CostForm
          key={source} // each source starts with an empty form
          projectId={params.id}
          source={source}
          costing={costing.data as Costing}
          supplierItems={(items?.data ?? []) as SupplierItem[]}
          products={products ?? []}
          presetLine={searchParams.line}
        />
      )}
    </div>
  );
}
