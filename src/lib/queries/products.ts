import { createClient } from "@/lib/supabase/server";
import type { Category } from "@/types/database";

// Every product column except cost_thb: signed-in users have no direct access to it, so `*` on products_mf is refused.
export const PRODUCT_COLUMNS =
  "id, category_id, name, model, brand, supplier, description, unit, min_stock_level, default_warranty_months, current_stock, image_urls, is_active, created_at, updated_at";

/** Cost prices (THB) by product id, admin only: the database refuses everyone else. Throws, so a failed load is never shown as "no cost". */
export async function getProductCosts(ids?: string[]): Promise<Map<string, number | null>> {
  const { data, error } = await createClient().rpc("get_product_costs", { p_ids: ids ?? null });
  if (error) throw new Error("โหลดราคาต้นทุนไม่สำเร็จ");
  return new Map((data as { product_id: string; cost_thb: number | null }[]).map((c) => [c.product_id, c.cost_thb]));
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
