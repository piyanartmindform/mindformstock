import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { PageHeading, linkText } from "../../../../ui";
import { ImportWizard, type ImportTarget } from "./ImportWizard";

export const dynamic = "force-dynamic";

// Import an Excel/CSV document of this project as a DRAFT quotation (admin only).
export default async function ImportDocumentPage({ params }: { params: { id: string; docId: string } }) {
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/projects/${params.id}`);

  const supabase = createClient();
  const back = `/projects/${params.id}?tab=documents`;
  const [{ data: project }, { data: doc }, { data: quotes }] = await Promise.all([
    supabase
      .from("projects_mf")
      .select("id, project_code, name, customer:customers_mf(name)")
      .eq("id", params.id)
      .maybeSingle<{ id: string; project_code: string; name: string; customer: { name: string } | null }>(),
    supabase
      .from("project_documents_mf")
      .select("id, project_id, file_name, file_kind, storage_path, archived_at, size_bytes")
      .eq("id", params.docId)
      .maybeSingle<{ id: string; project_id: string; file_name: string; file_kind: string; storage_path: string; archived_at: string | null; size_bytes: number }>(),
    supabase
      .from("quotations_mf")
      .select("id, series_id, doc_no, revision_no, status, series:quotation_series_mf(name)")
      .eq("project_id", params.id)
      .order("revision_no", { ascending: false }),
  ]);
  if (!project) notFound();
  if (!doc || doc.project_id !== project.id || doc.archived_at || !["xlsx", "csv"].includes(doc.file_kind)) redirect(back);

  // each set can take the import as its next revision, based on its confirmed (or last superseded) revision
  const bySeries = new Map<string, any[]>();
  for (const q of (quotes ?? []) as any[]) bySeries.set(q.series_id, [...(bySeries.get(q.series_id) ?? []), q]);
  const targets: ImportTarget[] = Array.from(bySeries.values()).map((revs) => {
    const draft = revs.find((r) => r.status === "draft");
    const base = revs.find((r) => r.status === "confirmed") ?? revs.find((r) => r.status === "superseded");
    return {
      baseId: base?.id ?? null,
      label: `${revs[0].series?.name ?? ""} — ${base ? `ฉบับแก้ไขต่อจาก ${base.doc_no} Rev.${base.revision_no}` : "ไม่มีฉบับที่ยืนยัน"}`,
      blocked: draft
        ? `ชุดนี้มีฉบับร่าง Rev.${draft.revision_no} อยู่แล้ว — แก้ไขฉบับร่างนั้น หรือยืนยันก่อน`
        : base
          ? null
          : "ชุดนี้ยังไม่มีฉบับที่ยืนยัน",
    };
  });

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={back} className={linkText}>← กลับไปที่เอกสารของโปรเจกต์</Link>
      <PageHeading
        eyebrow={<span className="font-mono">{project.project_code}</span>}
        title="นำเข้าใบเสนอราคาจากไฟล์"
        sub={`${project.name} · ${project.customer?.name ?? "-"} — ผลที่ได้เป็นฉบับร่างเสมอ ตรวจและแก้ได้ก่อนกดยืนยัน`}
      />
      <ImportWizard
        projectId={project.id}
        doc={{ id: doc.id, fileName: doc.file_name, kind: doc.file_kind as "xlsx" | "csv", path: doc.storage_path }}
        targets={targets}
        cancelHref={back}
      />
    </div>
  );
}
