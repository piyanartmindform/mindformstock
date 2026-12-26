import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { PageHeading, linkText } from "../../../../ui";
import { QuotationForm } from "../../QuotationForm";
import type { VatMode } from "@/lib/quotations";

export const dynamic = "force-dynamic";

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export default async function EditQuotationPage(props: { params: Promise<{ id: string; qid: string }> }) {
  const params = await props.params;
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/projects/${params.id}`);

  const supabase = createClient();
  const { data: q } = await supabase
    .from("quotations_mf")
    .select("*, series:quotation_series_mf(name), project:projects_mf(project_code, name), quotation_items_mf(*)")
    .eq("id", params.qid)
    .eq("project_id", params.id)
    .maybeSingle();
  if (!q) notFound();
  const detail = `/projects/${params.id}/quotes/${q.id}`;
  if (q.status !== "draft") redirect(detail);

  const items = ((q.quotation_items_mf ?? []) as any[]).sort((a, b) => a.line_no - b.line_no);
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={detail} className={linkText}>← กลับไปที่ใบเสนอราคา</Link>
      <PageHeading
        eyebrow={<span className="font-mono">{q.project?.project_code}</span>}
        title={`แก้ไขฉบับร่าง · ${q.doc_no} Rev.${q.revision_no}`}
        sub={q.project?.name}
      />
      <QuotationForm
        projectId={params.id}
        quotationId={q.id}
        initialSeriesName={q.series?.name}
        initialHeader={{
          doc_no: q.doc_no,
          doc_date: str(q.doc_date),
          valid_until: str(q.valid_until),
          vat_mode: q.vat_mode as VatMode,
          vat_rate: str(Number(q.vat_rate)),
          discount_amount: Number(q.discount_amount) ? str(Number(q.discount_amount)) : "",
          notes: str(q.notes),
        }}
        initialItems={items.map((i) => ({
          item_code: str(i.item_code),
          description: i.description,
          group_name: str(i.group_name),
          unit: str(i.unit),
          quantity: str(Number(i.quantity)),
          unit_price: str(Number(i.unit_price)),
          line_id: i.line_id ?? null, // project costs follow this id
          discount_amount: Number(i.discount_amount) ? str(Number(i.discount_amount)) : "",
          // material / labour split (Smart Import): kept when the draft is edited
          ...(i.material_unit_price !== null && i.material_unit_price !== undefined
            ? { material_unit_price: str(Number(i.material_unit_price)), labour_unit_price: str(Number(i.labour_unit_price)) }
            : {}),
        }))}
        cancelHref={detail}
      />
    </div>
  );
}
