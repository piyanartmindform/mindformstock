import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { poName, type PurchaseOrder } from "@/lib/purchasing";
import { PageHeading, linkText } from "../../../../ui";
import { PurchaseOrderForm } from "../../PurchaseOrderForm";
import { loadPoForm } from "../../load";

export const dynamic = "force-dynamic";

export default async function EditPurchaseOrderPage(props: { params: Promise<{ id: string; poId: string }> }) {
  const { id, poId } = await props.params;
  const { plan, suppliers, files } = await loadPoForm(id);
  const { data, error } = await createClient().rpc("get_purchase_order", { p_id: poId });
  if (error) throw new Error("โหลดใบสั่งซื้อไม่สำเร็จ");
  const po = data as PurchaseOrder | null;
  if (!po || po.project_id !== id) notFound();
  const back = `/projects/${id}/purchasing/${poId}`;
  if (po.status === "void") redirect(back);
  const issued = po.status === "issued";
  // the paper in use may have been filed under a type that isn't listed any more
  const list = po.document_id && !files.some((f) => f.id === po.document_id) ? [{ id: po.document_id, file_name: po.file_name ?? "ไฟล์เดิม" }, ...files] : files;
  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 px-3 pb-36 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={back} className={linkText}>← กลับไปที่ใบสั่งซื้อ</Link>
      <PageHeading
        eyebrow="จัดซื้อ"
        title={issued ? `แก้ ${poName(po)} เป็น Rev.${po.revision_no + 1}` : "แก้ฉบับร่าง"}
        sub={issued ? "ฉบับเดิมยังเก็บไว้ · เลขที่ Supplier และสกุลเงินเปลี่ยนไม่ได้ · ถ้าไม่เอาบางรายการแล้ว ให้ยกเลิกยอดค้างในหน้าใบสั่งซื้อ" : "ฉบับร่างยังไม่นับเป็นสั่งซื้อ"}
      />
      <PurchaseOrderForm key={po.version} projectId={id} costs={plan.costs} suppliers={suppliers} files={list} po={po} />
    </div>
  );
}
