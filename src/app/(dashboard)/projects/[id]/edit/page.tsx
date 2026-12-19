import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { ProjectForm } from "../../ProjectForm";
import type { Project } from "@/types/database";

export const dynamic = "force-dynamic";

export default async function EditProjectPage({ params }: { params: { id: string } }) {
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
    <div className="p-4 max-w-lg mx-auto w-full">
      <div className="pt-2 mb-6">
        <Link href={`/projects/${project.id}`} className="text-sm text-brand block mb-2">← กลับ</Link>
        <p className="font-mono text-xs text-gray-500">{project.project_code}</p>
        <h1 className="text-xl font-bold text-gray-900">แก้ไขโปรเจกต์</h1>
        <p className="text-sm text-gray-500 mt-1">
          แก้ชื่อโปรเจกต์ที่นี่จะไม่ย้อนไปแก้ชื่อในเอกสาร/ประวัติเดิมที่บันทึกไว้แล้ว
        </p>
      </div>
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
      />
    </div>
  );
}
