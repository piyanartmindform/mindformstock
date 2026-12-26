import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { PageHeading, linkText } from "../../../ui";
import { QuotationForm } from "../QuotationForm";

export const dynamic = "force-dynamic";

export default async function NewQuotationPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/projects/${params.id}`);

  const supabase = createClient();
  const { data: project } = await supabase
    .from("projects_mf")
    .select("id, project_code, name, customer:customers_mf(name)")
    .eq("id", params.id)
    .maybeSingle<{ id: string; project_code: string; name: string; customer: { name: string } | null }>();
  if (!project) notFound();

  const back = `/projects/${project.id}?tab=quotes`;
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={back} className={linkText}>← กลับไปที่ใบเสนอราคาของโปรเจกต์</Link>
      <PageHeading
        eyebrow={<span className="font-mono">{project.project_code}</span>}
        title="บันทึกใบเสนอราคา"
        sub={`${project.name} · ${project.customer?.name ?? "-"} — บันทึกเป็นฉบับร่างก่อน แล้วกดยืนยันเมื่อลูกค้าตกลง`}
      />
      <QuotationForm
        projectId={project.id}
        initialHeader={{ doc_no: "", doc_date: "", valid_until: "", vat_mode: "exclusive", vat_rate: "7", discount_amount: "", notes: "" }}
        initialItems={[]}
        cancelHref={back}
      />
    </div>
  );
}
