// "Read with AI" for a PDF/photo document: produces a table of items to review, stored as an 'extracted' AI
// extraction. Nothing is created from it until the admin reviews it on the import page.
//
// Two readers, chosen by the database switch (runtime_settings_mf) among those this deployment allows (aiGate):
//  - mock (test databases only): fixed fake data, the file is not read (save_ai_extraction).
//  - live (Phase 2D): the WHOLE file is sent to OpenAI (aiOpenAI.ts), only after the admin confirmed exactly that
//    (confirm_send_file). A PDF whose page count can't be read is refused here, before any reservation or call. The
//    database then reserves this file's worst-case cost under the monthly budget and the per-user daily quota
//    (ai_reserve_read), and stores the result with the real cost (ai_finish_read). Same file read before -> its
//    result is reused at no cost.
// Runs with the caller's own session: the document/file reads (admin-only RLS) and the functions' admin + allowlist
// checks apply exactly as in the browser. No service-role key is used. The OpenAI key never leaves the server.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { friendlyDbError } from "@/lib/projects";
import { AI_READABLE, DOCS_BUCKET, isImportableType, type DocKind, type DocType } from "@/lib/documents";
import { MOCK_MODEL, allowedAiModes, mockExtraction } from "@/lib/aiExtract";
import { aiReadMode } from "@/lib/aiGate";
import { buildRequest, countPdfPages, readWithOpenAI, readerModel, reserveUsd } from "@/lib/aiOpenAI";

export const maxDuration = 120;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const MAGIC: Record<string, number[]> = { "application/pdf": [0x25, 0x50, 0x44, 0x46], "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47] };

export async function POST(req: NextRequest) {
  if (allowedAiModes().length === 0) return fail("การอ่านเอกสารอัตโนมัติยังไม่เปิดใช้", 403);

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("กรุณาเข้าสู่ระบบใหม่", 401);
  const mode = await aiReadMode(supabase);
  if (mode === "off") return fail("การอ่านเอกสารด้วย AI ปิดอยู่ (เปิดได้ที่ ตั้งค่า › AI อ่านเอกสาร)", 403);

  const b = await req.json().catch(() => null);
  if (!b || !UUID.test(b.document_id ?? "") || !UUID.test(b.request_id ?? "")) return fail("ข้อมูลไม่ถูกต้อง", 400);

  const { data: doc } = await supabase
    .from("project_documents_mf")
    .select("id, file_name, file_kind, doc_type, archived_at, storage_path, mime_type")
    .eq("id", b.document_id)
    .maybeSingle<{ id: string; file_name: string; file_kind: DocKind; doc_type: DocType; archived_at: string | null; storage_path: string; mime_type: string }>();
  if (!doc) return fail("ไม่พบเอกสาร", 404);
  if (doc.archived_at) return fail("เอกสารนี้ถูกเก็บถาวร นำกลับมาก่อนจึงอ่านข้อมูลได้", 400);
  if (!isImportableType(doc.doc_type)) return fail("ใบสั่งซื้อและบิล Supplier เก็บเป็นไฟล์เท่านั้น ไม่อ่านด้วย AI", 400);
  if (!AI_READABLE.includes(doc.file_kind)) return fail("อ่านข้อมูลอัตโนมัติได้เฉพาะ PDF หรือรูปภาพ", 400);

  if (mode === "mock") {
    const result = mockExtraction(doc.doc_type, doc.file_name);
    const { data, error } = await supabase.rpc("save_ai_extraction", {
      p_document_id: doc.id,
      p_model: MOCK_MODEL,
      p_result: result,
      p_request_id: b.request_id,
    });
    if (error) return fail(friendlyDbError(error), 400);
    return NextResponse.json(data);
  }

  // ---- live ----
  if (b.confirm_send_file !== true) return fail("ต้องยืนยันก่อนว่ายอมให้ส่งไฟล์ทั้งไฟล์ไปยัง OpenAI", 400);
  const model = readerModel();
  if (!model) return fail("ตั้งค่าโมเดล AI ไม่ถูกต้อง (OPENAI_MODEL)", 500);
  const { data: file, error: dlErr } = await supabase.storage.from(DOCS_BUCKET).download(doc.storage_path);
  if (dlErr || !file) return fail("เปิดไฟล์ไม่สำเร็จ", 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const magic = MAGIC[doc.mime_type];
  if (!magic || !magic.every((x, i) => bytes[i] === x)) return fail("ไฟล์ไม่ตรงกับชนิดที่ระบุ", 400);
  const kind = doc.file_kind === "pdf" ? "pdf" : "image";

  // the reserve and the page limit need the page count: without it, nothing is sent and nothing is reserved
  const pages = kind === "pdf" ? countPdfPages(bytes) : 1;
  if (pages < 1) return fail("ตรวจจำนวนหน้าของ PDF นี้ไม่ได้ จึงไม่ส่งไปอ่านด้วย AI — ลองสั่งพิมพ์/บันทึกเป็น PDF ใหม่ หรือถ่ายรูปเฉพาะหน้าที่มีรายการ", 400);

  const { data: r, error: rErr } = await supabase.rpc("ai_reserve_read", {
    p_document_id: doc.id,
    p_request_id: b.request_id,
    p_model: model,
    p_reserve_usd: reserveUsd(model, kind, pages),
    p_pages: pages,
  });
  if (rErr) return fail(friendlyDbError(rErr), 400);
  if (r.status === "pending") return fail("กำลังอ่านเอกสารนี้อยู่ รอสักครู่แล้วโหลดหน้าใหม่", 409);
  if (r.status === "failed") return fail(r.error ?? "อ่านไม่สำเร็จ", 400);
  if (r.status !== "reserved") return NextResponse.json(r); // exists / reused / extracted / applied: nothing to pay

  const out = await readWithOpenAI(
    buildRequest({ model, kind, mime: doc.mime_type, base64: Buffer.from(bytes).toString("base64"), docType: doc.doc_type }),
  );
  const { data: done, error: fErr } = await supabase.rpc("ai_finish_read", {
    p_extraction_id: r.extraction_id,
    p_result: out.ok ? out.result : null,
    p_input_tokens: out.usage?.input_tokens ?? null,
    p_output_tokens: out.usage?.output_tokens ?? null,
    p_cost_usd: out.cost,
    p_error: out.ok ? null : out.error,
  });
  if (fErr) return fail(friendlyDbError(fErr), 400);
  if (!out.ok) return fail(`อ่านไม่สำเร็จ: ${out.error}`, 502);
  return NextResponse.json({ ...done, cost_usd: out.cost });
}
