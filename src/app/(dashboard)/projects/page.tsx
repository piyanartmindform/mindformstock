import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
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
import { formatBaht } from "@/lib/quotations";
import { PageHeading, StatCard, Panel, StatusPill, EmptyState, btnPrimary, btnSecondary, linkText } from "./ui";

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

// one grid for the header and every row: stacked on mobile, table-like from md up
const COLS = "md:grid md:grid-cols-[minmax(0,2.4fr)_minmax(128px,1.1fr)_minmax(0,1fr)_minmax(0,1.5fr)_56px] md:items-center md:gap-4";
// admins also see the confirmed value (before VAT)
const COLS_ADMIN =
  "md:grid md:grid-cols-[minmax(0,2.2fr)_minmax(128px,1.1fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(110px,1fr)_56px] md:items-center md:gap-4";

export default async function ProjectsPage(props: { searchParams: Promise<{ q?: string; status?: string }> }) {
  const searchParams = await props.searchParams;
  const q = (searchParams.q ?? "").trim();
  const status = isProjectStatus(searchParams.status) ? searchParams.status : "";
  const supabase = createClient();
  const role = await getCurrentUserRole();
  const isAdmin = role === "admin";

  const [{ data, error }, { data: directory }] = await Promise.all([
    supabase
      .from("projects_mf")
      .select(
        "id, project_code, name, status, start_date, target_delivery_date, updated_at, responsible_user_id, customer:customers_mf(name)"
      )
      .limit(500),
    supabase.rpc("mf_user_directory"),
  ]);
  // confirmed quotation value per project: admins only (RLS gives others no rows; we don't even ask)
  const { data: values } = isAdmin
    ? await supabase.from("project_values_mf").select("project_id, value_before_vat")
    : { data: null };
  const valueOf = new Map<string, number>(
    ((values ?? []) as { project_id: string; value_before_vat: number }[]).map((v) => [v.project_id, Number(v.value_before_vat)])
  );
  const cols = isAdmin ? COLS_ADMIN : COLS;
  const userName = new Map<string, string>(
    ((directory ?? []) as { id: string; full_name: string | null }[]).map((u) => [u.id, u.full_name ?? "-"])
  );
  const responsibleName = (p: Row) => (p.responsible_user_id ? userName.get(p.responsible_user_id) ?? "-" : "ยังไม่ระบุ");

  const all = (data ?? []) as unknown as Row[];
  // summary counts come from every project the user can read, not from the current filter
  const countBy = (s: ProjectStatus) => all.filter((p) => p.status === s).length;
  const dueSoon = all.filter((p) => dueState(p.target_delivery_date, p.status)).length;

  const needle = q.toLowerCase();
  const rows = all
    .filter((p) => !status || p.status === status)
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
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-28 pt-5 sm:px-5 md:px-8 md:pb-10 md:pt-7">
      <PageHeading
        eyebrow="PROJECTS"
        title="โปรเจกต์"
        sub="ติดตามงานของลูกค้าตั้งแต่ยืนยันงานจนถึงส่งมอบ"
        actions={
          isAdmin && (
            <Link href="/projects/new" className={`${btnPrimary} hidden md:inline-flex`}>
              + สร้างโปรเจกต์
            </Link>
          )
        }
      />

      {!error && isAdmin && (
        <StatCard
          label="มูลค่างานรวม (ก่อน VAT)"
          value={valueOf.size ? formatBaht(Array.from(valueOf.values()).reduce((n, v) => n + v, 0)) : "ยังไม่มีใบที่ยืนยัน"}
          detail={`ยอดขายตามใบเสนอราคาที่ลูกค้ายืนยัน ${valueOf.size} โปรเจกต์`}
          accent
        />
      )}
      {!error && (
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3">
          <StatCard label="โปรเจกต์ทั้งหมด" value={`${all.length} งาน`} detail="ทุกสถานะ" accent={!isAdmin} />
          <StatCard label="กำลังดำเนินงาน" value={`${countBy("in_progress")} งาน`} detail="งานที่กำลังทำ" />
          <StatCard label="เตรียมงาน" value={`${countBy("preparing")} งาน`} detail="รอเริ่มดำเนินการ" />
          <StatCard label="ใกล้หรือเลยกำหนดส่ง" value={`${dueSoon} งาน`} detail="ภายใน 7 วันหรือเลยกำหนด" />
        </div>
      )}

      <Panel>
        <form method="get" className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="ค้นหาโปรเจกต์ ลูกค้า หรือรหัส"
            aria-label="ค้นหาโปรเจกต์"
            className="h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm placeholder:text-[#8793a2] focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4] sm:w-auto sm:min-w-[220px] sm:max-w-sm sm:flex-1"
          />
          <div className="flex gap-2.5">
            <select
              name="status"
              defaultValue={status}
              aria-label="กรองสถานะ"
              className="h-12 flex-1 rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4] sm:w-44 sm:flex-none"
            >
              <option value="">ทุกสถานะ</option>
              {PROJECT_STATUSES.map((s) => (
                <option key={s} value={s}>{PROJECT_STATUS_LABEL[s]}</option>
              ))}
            </select>
            <button type="submit" className={`${btnSecondary} h-12 md:h-10`}>ค้นหา</button>
          </div>
          <p className="text-sm text-muted sm:ml-auto">
            {error ? "โหลดข้อมูลไม่สำเร็จ" : `${rows.length} โปรเจกต์${filtered ? " (ตามตัวกรอง)" : ""}`}
          </p>
        </form>

        {error ? (
          <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
            โหลดรายการโปรเจกต์ไม่สำเร็จ: {error.message} — ลองรีเฟรชหน้าอีกครั้ง
          </p>
        ) : rows.length === 0 ? (
          <EmptyState>
            <p className="font-medium text-ink">{filtered ? "ไม่พบโปรเจกต์ที่ตรงกับการค้นหา" : "ยังไม่มีโปรเจกต์"}</p>
            <p className="mt-1">
              {filtered ? (
                <Link href="/projects" className={linkText}>ล้างตัวกรอง</Link>
              ) : isAdmin ? (
                "เริ่มจากกด \u201cสร้างโปรเจกต์\u201d แล้วเลือกลูกค้าที่มีอยู่"
              ) : (
                "Admin เป็นผู้สร้างโปรเจกต์"
              )}
            </p>
          </EmptyState>
        ) : (
          <div className="overflow-hidden rounded-[11px] border border-line">
            <div className={`hidden bg-[#f7f9fb] px-4 py-2.5 text-xs font-semibold text-muted ${cols}`}>
              <span>โปรเจกต์ / ลูกค้า</span>
              <span>สถานะ</span>
              <span>ผู้รับผิดชอบ</span>
              <span>วันเริ่ม – กำหนดส่ง</span>
              {isAdmin && <span className="text-right">มูลค่างาน</span>}
              <span />
            </div>
            <ul>
              {rows.map((p) => {
                const due = dueState(p.target_delivery_date, p.status);
                return (
                  <li key={p.id} className="border-t border-line first:border-t-0 md:first:border-t">
                    <Link href={`/projects/${p.id}`} className={`block px-4 py-3.5 hover:bg-[#f0f8fc] active:bg-[#e7f4fc] ${cols}`}>
                      <div className="flex items-start justify-between gap-3 md:block">
                        <div className="min-w-0">
                          <p className="font-semibold text-ink md:text-sm">{p.name}</p>
                          <p className="mt-0.5 text-xs text-muted">
                            <span className="font-mono">{p.project_code}</span> · {p.customer?.name ?? "-"}
                          </p>
                        </div>
                        <StatusPill tone={PROJECT_STATUS_BADGE[p.status]} className="md:hidden">
                          {PROJECT_STATUS_LABEL[p.status]}
                        </StatusPill>
                      </div>
                      <div className="hidden md:block">
                        <StatusPill tone={PROJECT_STATUS_BADGE[p.status]}>{PROJECT_STATUS_LABEL[p.status]}</StatusPill>
                      </div>
                      <p className="mt-1.5 text-xs text-muted md:mt-0 md:text-sm md:text-ink">
                        <span className="md:hidden">ผู้รับผิดชอบ </span>
                        {responsibleName(p)}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted md:mt-0 md:text-sm md:text-ink">
                        <span className="whitespace-nowrap md:whitespace-normal">
                          {formatProjectDate(p.start_date)} – {formatProjectDate(p.target_delivery_date)}
                        </span>
                        {due && <StatusPill tone={due.tone}>{due.label}</StatusPill>}
                      </div>
                      {isAdmin && (
                        <p className="mt-1 text-xs text-muted md:mt-0 md:text-right md:text-sm">
                          <span className="md:hidden">มูลค่างาน </span>
                          {valueOf.has(p.id) ? (
                            <span className="font-semibold tabular-nums text-ink">{formatBaht(valueOf.get(p.id))}</span>
                          ) : (
                            "-"
                          )}
                        </p>
                      )}
                      <span className={`hidden md:block md:text-right ${linkText}`}>เปิด</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </Panel>

      {isAdmin && (
        <div className="fixed inset-x-0 bottom-above-nav bg-gradient-to-t from-gray-50 via-gray-50 p-4 md:hidden">
          <Link href="/projects/new" className={`${btnPrimary} h-12 w-full`}>
            + สร้างโปรเจกต์
          </Link>
        </div>
      )}
    </div>
  );
}
