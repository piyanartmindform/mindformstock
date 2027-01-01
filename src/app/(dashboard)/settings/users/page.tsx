import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAuthUser, getCurrentUserRole } from "@/lib/auth";
import { UserManager } from "./UserManager";

export default async function UsersPage() {
  const user = await getAuthUser();
  if (!user) redirect("/login");

  const role = await getCurrentUserRole();
  if (role !== "admin") {
    redirect("/settings");
  }

  const adminClient = createAdminClient();
  const { data: profiles } = await adminClient
    .from("profiles_mf")
    .select("*")
    .order("created_at", { ascending: true });

  const { data: allowlist, error: allowlistError } = await adminClient.from("mf_authorized_users").select("user_id");
  if (allowlistError) throw new Error("โหลดรายชื่อผู้มีสิทธิ์ไม่สำเร็จ");
  const allowedIds = new Set(allowlist.map((a) => a.user_id));

  const { data: authUsers } = await adminClient.auth.admin.listUsers({ perPage: 1000 });
  const emailById = new Map(authUsers?.users.map((u) => [u.id, u.email ?? ""]));

  const users = (profiles ?? []).map((p) => ({
    id: p.id,
    role: p.role,
    full_name: p.full_name,
    created_at: p.created_at,
    email: emailById.get(p.id) ?? "",
    allowed: allowedIds.has(p.id),
  }));

  return (
    <div className="p-4 space-y-6 max-w-lg mx-auto w-full">
      <div className="pt-2">
        <h1 className="text-xl font-bold text-gray-900">จัดการ User</h1>
      </div>
      <UserManager initialUsers={users} currentUserId={user.id} />
    </div>
  );
}
