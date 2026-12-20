// "Read with AI" for a PDF/photo document: produces a table of items to review, stored as an 'extracted' AI
// extraction (save_ai_extraction). Nothing is created from it until the admin reviews it on the import page.
//
// Phase 2C = AI OFF. The only reader here is a MOCK that returns fixed fake data. It runs only when the app
// (MF_AI_MODE=mock, never Production) AND the database (a test database in mock mode) both allow it — see aiGate.
// The database refuses anything but mock results by itself too (save_ai_extraction). The file is not downloaded, and nothing is sent outside the system. A real
// reader is added only after the owner approves C1–C6 (GPT/phase-2c-plan.md).
// Runs with the caller's own session: the document read (admin-only RLS) and save_ai_extraction's admin +
// allowlist checks apply exactly as in the browser. No service-role key is used.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { friendlyDbError } from "@/lib/projects";
import { AI_READABLE, type DocKind, type DocType } from "@/lib/documents";
import { MOCK_MODEL, aiMode, mockExtraction } from "@/lib/aiExtract";
import { aiReadMode } from "@/lib/aiGate";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  if (aiMode() === "off") return fail("การอ่านเอกสารอัตโนมัติยังไม่เปิดใช้ (รออนุมัติ)", 403);

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("กรุณาเข้าสู่ระบบใหม่", 401);
  if ((await aiReadMode(supabase)) === "off") return fail("ระบบนี้ปิดการอ่านเอกสารอัตโนมัติ (ใช้ข้อมูลจำลองได้เฉพาะฐานข้อมูลทดสอบ)", 403);

  const b = await req.json().catch(() => null);
  if (!b || !UUID.test(b.document_id ?? "") || !UUID.test(b.request_id ?? "")) return fail("ข้อมูลไม่ถูกต้อง", 400);

  const { data: doc } = await supabase
    .from("project_documents_mf")
    .select("id, file_name, file_kind, doc_type, archived_at")
    .eq("id", b.document_id)
    .maybeSingle<{ id: string; file_name: string; file_kind: DocKind; doc_type: DocType; archived_at: string | null }>();
  if (!doc) return fail("ไม่พบเอกสาร", 404);
  if (doc.archived_at) return fail("เอกสารนี้ถูกเก็บถาวร นำกลับมาก่อนจึงอ่านข้อมูลได้", 400);
  if (!AI_READABLE.includes(doc.file_kind)) return fail("อ่านข้อมูลอัตโนมัติได้เฉพาะ PDF หรือรูปภาพ", 400);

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
