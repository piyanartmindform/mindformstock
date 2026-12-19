import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { ProjectForm } from "../ProjectForm";

export const dynamic = "force-dynamic";

export default async function NewProjectPage({ searchParams }: { searchParams: { customer?: string } }) {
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
    <div className="p-4 max-w-lg mx-auto w-full">
      <div className="pt-2 mb-6">
        <Link href="/projects" className="text-sm text-brand block mb-2">← โปรเจกต์</Link>
        <h1 className="text-xl font-bold text-gray-900">สร้างโปรเจกต์</h1>
        <p className="text-sm text-gray-500 mt-1">
          เปิดโปรเจกต์หลังลูกค้ายืนยันงาน — รหัสโปรเจกต์จะถูกสร้างให้อัตโนมัติเมื่อบันทึก
        </p>
      </div>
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
      />
    </div>
  );
}
