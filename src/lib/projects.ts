export const PROJECT_STATUSES = ["preparing", "in_progress", "delivered", "closed", "cancelled"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  preparing: "เตรียมงาน",
  in_progress: "กำลังดำเนินงาน",
  delivered: "ส่งมอบแล้ว",
  closed: "ปิดโครงการ",
  cancelled: "ยกเลิก",
};

export const PROJECT_STATUS_BADGE: Record<ProjectStatus, "gray" | "warning" | "info" | "success" | "danger"> = {
  preparing: "warning",
  in_progress: "info",
  delivered: "success",
  closed: "gray",
  cancelled: "danger",
};

// Projects that can still receive new expected/stock-out/delivery records.
export const OPEN_PROJECT_STATUSES: ProjectStatus[] = ["preparing", "in_progress", "delivered"];

export function isProjectStatus(s: unknown): s is ProjectStatus {
  return typeof s === "string" && (PROJECT_STATUSES as readonly string[]).includes(s);
}

// Turns a Supabase/PostgREST error into a message staff can act on.
// DB triggers for projects raise a Thai message (cause) plus a hint (what to do next).
export function friendlyDbError(err: { message?: string; hint?: string | null; code?: string } | null | undefined): string {
  if (!err) return "";
  if (err.code === "23503") {
    return "ทำรายการนี้ไม่ได้ เพราะมีข้อมูลอื่นอ้างอิงอยู่ (เช่น โปรเจกต์หรือรายการที่เชื่อมไว้)";
  }
  const msg = err.message ?? "บันทึกไม่สำเร็จ";
  return err.hint ? `${msg} — ${err.hint}` : msg;
}

// "18 ธ.ค. 69" style, or "ยังไม่กำหนด" when empty.
export function formatProjectDate(d: string | null | undefined): string {
  if (!d) return "ยังไม่กำหนด";
  return new Date(d).toLocaleDateString("th-TH", { year: "2-digit", month: "short", day: "numeric" });
}

// Today in Bangkok as YYYY-MM-DD, for due-date comparisons.
export function todayBangkok(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
}

// Honest due-date state: only uses the planned date and the project status, no inferred progress %.
export function dueState(target: string | null, status: ProjectStatus): { label: string; tone: "danger" | "warning" | "gray" } | null {
  if (!target || !OPEN_PROJECT_STATUSES.includes(status) || status === "delivered") return null;
  const today = todayBangkok();
  if (target < today) return { label: "เลยกำหนดส่ง", tone: "danger" };
  const days = Math.round((new Date(target).getTime() - new Date(today).getTime()) / 86400000);
  if (days <= 7) return { label: days === 0 ? "ครบกำหนดวันนี้" : `อีก ${days} วันถึงกำหนด`, tone: "warning" };
  return null;
}

// Grouping key for lists/reports that group by customer + project.
// Linked rows group by the project UUID, so two projects with the same name never merge;
// rows without a link keep the legacy customer + project-name grouping, separately from linked ones.
export function projectGroupKey(row: {
  customer_name?: string | null;
  project_name?: string | null;
  project_id?: string | null;
}): string {
  return row.project_id
    ? `pid:${row.project_id}`
    : `name:${row.customer_name ?? ""}|${row.project_name ?? ""}`;
}
