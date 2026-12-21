import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { AI_READABLE, IMPORTABLE, type DocKind, type DocType } from "@/lib/documents";
import { isAiResult, type AiResult } from "@/lib/aiExtract";
import { aiReadMode } from "@/lib/aiGate";
import { PageHeading, linkText } from "../../../../ui";
import { ImportWizard, type ImportTarget, type SavedMapping } from "./ImportWizard";
import { ReadDocument } from "./ReadDocument";
import { SourceSplit } from "../../SourceSplit";

export const dynamic = "force-dynamic";

// Import a document of this project as a DRAFT (admin only):
//  - a sales quotation (or other) -> sales quotation draft;  a supplier quotation -> supplier price draft (cost).
//  - Excel/CSV: read in the browser;  PDF/photo: from a stored reader result (Phase 2C: mock reader only).
export default async function ImportDocumentPage({ params }: { params: { id: string; docId: string } }) {
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/projects/${params.id}`);

  const supabase = createClient();
  const back = `/projects/${params.id}?tab=documents`;
  const [{ data: project }, { data: doc }] = await Promise.all([
    supabase
      .from("projects_mf")
      .select("id, project_code, name, customer:customers_mf(name)")
      .eq("id", params.id)
      .maybeSingle<{ id: string; project_code: string; name: string; customer: { name: string } | null }>(),
    supabase
      .from("project_documents_mf")
      .select("id, project_id, file_name, file_kind, doc_type, storage_path, archived_at, size_bytes")
      .eq("id", params.docId)
      .maybeSingle<{ id: string; project_id: string; file_name: string; file_kind: DocKind; doc_type: DocType; storage_path: string; archived_at: string | null; size_bytes: number }>(),
  ]);
  if (!project) notFound();
  const isSheet = !!doc && IMPORTABLE.includes(doc.file_kind);
  const isReadable = !!doc && AI_READABLE.includes(doc.file_kind) && (await aiReadMode(supabase)) !== "off";
  if (!doc || doc.project_id !== project.id || doc.archived_at || !(isSheet || isReadable)) redirect(back);

  const purpose = doc.doc_type === "supplier_quote" ? "supplier" : "sales";
  const heading = (
    <>
      <Link href={back} className={linkText}>← กลับไปที่เอกสารของโปรเจกต์</Link>
      <PageHeading
        eyebrow={<span className="font-mono">{project.project_code}</span>}
        title={purpose === "supplier" ? "นำเข้าราคาจาก Supplier" : "นำเข้าใบเสนอราคาขายจากไฟล์"}
        sub={
          purpose === "supplier"
            ? `${project.name} — ราคาที่ Supplier เสนอเรา (ต้นทุน) ไม่นับรวมในมูลค่างานขาย · ผลที่ได้เป็นฉบับร่าง ตรวจกับเอกสารก่อนบันทึก`
            : `${project.name} · ${project.customer?.name ?? "-"} — ผลที่ได้เป็นฉบับร่างเสมอ ตรวจและแก้ได้ก่อนกดยืนยัน`
        }
      />
    </>
  );

  // PDF/photo: the latest unused reader result, or a button to read the document first
  let aiSource: { extractionId: string; model: string; result: AiResult } | null = null;
  const source = { path: doc.storage_path, fileName: doc.file_name, kind: doc.file_kind };
  if (!isSheet) {
    const { data: x } = await supabase
      .from("document_extractions_mf")
      .select("id, model, result")
      .eq("document_id", doc.id)
      .eq("method", "ai")
      .eq("status", "extracted")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string; model: string; result: unknown }>();
    if (x && isAiResult(x.result)) aiSource = { extractionId: x.id, model: x.model, result: x.result };
    if (!aiSource)
      return (
        <div className="mx-auto w-full max-w-[1600px] space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7">
          {heading}
          <SourceSplit source={source} dataLabel="อ่านข้อมูล">
            <ReadDocument documentId={doc.id} fileName={doc.file_name} cancelHref={back} />
          </SourceSplit>
        </div>
      );
  }

  const targets: ImportTarget[] = [];
  let supplierNames: string[] = [];
  if (purpose === "sales") {
    const { data: quotes } = await supabase
      .from("quotations_mf")
      .select("id, series_id, doc_no, revision_no, status, series:quotation_series_mf(name)")
      .eq("project_id", params.id)
      .order("revision_no", { ascending: false });
    // each set can take the import as its next revision, based on its confirmed (or last superseded) revision
    const bySeries = new Map<string, any[]>();
    for (const q of (quotes ?? []) as any[]) bySeries.set(q.series_id, [...(bySeries.get(q.series_id) ?? []), q]);
    for (const revs of Array.from(bySeries.values())) {
      const draft = revs.find((r) => r.status === "draft");
      const base = revs.find((r) => r.status === "confirmed") ?? revs.find((r) => r.status === "superseded");
      targets.push({
        baseId: base?.id ?? null,
        label: `${revs[0].series?.name ?? ""} — ${base ? `ฉบับแก้ไขต่อจาก ${base.doc_no} Rev.${base.revision_no}` : "ไม่มีฉบับที่ยืนยัน"}`,
        blocked: draft
          ? `ชุดนี้มีฉบับร่าง Rev.${draft.revision_no} อยู่แล้ว — แก้ไขฉบับร่างนั้น หรือยืนยันก่อน`
          : base
            ? null
            : "ชุดนี้ยังไม่มีฉบับที่ยืนยัน",
      });
    }
  } else {
    // suggestions only: names used before for supplier prices and stock receipts (free text is still allowed)
    const [{ data: used }, { data: received }] = await Promise.all([
      supabase.from("supplier_quotes_mf").select("supplier_name").order("created_at", { ascending: false }).limit(500),
      supabase.from("stock_in_mf").select("supplier").not("supplier", "is", null).order("created_at", { ascending: false }).limit(1000),
    ]);
    const seen = new Map<string, string>();
    for (const n of [...((used ?? []) as any[]).map((r) => r.supplier_name), ...((received ?? []) as any[]).map((r) => r.supplier)]) {
      const t = String(n ?? "").trim();
      if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
    }
    supplierNames = Array.from(seen.values()).sort((a, b) => a.localeCompare(b, "th"));
  }

  // saved column layouts for this kind of document (admin-only table; structure only, no labels or prices)
  let savedMappings: SavedMapping[] = [];
  if (isSheet) {
    const { data: maps } = await supabase
      .from("import_mappings_mf")
      .select("id, header_hash, spec, use_count")
      .eq("purpose", purpose)
      .is("archived_at", null)
      .order("last_used_at", { ascending: false })
      .limit(50);
    savedMappings = (maps ?? []) as SavedMapping[];
  }

  const wizard = (
      <ImportWizard
        projectId={project.id}
        doc={{ id: doc.id, fileName: doc.file_name, kind: doc.file_kind, path: doc.storage_path }}
        purpose={purpose}
        ai={aiSource}
        targets={targets}
        supplierNames={supplierNames}
        savedMappings={savedMappings}
        cancelHref={back}
      />
  );
  // PDF/photo: check the reader's table against the original side by side. Excel/CSV: the wizard already shows
  // the file's own rows (steps 1-2), so no second copy is needed.
  return (
    <div className={`mx-auto w-full space-y-5 px-3 pb-8 pt-5 sm:px-5 md:px-8 md:pt-7 ${isSheet ? "max-w-6xl" : "max-w-[1600px]"}`}>
      {heading}
      {isSheet ? wizard : <SourceSplit source={source} dataLabel="ตรวจข้อมูล">{wizard}</SourceSplit>}
    </div>
  );
}
