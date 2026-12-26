import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { ProjectForm } from "../ProjectForm";
import { PageHeading, Panel, linkText } from "../ui";

export const dynamic = "force-dynamic";

export default async function NewProjectPage(props: { searchParams: Promise<{ customer?: string }> }) {
  const searchParams = await props.searchParams;
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect("/projects");

  const supabase = createClient();
  const [{ data: customers }, { data: users }] = await Promise.all([
    supabase.from("customers_mf").select("id, name").order("name"),
    supabase.rpc("mf_user_directory"),
  ]);

  // Optional preselect when coming from a customer page (?customer=<uuid>)
  const preselect = (customers ?? []).find((c) => c.id === searchParams.customer)?.id ?? "";

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href="/projects" className={linkText}>← โปรเจกต์</Link>
      <PageHeading
        eyebrow="PROJECTS / NEW"
        title="สร้างโปรเจกต์"
        sub="เปิดโปรเจกต์หลังลูกค้ายืนยันงาน — รหัสโปรเจกต์จะถูกสร้างให้อัตโนมัติเมื่อบันทึก"
      />
      <Panel>
      <ProjectForm
        customers={customers ?? []}
        users={users ?? []}
        initial={{
          customer_id: preselect,
          name: "",
          status: "preparing",
          start_date: "",
          target_delivery_date: "",
          responsible_user_id: "",
          notes: "",
        }}
        cancelHref="/projects"
      />
      </Panel>
    </div>
  );
}
