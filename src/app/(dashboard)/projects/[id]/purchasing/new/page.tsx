import Link from "next/link";
import { PageHeading, linkText } from "../../../ui";
import { PurchaseOrderForm } from "../PurchaseOrderForm";
import { loadPoForm } from "../load";

export const dynamic = "force-dynamic";

export default async function NewPurchaseOrderPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ cost?: string }> }) {
  const [{ id }, { cost }] = await Promise.all([props.params, props.searchParams]);
  const { plan, suppliers, files } = await loadPoForm(id);
  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 px-3 pb-36 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={`/projects/${id}?tab=purchasing`} className={linkText}>← กลับไปที่จัดซื้อ</Link>
      <PageHeading eyebrow="จัดซื้อ" title="สร้างใบสั่งซื้อ" sub="บันทึกเป็นฉบับร่างก่อน แล้วตรวจและยืนยันสั่งซื้อในหน้าถัดไป" />
      <PurchaseOrderForm projectId={id} costs={plan.costs} suppliers={suppliers} files={files} preselect={cost} />
    </div>
  );
}
