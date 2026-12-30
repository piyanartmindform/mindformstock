// Record an uploaded project document only after checking, on the server, that the stored bytes are the file the
// user chose: same size and same SHA-256 as its name says. Covers the retry case where an earlier upload was cut
// off and left an object behind ("already exists"): it is recorded only if its content matches, never blindly.
// Runs with the caller's own session, so the bucket's admin-only read policy and register_project_document's
// admin + allowlist checks apply exactly as they do in the browser. No service-role key is used.
import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { DOCS_BUCKET, DOC_TYPE_LABEL, EXT_FOR_MIME, MAX_DOC_BYTES, isCostDoc, storagePath, type DocType } from "@/lib/documents";
import { friendlyDbError } from "@/lib/projects";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("กรุณาเข้าสู่ระบบใหม่", 401);

  const b = await req.json().catch(() => null);
  const sha = typeof b?.sha256 === "string" ? b.sha256.toLowerCase() : "";
  const ext = EXT_FOR_MIME[b?.mime_type];
  const size = Number(b?.size_bytes);
  if (!b || !UUID.test(b.project_id ?? "") || !/^[0-9a-f]{64}$/.test(sha) || !ext || !Number.isInteger(size) || size <= 0 || size > MAX_DOC_BYTES)
    return fail("ข้อมูลไฟล์ไม่ถูกต้อง", 400);
  if (b.quotation_id != null && !UUID.test(b.quotation_id)) return fail("ข้อมูลไฟล์ไม่ถูกต้อง", 400);

  if (b.doc_type != null && !(typeof b.doc_type === "string" && Object.hasOwn(DOC_TYPE_LABEL, b.doc_type))) return fail("ประเภทเอกสารไม่ถูกต้อง", 400);
  const docType: DocType = b.doc_type ?? "sales_quote";

  const path = storagePath(b.project_id, sha, ext);
  const { data: blob, error: dlError } = await supabase.storage.from(DOCS_BUCKET).download(path);
  if (dlError || !blob) return fail("ยังไม่พบไฟล์ในที่จัดเก็บ กรุณาอัปโหลดใหม่", 404);
  const bytes = Buffer.from(await blob.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== size || actual !== sha)
    return fail(
      "ไฟล์ที่ค้างอยู่ในที่จัดเก็บไม่ตรงกับไฟล์ที่เลือก (ตรวจ SHA-256 ไม่ผ่าน) — ยังไม่ได้บันทึก กรุณาแจ้งผู้ดูแลระบบ",
      409,
    );

  const { data, error } = await supabase.rpc("register_project_document", {
    p_project_id: b.project_id,
    p_file_name: String(b.file_name ?? ""),
    p_mime_type: b.mime_type,
    p_size_bytes: size,
    p_sha256: sha,
    p_doc_type: docType,
    // a paper of our costs is never filed under a sales quotation (the database refuses it too)
    p_quotation_id: isCostDoc(docType) ? null : (b.quotation_id ?? null),
    p_note: typeof b.note === "string" ? b.note : null,
  });
  if (error) return fail(friendlyDbError(error), 400);
  return NextResponse.json({ ...(data as object), verified: true });
}
