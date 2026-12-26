import { createClient } from "@/lib/supabase/server";
import { notFound, redirect } from "next/navigation";
import { getCurrentUserRole } from "@/lib/auth";
import { PRODUCT_COLUMNS, getProductCosts } from "@/lib/queries/products";
import { EditProductForm } from "./EditProductForm";

async function getData(id: string) {
  const supabase = createClient();
  const [productRes, categoriesRes] = await Promise.all([
    supabase.from("products_mf").select(PRODUCT_COLUMNS).eq("id", id).single(),
    supabase.from("categories_mf").select("*").order("sort_order"),
  ]);
  if (productRes.error) return null;
  const costs = await getProductCosts([id]); // after the check above: an unknown product is "not found", not a failed cost
  return { product: { ...productRes.data, cost_thb: costs.get(id) ?? null }, categories: categoriesRes.data ?? [] };
}

export default async function EditProductPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/products/${params.id}`);

  const data = await getData(params.id);
  if (!data) notFound();

  return (
    <div className="p-4 max-w-lg mx-auto w-full">
      <div className="pt-2 mb-6">
        <a href={`/products/${params.id}`} className="text-sm text-brand block mb-2">← กลับ</a>
        <h1 className="text-xl font-bold text-gray-900">แก้ไขสินค้า</h1>
      </div>
      <EditProductForm product={data.product} categories={data.categories} />
    </div>
  );
}
