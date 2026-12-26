import { createClient } from "@/lib/supabase/server";
import { loadAllPages, loadByIds } from "@/lib/loadAll";
import type { Category } from "@/types/database";

// Every product column except cost_thb: signed-in users have no direct access to it, so `*` on products_mf is refused.
export const PRODUCT_COLUMNS =
  "id, category_id, name, model, brand, supplier, description, unit, min_stock_level, default_warranty_months, current_stock, image_urls, is_active, created_at, updated_at";

/** Cost prices (THB) of these products, admin only: the database refuses everyone else. Throws unless every product got an answer. */
export async function getProductCosts(ids: string[]): Promise<Map<string, number | null>> {
  const supabase = createClient();
  return loadByIds(ids, async (part) => {
    const { data, error } = await supabase.rpc("get_product_costs", { p_ids: part });
    if (error) throw new Error("โหลดราคาต้นทุนไม่สำเร็จ");
    return (data as { product_id: string; cost_thb: number | null }[]).map((c) => [c.product_id, c.cost_thb]);
  });
}

export type ProductWithCost = {
  id: string; name: string; model: string | null; unit: string; current_stock: number; cost_thb: number | null; categories_mf: { name: string } | null;
};

/** Every active product with its cost price, by name. Admin only, throws when anything is missing. */
export async function getActiveProductsWithCost(): Promise<ProductWithCost[]> {
  const supabase = createClient();
  const products = await loadAllPages<any>((from, to) =>
    supabase
      .from("products_mf")
      .select("id, name, model, unit, current_stock, categories_mf(name)", { count: "exact" })
      .eq("is_active", true)
      .order("name")
      .order("id")
      .range(from, to)
  );
  const costs = await getProductCosts(products.map((p) => p.id));
  return products.map((p) => ({ ...p, cost_thb: costs.get(p.id) ?? null }));
}

export async function getCategories(): Promise<Category[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("categories_mf")
    .select("*")
    .order("sort_order");
  if (error) throw error;
  return data ?? [];
}
