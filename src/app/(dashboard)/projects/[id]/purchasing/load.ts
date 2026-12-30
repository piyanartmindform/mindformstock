import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import type { Purchasing, Supplier } from "@/lib/purchasing";
import type { PoFile } from "./PurchaseOrderForm";

// what the PO form needs (admin only; the database checks it again)
export async function loadPoForm(projectId: string) {
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${projectId}`);
  const supabase = createClient();
  const [plan, suppliers, files] = await Promise.all([
    supabase.rpc("get_project_purchasing", { p_project_id: projectId }),
    supabase.from("suppliers_mf").select("id, name, tax_id, branch, address, contact_name, phone, email, is_active, version").order("name"),
    supabase.from("project_documents_mf").select("id, file_name").eq("project_id", projectId).in("doc_type", ["purchase_order", "other"]).is("quotation_id", null).is("archived_at", null).order("created_at", { ascending: false }),
  ]);
  if (plan.error || suppliers.error || files.error) throw new Error("โหลดข้อมูลจัดซื้อไม่สำเร็จ");
  return { plan: plan.data as Purchasing, suppliers: suppliers.data as Supplier[], files: files.data as PoFile[] };
}
