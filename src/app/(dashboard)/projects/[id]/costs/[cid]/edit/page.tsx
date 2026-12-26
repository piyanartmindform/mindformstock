import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { getProductCosts } from "@/lib/queries/products";
import { COST_SOURCE_LABEL, type Costing } from "@/lib/costing";
import { PageHeading, linkText } from "../../../../ui";
import { CostForm, type CostProduct, type SupplierItem } from "../../CostForm";

export const dynamic = "force-dynamic";

export default async function EditCostPage(props: { params: Promise<{ id: string; cid: string }> }) {
  const params = await props.params;
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${params.id}`);

  const supabase = createClient();
  const { data, error } = await supabase.rpc("get_project_costing", { p_project_id: params.id });
  if (error) throw new Error("โหลดต้นทุนไม่สำเร็จ");
  const costing = data as Costing;
  const cost = costing.costs.find((c) => c.id === params.cid);
  if (!cost) notFound(); // unknown, removed, or another project's

  const [items, products, productCosts] = await Promise.all([
    cost.source_type === "supplier" ? supabase.rpc("get_cost_supplier_items", { p_project_id: params.id }) : null,
    cost.product_id ? supabase.from("products_mf").select("id, name, model, unit, current_stock").eq("id", cost.product_id) : null,
    cost.product_id ? getProductCosts([cost.product_id]) : null,
  ]);
  if (items?.error || products?.error) throw new Error("โหลดข้อมูลไม่สำเร็จ");

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={`/projects/${params.id}?tab=cost`} className={linkText}>← กลับไปที่ต้นทุนและกำไร</Link>
      <PageHeading eyebrow={COST_SOURCE_LABEL[cost.source_type]} title="แก้ไขต้นทุน" sub={cost.description.split("\n")[0]} />
      <CostForm
        key={cost.version}
        projectId={params.id}
        source={cost.source_type}
        costing={costing}
        supplierItems={((items?.data ?? []) as SupplierItem[]).filter((i) => i.id === cost.supplier_quote_item_id)}
        products={(products?.data ?? []).map((p): CostProduct => ({ ...p, cost_thb: productCosts?.get(p.id) ?? null }))}
        existing={cost}
      />
    </div>
  );
}
