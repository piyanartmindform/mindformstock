import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import type { Costing } from "@/lib/costing";
import { PageHeading, linkText } from "../../../../ui";
import { ReplaceForm, type NewItem } from "./ReplaceForm";

export const dynamic = "force-dynamic";

// A newer price of the same supplier takes over: which new line does each cost move to? Admin only (also in the database).
export default async function ReplaceSupplierQuotePage(props: { params: Promise<{ id: string; sid: string }> }) {
  const params = await props.params;
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${params.id}`);
  const supabase = createClient();
  const href = `/projects/${params.id}/supplier-quotes/${params.sid}`;
  const { data: sq } = await supabase.from("supplier_quotes_mf").select("id, supplier_name, doc_no, currency, status, supersedes_id").eq("id", params.sid).eq("project_id", params.id).maybeSingle();
  if (!sq) notFound();
  if (sq.status !== "draft" || !sq.supersedes_id) redirect(href);
  const [{ data: old }, costing, items] = await Promise.all([
    supabase.from("supplier_quotes_mf").select("doc_no").eq("id", sq.supersedes_id).maybeSingle(),
    supabase.rpc("get_project_costing", { p_project_id: params.id }),
    supabase.rpc("get_supplier_quote_net", { p_id: sq.id }),
  ]);
  if (costing.error || items.error) throw new Error("โหลดข้อมูลไม่สำเร็จ");
  const c = costing.data as Costing;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-28 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={href} className={linkText}>← กลับไปที่ราคา Supplier</Link>
      <PageHeading
        eyebrow="แทนที่ราคาเดิม"
        title={sq.supplier_name}
        sub={`${old?.doc_no ?? "ไม่มีเลขที่"} → ${sq.doc_no ?? "ไม่มีเลขที่"} · ตรวจว่าต้นทุนแต่ละรายการใช้บรรทัดไหนของฉบับใหม่`}
      />
      <ReplaceForm key={c.cost_revision} projectId={params.id} quoteId={sq.id} currency={sq.currency} costing={c} costs={c.costs.filter((x) => x.supplier_quote_id === sq.supersedes_id)} items={items.data as NewItem[]} />
    </div>
  );
}
