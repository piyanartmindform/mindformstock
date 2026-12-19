import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import {
  PROJECT_STATUSES,
  PROJECT_STATUS_BADGE,
  PROJECT_STATUS_LABEL,
  OPEN_PROJECT_STATUSES,
  dueState,
  formatProjectDate,
  isProjectStatus,
  type ProjectStatus,
} from "@/lib/projects";

export const dynamic = "force-dynamic";

type Row = {
  id: string;
  project_code: string;
  name: string;
  status: ProjectStatus;
  start_date: string | null;
  target_delivery_date: string | null;
  updated_at: string;
  responsible_user_id: string | null;
  customer: { name: string } | null;
};

export default async function ProjectsPage({ searchParams }: { searchParams: { q?: string; status?: string } }) {
  const q = (searchParams.q ?? "").trim();
  const status = isProjectStatus(searchParams.status) ? searchParams.status : "";
  const supabase = createClient();
  const role = await getCurrentUserRole();
  const isAdmin = role === "admin";

  let query = supabase
    .from("projects_mf")
    .select(
      "id, project_code, name, status, start_date, target_delivery_date, updated_at, responsible_user_id, customer:customers_mf(name)"
    )
    .limit(500);
  if (status) query = query.eq("status", status);
  const [{ data, error }, { data: directory }] = await Promise.all([query, supabase.rpc("mf_user_directory")]);
  const userName = new Map<string, string>(
    ((directory ?? []) as { id: string; full_name: string | null }[]).map((u) => [u.id, u.full_name ?? "-"])
  );
  const responsibleName = (p: Row) => (p.responsible_user_id ? userName.get(p.responsible_user_id) ?? "-" : "-");

  const needle = q.toLowerCase();
  const rows = ((data ?? []) as unknown as Row[])
    .filter(
      (p) =>
        !needle ||
        p.project_code.toLowerCase().includes(needle) ||
        p.name.toLowerCase().includes(needle) ||
        (p.customer?.name ?? "").toLowerCase().includes(needle)
    )
    .sort((a, b) => {
      // open projects first, nearest due date first (no date last); finished ones by last update
      const aOpen = OPEN_PROJECT_STATUSES.includes(a.status);
      const bOpen = OPEN_PROJECT_STATUSES.includes(b.status);
      if (aOpen !== bOpen) return aOpen ? -1 : 1;
      if (aOpen) {
        const ad = a.target_delivery_date ?? "9999-12-31";
        const bd = b.target_delivery_date ?? "9999-12-31";
        if (ad !== bd) return ad < bd ? -1 : 1;
      }
      return b.updated_at.localeCompare(a.updated_at);
    });

  const filtered = Boolean(q || status);

  return (
    <div className="p-4 max-w-5xl mx-auto w-full space-y-4 pb-24 md:pb-8">
      <div className="pt-2 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">โปรเจกต์</h1>
          <p className="text-gray-500 text-sm">
            {error ? "โหลดข้อมูลไม่สำเร็จ" : `${rows.length} โปรเจกต์${filtered ? " (ตามตัวกรอง)" : ""}`}
          </p>
        </div>
        {isAdmin && (
          <Link
            href="/projects/new"
            className="hidden md:inline-flex h-12 items-center rounded-xl bg-brand px-4 font-medium text-white hover:bg-brand-600"
          >
            + สร้างโปรเจกต์
          </Link>
        )}
      </div>

      <form method="get" className="flex flex-col gap-2 sm:flex-row">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="ค้นหารหัส ชื่อโปรเจกต์ หรือชื่อลูกค้า"
          aria-label="ค้นหาโปรเจกต์"
          className="h-12 w-full sm:flex-1 rounded-xl border border-gray-300 bg-white px-4 text-base focus:outline-none focus:ring-2 focus:ring-brand"
        />
        <div className="flex gap-2">
          <select
            name="status"
            defaultValue={status}
            aria-label="กรองสถานะ"
            className="h-12 flex-1 rounded-xl border border-gray-300 bg-white px-3 text-base focus:outline-none focus:ring-2 focus:ring-brand sm:w-48"
          >
            <option value="">ทุกสถานะ</option>
            {PROJECT_STATUSES.map((s) => (
              <option key={s} value={s}>{PROJECT_STATUS_LABEL[s]}</option>
            ))}
          </select>
          <button type="submit" className="h-12 rounded-xl border border-gray-300 bg-white px-4 font-medium text-gray-700 hover:bg-gray-50">
            ค้นหา
          </button>
        </div>
      </form>

      {error ? (
        <Card className="border-red-200 bg-red-50 text-sm text-red-700">
          โหลดรายการโปรเจกต์ไม่สำเร็จ: {error.message} — ลองรีเฟรชหน้าอีกครั้ง
        </Card>
      ) : rows.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-4xl mb-3">📁</p>
          <p className="text-gray-700 font-medium">{filtered ? "ไม่พบโปรเจกต์ที่ตรงกับการค้นหา" : "ยังไม่มีโปรเจกต์"}</p>
          <p className="text-gray-500 text-sm mt-1">
            {filtered ? (
              <Link href="/projects" className="text-brand">ล้างตัวกรอง</Link>
            ) : isAdmin ? (
              "เริ่มจากกด \u201cสร้างโปรเจกต์\u201d แล้วเลือกลูกค้าที่มีอยู่"
            ) : (
              "Admin เป็นผู้สร้างโปรเจกต์"
            )}
          </p>
        </div>
      ) : (
        <>
          {/* mobile / tablet: cards */}
          <div className="space-y-2 lg:hidden">
            {rows.map((p) => {
              const due = dueState(p.target_delivery_date, p.status);
              return (
                <Link key={p.id} href={`/projects/${p.id}`} className="block">
                  <Card className="py-3 active:bg-gray-50">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-mono text-gray-500">{p.project_code}</p>
                      <Badge variant={PROJECT_STATUS_BADGE[p.status]}>{PROJECT_STATUS_LABEL[p.status]}</Badge>
                    </div>
                    <p className="font-medium text-gray-900 mt-1">{p.name}</p>
                    <p className="text-sm text-gray-600">{p.customer?.name ?? "-"}</p>
                    <p className="text-xs text-gray-500 mt-1">
                      กำหนดส่ง {formatProjectDate(p.target_delivery_date)}
                      {p.responsible_user_id ? ` · ${responsibleName(p)}` : ""}
                    </p>
                    {due && <Badge variant={due.tone} className="mt-2">{due.label}</Badge>}
                  </Card>
                </Link>
              );
            })}
          </div>

          {/* desktop: table */}
          <div className="hidden lg:block overflow-hidden rounded-2xl border border-gray-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500">
                <tr>
                  <th className="px-4 py-3 font-medium">รหัส / โปรเจกต์</th>
                  <th className="px-4 py-3 font-medium">ลูกค้า</th>
                  <th className="px-4 py-3 font-medium">สถานะ</th>
                  <th className="px-4 py-3 font-medium">ผู้รับผิดชอบ</th>
                  <th className="px-4 py-3 font-medium">เริ่ม</th>
                  <th className="px-4 py-3 font-medium">กำหนดส่ง</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const due = dueState(p.target_delivery_date, p.status);
                  return (
                    <tr key={p.id} className="border-t border-gray-100 hover:bg-sky-50">
                      <td className="px-4 py-3">
                        <Link href={`/projects/${p.id}`} className="block">
                          <span className="block font-mono text-xs text-gray-500">{p.project_code}</span>
                          <span className="font-medium text-gray-900">{p.name}</span>
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-gray-700">{p.customer?.name ?? "-"}</td>
                      <td className="px-4 py-3">
                        <Badge variant={PROJECT_STATUS_BADGE[p.status]}>{PROJECT_STATUS_LABEL[p.status]}</Badge>
                      </td>
                      <td className="px-4 py-3 text-gray-700">{responsibleName(p)}</td>
                      <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{formatProjectDate(p.start_date)}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="text-gray-700">{formatProjectDate(p.target_delivery_date)}</span>
                        {due && <Badge variant={due.tone} className="ml-2">{due.label}</Badge>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {isAdmin && (
        <div className="md:hidden fixed bottom-16 inset-x-0 p-4 bg-gradient-to-t from-gray-50 via-gray-50">
          <Link
            href="/projects/new"
            className="flex h-12 w-full items-center justify-center rounded-xl bg-brand font-medium text-white active:bg-brand-700"
          >
            + สร้างโปรเจกต์
          </Link>
        </div>
      )}
    </div>
  );
}
