"use client";

// Documents tab (admin only): keep the original files of a project in private storage, open them with a
// short-lived link, link them to a quotation, archive instead of delete, and start an import: Excel/CSV directly,
// PDF/photo after "read" (Phase 2C: mock reader only). A supplier quotation (cost) imports as a supplier price,
// never as a sales quotation.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError, formatProjectDate } from "@/lib/projects";
import {
  ACCEPT_ATTR,
  ACCEPT_LABEL,
  DOCS_BUCKET,
  AI_READABLE,
  DOC_KIND_LABEL,
  DOC_TYPE_HINT,
  DOC_TYPE_LABEL,
  IMPORTABLE,
  checkFile,
  formatBytes,
  isCostDoc,
  isImportableType,
  sha256Hex,
  storagePath,
  type DocKind,
  type DocType,
} from "@/lib/documents";
import { StatusPill, btnPrimary, btnSecondary } from "../../ui";
import { OpenDocumentButton } from "./OpenDocumentButton";

export type DocRow = {
  id: string;
  file_name: string;
  file_kind: DocKind;
  doc_type: DocType;
  size_bytes: number;
  created_at: string;
  uploaded_by: string | null;
  quotation_id: string | null;
  archived_at: string | null;
  archive_reason: string | null;
  note: string | null;
  storage_path: string;
  quotation: { doc_no: string; revision_no: number } | null;
  supplier_quotes: { id: string; supplier_name: string; doc_no: string | null; status: string }[] | null;
  events: { id: number; action: string; actor: string | null; at: string; detail: { from?: DocType; to?: DocType; reason?: string; discarded_reads?: number } }[] | null;
};
export type QuoteOption = { id: string; label: string };

type UploadState = { name: string; status: "working" | "done" | "error"; message: string };

const control =
  "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";
const label = "text-[13px] font-semibold text-ink md:text-xs";
const btnDanger =
  "inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] border border-[#b2433d] md:min-h-9 md:px-3 bg-[#b2433d] px-4 text-sm font-semibold text-white hover:bg-[#953630] focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#9dd8f4] disabled:opacity-60";

export function ProjectDocuments({
  projectId,
  docs,
  quotes,
  people,
  aiEnabled,
}: {
  projectId: string;
  docs: DocRow[];
  quotes: QuoteOption[];
  people: Record<string, string>;
  aiEnabled: boolean;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [docType, setDocType] = useState<DocType>("sales_quote");
  const [quoteId, setQuoteId] = useState("");
  const [note, setNote] = useState("");
  const [uploads, setUploads] = useState<UploadState[]>([]);
  const [busy, setBusy] = useState(false);

  const active = docs.filter((d) => !d.archived_at);
  const archived = docs.filter((d) => d.archived_at);

  async function uploadOne(file: File, set: (s: Partial<UploadState>) => void) {
    const checked = await checkFile(file);
    if (typeof checked === "string") return set({ status: "error", message: checked });
    set({ message: "กำลังตรวจไฟล์ซ้ำ…" });
    const sha = await sha256Hex(file);
    const supabase = createClient();
    const { data: same } = await supabase
      .from("project_documents_mf")
      .select("file_name, doc_type, archived_at, project_id, project:projects_mf(name, project_code)")
      .eq("sha256", sha);
    const here = (same ?? []).find((d: any) => d.project_id === projectId) as any;
    if (here) {
      return set({
        status: "error",
        message: here.archived_at
          ? `ไฟล์นี้มีอยู่แล้วในรายการเก็บถาวร ("${here.file_name}") — กด "นำกลับมา" แทนการอัปโหลดซ้ำ${here.doc_type !== docType ? ` แล้วกด "เปลี่ยนประเภท" ถ้าเลือกประเภทผิด` : ""}`
          : here.doc_type !== docType
            ? `ไฟล์นี้มีในโปรเจกต์แล้ว ("${here.file_name}") เป็น "${DOC_TYPE_LABEL[here.doc_type as DocType]}" — ถ้าเลือกประเภทผิด ให้กด "เปลี่ยนประเภท" ที่เอกสารเดิม ไม่ต้องอัปโหลดใหม่ (ประวัติเดิมยังอยู่ครบ)`
            : `ไฟล์นี้มีในโปรเจกต์แล้ว ("${here.file_name}")`,
      });
    }
    const elsewhere = (same ?? []).find((d: any) => d.project_id !== projectId) as any;

    set({ message: "กำลังอัปโหลด…" });
    const path = storagePath(projectId, sha, checked.ext);
    const { error: upErr } = await supabase.storage.from(DOCS_BUCKET).upload(path, file, { contentType: checked.mime, upsert: false });
    // "already exists" = the same bytes were stored before but not recorded (e.g. a dropped connection): record it now
    if (upErr && !/exists|duplicate/i.test(upErr.message)) {
      return set({ status: "error", message: `อัปโหลดไม่สำเร็จ: ${upErr.message}` });
    }
    // recorded by the server only after it re-hashes the stored object (also covers a retry that found the file
    // already stored: it must be the same bytes, not a broken leftover)
    set({ message: "กำลังตรวจความถูกต้องของไฟล์ (SHA-256)…" });
    const res = await fetch("/api/documents/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_id: projectId,
        file_name: file.name,
        mime_type: checked.mime,
        size_bytes: file.size,
        sha256: sha,
        doc_type: docType,
        quotation_id: isCostDoc(docType) ? null : quoteId || null,
        note: note.trim() || null,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      return set({ status: "error", message: body?.error ?? `บันทึกไม่สำเร็จ (${res.status})` });
    }
    set({
      status: "done",
      message: elsewhere
        ? `บันทึกแล้ว · ไฟล์เดียวกันนี้มีในโปรเจกต์ ${elsewhere.project?.project_code ?? ""} ${elsewhere.project?.name ?? ""} ด้วย`
        : "บันทึกแล้ว",
    });
  }

  async function handleFiles(files: FileList | null) {
    if (!files || !files.length || busy) return;
    const list = Array.from(files);
    setBusy(true);
    setUploads(list.map((f) => ({ name: f.name, status: "working", message: "รอคิว…" })));
    let saved = 0;
    for (let i = 0; i < list.length; i++) {
      const set = (s: Partial<UploadState>) => setUploads((u) => u.map((x, j) => (j === i ? { ...x, ...s } : x)));
      try {
        await uploadOne(list[i], (s) => {
          if (s.status === "done") saved++;
          set(s);
        });
      } catch (e) {
        set({ status: "error", message: `อัปโหลดไม่สำเร็จ: ${(e as Error).message}` });
      }
    }
    if (input.current) input.current.value = "";
    setBusy(false);
    if (saved) {
      setNote("");
      router.refresh();
    }
  }

  return (
    <div className="space-y-4">
      <section aria-labelledby="upload-title" className="rounded-[12px] border border-line p-4">
        <h3 id="upload-title" className="text-sm font-bold text-ink">อัปโหลดเอกสารต้นฉบับ</h3>
        <p className="mt-0.5 text-xs text-muted">{ACCEPT_LABEL} · เก็บแบบส่วนตัว เปิดดูได้เฉพาะ Admin</p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="doc-type" className={label}>ประเภทเอกสาร</label>
            <select id="doc-type" value={docType} onChange={(e) => setDocType(e.target.value as DocType)} className={control} aria-describedby="doc-type-hint">
              {(Object.keys(DOC_TYPE_LABEL) as DocType[]).map((t) => (
                <option key={t} value={t}>{DOC_TYPE_LABEL[t]}</option>
              ))}
            </select>
            <p id="doc-type-hint" className="text-xs text-muted">{DOC_TYPE_HINT[docType]}</p>
          </div>
          {!isCostDoc(docType) && (
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="doc-quote" className={label}>เกี่ยวกับใบเสนอราคาขาย</label>
              <select id="doc-quote" value={quoteId} onChange={(e) => setQuoteId(e.target.value)} className={control}>
                <option value="">ไม่ระบุ</option>
                {quotes.map((q) => (
                  <option key={q.id} value={q.id}>{q.label}</option>
                ))}
              </select>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-1 sm:col-span-2 lg:col-span-1">
            <label htmlFor="doc-note" className={label}>หมายเหตุ</label>
            <input id="doc-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="เช่น ฉบับที่ลูกค้าเซ็นแล้ว" className={control} />
          </div>
        </div>
        <input
          ref={input}
          id="doc-file"
          type="file"
          multiple
          accept={ACCEPT_ATTR}
          className="sr-only"
          onChange={(e) => handleFiles(e.target.files)}
          disabled={busy}
        />
        <label
          htmlFor="doc-file"
          className={`mt-3 flex min-h-[56px] md:min-h-[48px] cursor-pointer items-center justify-center rounded-[10px] border-2 border-dashed border-[#9dd8f4] bg-[#f2faff] px-4 text-center text-sm font-semibold text-[#1676a8] hover:bg-[#e7f4fc] ${busy ? "pointer-events-none opacity-60" : ""}`}
        >
          {busy ? "กำลังอัปโหลด…" : "+ เลือกไฟล์ (เลือกได้หลายไฟล์)"}
        </label>
        {uploads.length > 0 && (
          <ul aria-live="polite" className="mt-3 space-y-1.5">
            {uploads.map((u, i) => (
              <li
                key={i}
                className={`rounded-[9px] px-3 py-2 text-sm ${
                  u.status === "error" ? "bg-[#fdebe9] text-[#8e2f2a]" : u.status === "done" ? "bg-[#e5f6ed] text-[#105f41]" : "bg-[#f7f9fb] text-muted"
                }`}
              >
                <span className="font-semibold">{u.status === "error" ? "✕" : u.status === "done" ? "✓" : "…"} {u.name}</span>
                <span className="block break-words">{u.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {active.length === 0 ? (
        <div className="px-3 py-8 text-center text-sm text-muted">
          <p className="font-medium text-ink">ยังไม่มีเอกสารในโปรเจกต์นี้</p>
          <p className="mt-1">อัปโหลดใบเสนอราคาขาย ใบเสนอราคาจาก Supplier แบบ หรือรูปหน้างานไว้ที่นี่ ไฟล์ Excel/CSV นำเข้าได้ทันที</p>
        </div>
      ) : (
        <ul className="space-y-2.5" aria-label="เอกสารของโปรเจกต์">
          {active.map((d) => (
            <DocItem key={`${d.id}-${d.quotation_id}-${d.doc_type}`} doc={d} projectId={projectId} quotes={quotes} people={people} aiEnabled={aiEnabled} />
          ))}
        </ul>
      )}

      {archived.length > 0 && (
        <details className="rounded-[12px] border border-line">
          <summary className="flex min-h-[48px] cursor-pointer items-center px-4 text-sm font-semibold text-muted">
            เก็บถาวรแล้ว ({archived.length})
          </summary>
          <ul className="space-y-3 px-4 pb-4">
            {archived.map((d) => (
              <DocItem key={d.id} doc={d} projectId={projectId} quotes={quotes} people={people} aiEnabled={aiEnabled} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function DocItem({
  doc,
  projectId,
  quotes,
  people,
  aiEnabled,
}: {
  doc: DocRow;
  projectId: string;
  quotes: QuoteOption[];
  people: Record<string, string>;
  aiEnabled: boolean;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<null | "archive" | "link" | "type">(null);
  const [newType, setNewType] = useState<DocType>(doc.doc_type);
  const [reason, setReason] = useState("");
  const [typeReason, setTypeReason] = useState("");
  const [linkTo, setLinkTo] = useState(doc.quotation_id ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isArchived = !!doc.archived_at;
  const isSupplier = doc.doc_type === "supplier_quote";
  const isCost = isCostDoc(doc.doc_type);
  const importable = isImportableType(doc.doc_type);
  const importHref = `/projects/${projectId}/documents/${doc.id}/import`;
  const importLabel = isSupplier ? "นำเข้าเป็นราคา Supplier" : "นำเข้าเป็นใบเสนอราคาขาย";
  const hasImports = !!doc.quotation || (doc.supplier_quotes ?? []).length > 0;
  const events = [...(doc.events ?? [])].sort((a, b) => (a.at < b.at ? 1 : -1));

  async function run(fn: string, args: Record<string, unknown>) {
    setBusy(true);
    setError("");
    const { error } = await createClient().rpc(fn, args);
    setBusy(false);
    if (error) return setError(friendlyDbError(error));
    setMode(null);
    router.refresh();
  }

  return (
    <li className="rounded-[12px] border border-line p-4 md:px-4 md:py-3" data-doc={doc.file_name}>
      <div className="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={doc.file_kind === "xlsx" || doc.file_kind === "csv" ? "info" : "gray"}>{DOC_KIND_LABEL[doc.file_kind]}</StatusPill>
            {isCost && <StatusPill tone="warning">ต้นทุน · Supplier</StatusPill>}
            <p className="min-w-0 break-all font-semibold text-ink">{doc.file_name}</p>
          </div>
          <p className="mt-1 text-sm text-muted">
            {DOC_TYPE_LABEL[doc.doc_type]} · {formatBytes(Number(doc.size_bytes))} · {formatProjectDate(doc.created_at)}
            {doc.uploaded_by && people[doc.uploaded_by] ? ` · ${people[doc.uploaded_by]}` : ""}
          </p>
          {doc.quotation && (
            <p className="mt-1 text-sm">
              ใบเสนอราคา:{" "}
              <Link href={`/projects/${projectId}/quotes/${doc.quotation_id}`} className="font-semibold text-[#1676a8] hover:underline">
                {doc.quotation.doc_no} Rev.{doc.quotation.revision_no}
              </Link>
            </p>
          )}
          {(doc.supplier_quotes ?? []).map((sq) => (
            <p key={sq.id} className="mt-1 text-sm">
              ราคา Supplier:{" "}
              <Link href={`/projects/${projectId}/supplier-quotes/${sq.id}`} className="font-semibold text-[#1676a8] hover:underline">
                {sq.supplier_name}
                {sq.doc_no ? ` · ${sq.doc_no}` : ""}
              </Link>
              {sq.status === "void" && <span className="text-muted"> (ยกเลิก)</span>}
              {sq.status === "superseded" && <span className="text-muted"> (ถูกแทนที่แล้ว)</span>}
            </p>
          ))}
          {doc.note && <p className="mt-1 text-sm text-ink">{doc.note}</p>}
          {events.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-muted" aria-label="ประวัติเอกสาร" data-testid="doc-history">
              {events.map((e) => (
                <li key={e.id}>
                  เปลี่ยนประเภท {DOC_TYPE_LABEL[e.detail.from as DocType] ?? e.detail.from} → {DOC_TYPE_LABEL[e.detail.to as DocType] ?? e.detail.to} ·{" "}
                  {formatProjectDate(e.at)}
                  {e.actor && people[e.actor] ? ` · ${people[e.actor]}` : ""}
                  {e.detail.reason ? ` · เหตุผล: ${e.detail.reason}` : ""}
                </li>
              ))}
            </ul>
          )}
          {isArchived && (
            <p className="mt-1 text-sm text-[#8e2f2a]">
              เก็บถาวร {formatProjectDate(doc.archived_at)} · เหตุผล: {doc.archive_reason}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2 xl:shrink-0 xl:justify-end">
          <OpenDocumentButton path={doc.storage_path} className={btnSecondary} label={`เปิดไฟล์ ${doc.file_name}`} />
          {hasImports && (
            <Link href={`/projects/${projectId}/documents/${doc.id}/review`} className={btnSecondary}>ตรวจกับต้นฉบับ</Link>
          )}
          {!isArchived && importable && IMPORTABLE.includes(doc.file_kind) && (
            <Link href={importHref} className={btnPrimary}>{importLabel}</Link>
          )}
          {!isArchived && importable && AI_READABLE.includes(doc.file_kind) && aiEnabled && (
            <Link href={importHref} className={btnPrimary}>อ่านข้อมูลเพื่อนำเข้า</Link>
          )}
          {!isArchived && (
            <>
              {!isCost && (
                <button type="button" onClick={() => setMode(mode === "link" ? null : "link")} className={btnSecondary} aria-expanded={mode === "link"}>
                  ผูกใบเสนอราคาขาย
                </button>
              )}
              <button type="button" onClick={() => setMode(mode === "type" ? null : "type")} className={btnSecondary} aria-expanded={mode === "type"}>
                เปลี่ยนประเภท
              </button>
              <button type="button" onClick={() => setMode(mode === "archive" ? null : "archive")} className={btnSecondary} aria-expanded={mode === "archive"}>
                เก็บถาวร
              </button>
            </>
          )}
          {isArchived && (
            <button type="button" disabled={busy} onClick={() => run("restore_project_document", { p_id: doc.id })} className={btnSecondary}>
              นำกลับมา
            </button>
          )}
        </div>
      </div>
      {importable && AI_READABLE.includes(doc.file_kind) && !isArchived && !aiEnabled && (
        <p className="mt-2 text-xs text-muted">อ่านข้อมูลจาก PDF/รูปด้วย AI: ปิดอยู่ (Admin เปิดได้ที่ ตั้งค่า › AI อ่านเอกสาร) — ตอนนี้เก็บไฟล์ไว้ดูประกอบได้</p>
      )}
      {importable && doc.file_kind === "json" && !isArchived && (
        <p className="mt-2 text-xs text-muted">นำเข้า JSON จะเปิดใช้เมื่อได้ไฟล์ตัวอย่างจาก Quotation Builder — ตอนนี้เก็บไฟล์ไว้ก่อน</p>
      )}

      {mode === "link" && (
        <div className="mt-3 flex flex-col gap-2 rounded-[10px] bg-[#f7f9fb] p-3 sm:flex-row sm:items-end">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor={`link-${doc.id}`} className={label}>เอกสารนี้เป็นของใบเสนอราคา</label>
            <select id={`link-${doc.id}`} value={linkTo} onChange={(e) => setLinkTo(e.target.value)} className={control}>
              <option value="">ไม่ระบุ</option>
              {quotes.map((q) => (
                <option key={q.id} value={q.id}>{q.label}</option>
              ))}
            </select>
          </div>
          <button type="button" disabled={busy} onClick={() => run("link_project_document", { p_id: doc.id, p_quotation_id: linkTo || null })} className={btnPrimary}>
            บันทึก
          </button>
        </div>
      )}

      {mode === "type" && (
        <div className="mt-3 flex flex-col gap-2 rounded-[10px] bg-[#f7f9fb] p-3 sm:flex-row sm:items-end">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor={`type-${doc.id}`} className={label}>ประเภทเอกสาร</label>
            <select id={`type-${doc.id}`} value={newType} onChange={(e) => setNewType(e.target.value as DocType)} className={control}>
              {(Object.keys(DOC_TYPE_LABEL) as DocType[]).map((t) => (
                <option key={t} value={t}>{DOC_TYPE_LABEL[t]}</option>
              ))}
            </select>
            <p className="text-xs text-muted">{DOC_TYPE_HINT[newType]}</p>
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor={`type-reason-${doc.id}`} className={label}>
              เหตุผล{hasImports ? " *" : " (ถ้ามี)"}
            </label>
            <input
              id={`type-reason-${doc.id}`}
              value={typeReason}
              onChange={(e) => setTypeReason(e.target.value)}
              placeholder="เช่น อัปโหลดผิดประเภท"
              className={control}
            />
          </div>
          <button
            type="button"
            disabled={busy || newType === doc.doc_type}
            onClick={() => run("set_project_document_type", { p_id: doc.id, p_doc_type: newType, p_reason: typeReason.trim() || null })}
            className={btnPrimary}
          >
            บันทึก
          </button>
        </div>
      )}
      {mode === "type" && (
        <p className="mt-1.5 text-xs text-muted">
          ใช้ไฟล์เดิม ไม่ต้องอัปโหลดใหม่ · การเปลี่ยนถูกบันทึกในประวัติ · ถ้ามีใบเสนอราคาขายหรือราคา Supplier จากเอกสารนี้ที่ยังใช้งานอยู่ ต้องยกเลิกก่อน (ข้อมูลเดิมไม่ถูกลบ)
        </p>
      )}

      {mode === "archive" && (
        <div className="mt-3 rounded-[10px] border border-[#f3c9c5] bg-[#fff7f6] p-3">
          <label htmlFor={`reason-${doc.id}`} className={label}>เหตุผลในการเก็บถาวร *</label>
          <input
            id={`reason-${doc.id}`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="เช่น อัปโหลดผิดไฟล์, ใช้ฉบับใหม่แทน"
            className={`${control} mt-1.5`}
          />
          <p className="mt-1.5 text-xs text-muted">ไฟล์ไม่ถูกลบ ยังอยู่ในรายการ &ldquo;เก็บถาวรแล้ว&rdquo; และนำกลับมาได้</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => (reason.trim() ? run("archive_project_document", { p_id: doc.id, p_reason: reason }) : setError("กรุณาระบุเหตุผล"))}
              className={btnDanger}
            >
              ยืนยันเก็บถาวร
            </button>
            <button type="button" onClick={() => setMode(null)} className={btnSecondary}>ไม่เก็บ</button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-[#b2433d]">{error}</p>
      )}
    </li>
  );
}
