import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { StockOutForm } from "./StockOutForm";

async function getProducts() {
  const supabase = createClient();
  const { data } = await supabase
    .from("products_mf")
    .select("id, name, model, unit, current_stock, default_warranty_months, image_urls, categories_mf(name, sort_order)")
    .eq("is_active", true)
    .order("name");
  return (data ?? []) as any;
}

async function getExpected(id: string) {
  const supabase = createClient();
  const { data } = await supabase
    .from("stock_out_expected_mf")
    .select("id, product_id, expected_quantity, sold_quantity, customer_name, project_name, project_id, status")
    .eq("id", id)
    .maybeSingle();
  return data;
}

// Prefill from a project page shortcut (?project=<uuid>)
async function getProjectPrefill(id: string) {
  const supabase = createClient();
  const { data } = await supabase
    .from("projects_mf")
    .select("id, name, customers_mf(name)")
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  const customer = (data as any).customers_mf?.name as string | undefined;
  return customer ? { id: data.id as string, name: data.name as string, customer } : null;
}

async function getOpenExpectedCount() {
  const supabase = createClient();
  const { count } = await supabase
    .from("stock_out_expected_mf")
    .select("*", { count: "exact", head: true })
    .eq("status", "open");
  return count ?? 0;
}

export default async function NewStockOutPage(
  props: {
    searchParams: Promise<{ product?: string; expected?: string; project?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const [products, openExpectedCount] = await Promise.all([getProducts(), getOpenExpectedCount()]);
  const expected = searchParams.expected ? await getExpected(searchParams.expected) : null;
  const project = !expected && searchParams.project ? await getProjectPrefill(searchParams.project) : null;

  return (
    <div className="p-4 max-w-lg mx-auto w-full">
      <div className="pt-2 mb-6">
        <h1 className="text-xl font-bold text-gray-900">บันทึกขายออก</h1>
        {!expected && openExpectedCount > 0 && (
          <Link href="/stock-out/expected" className="mt-3 flex items-center justify-between gap-2 min-h-12 px-4 py-2 rounded-xl border border-amber-300 bg-amber-50 text-sm font-medium text-amber-900 active:bg-amber-100 md:min-h-10">
            📋 มี {openExpectedCount} รายการรอส่งออกล่วงหน้า — ส่งที่นี่แทน →
          </Link>
        )}
        {!expected && <p className="text-gray-500 text-sm mt-1">บันทึกรายการขายสินค้าออก</p>}
      </div>
      <StockOutForm
        products={products}
        defaultProductId={expected?.product_id ?? searchParams.product}
        expected={expected}
        defaultCustomer={project?.customer}
        defaultProjectId={project?.id}
        defaultProjectName={project?.name}
      />
    </div>
  );
}
