import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { ProjectForm } from "../../ProjectForm";
import { PageHeading, Panel, linkText } from "../../ui";
import type { Project } from "@/types/database";

export const dynamic = "force-dynamic";

export default async function EditProjectPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/projects/${params.id}`);

  const supabase = createClient();
  const { data: project } = await supabase.from("projects_mf").select("*").eq("id", params.id).maybeSingle<Project>();
  if (!project) notFound();

  const [{ data: customers }, { data: users }, expected, outs, deliveries] = await Promise.all([
    supabase.from("customers_mf").select("id, name").order("name"),
    supabase.rpc("mf_user_directory"),
    supabase.from("stock_out_expected_mf").select("id", { count: "exact", head: true }).eq("project_id", project.id),
    supabase.from("stock_out_mf").select("id", { count: "exact", head: true }).eq("project_id", project.id),
    supabase.from("deliveries_mf").select("id", { count: "exact", head: true }).eq("project_id", project.id),
  ]);
  const hasLinkedRecords = (expected.count ?? 0) + (outs.count ?? 0) + (deliveries.count ?? 0) > 0;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={`/projects/${project.id}`} className={linkText}>← กลับไปที่โปรเจกต์</Link>
      <PageHeading
        eyebrow={<span className="font-mono">{project.project_code}</span>}
        title="แก้ไขโปรเจกต์"
        sub="แก้ชื่อโปรเจกต์ที่นี่จะไม่ย้อนไปแก้ชื่อในเอกสาร/ประวัติเดิมที่บันทึกไว้แล้ว"
      />
      <Panel>
      <ProjectForm
        customers={customers ?? []}
        users={users ?? []}
        hasLinkedRecords={hasLinkedRecords}
        initial={{
          id: project.id,
          project_code: project.project_code,
          customer_id: project.customer_id,
          name: project.name,
          status: project.status,
          start_date: project.start_date ?? "",
          target_delivery_date: project.target_delivery_date ?? "",
          responsible_user_id: project.responsible_user_id ?? "",
          notes: project.notes ?? "",
        }}
        cancelHref={`/projects/${project.id}`}
      />
      </Panel>
    </div>
  );
}
