// DB tests — Documents Phase 2B. In-memory Postgres (PGlite); never connects to any Supabase project.
//
//   node supabase/tests/documents_phase2b/run.mjs
//
// Loads the Phase 1 test baseline + Phase 1 + 2A migrations + a minimal stand-in for Supabase's storage schema
// (same columns the migration uses, RLS on, authenticated granted as on Supabase), then the 2B migration.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const BASELINE = read("tests/projects_phase1/baseline.sql");
const PHASE1 = read("migrations/20261219000000_projects_phase1.sql");
const PHASE2A = read("migrations/20261220000000_quotations_phase2a.sql");
const MIGRATION = read("migrations/20261221000000_documents_phase2b.sql");
const ROLLBACK = read("rollback/20261221000000_documents_phase2b_rollback.sql");

const STORAGE_STUB = `
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
  name text not null, owner uuid, metadata jsonb, created_at timestamptz default now(), unique (bucket_id, name));
alter table storage.objects enable row level security;
grant all on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;
`;

const ADMIN = "00000000-0000-0000-0000-00000000000a";
const STAFF = "00000000-0000-0000-0000-00000000000b";
const OUTSIDER = "00000000-0000-0000-0000-00000000000c";
const ADMIN_NOT_ALLOWED = "00000000-0000-0000-0000-00000000000d";
const CUST_A = "11111111-0000-0000-0000-000000000001";
const PDF = "application/pdf";
const CSV = "text/csv";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const sha = (c) => c.repeat(64);

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });

async function fresh() {
  const db = new PGlite();
  await db.exec(BASELINE);
  await db.exec(STORAGE_STUB);
  await db.exec(PHASE1);
  await db.exec(PHASE2A);
  await db.exec(`insert into profiles_mf (id, role, full_name) values ('${ADMIN_NOT_ALLOWED}', 'admin', 'Admin Not Allowlisted');`);
  return db;
}
async function as(db, who) {
  await db.exec("reset role");
  if (who === "anon") await db.exec("select set_config('test.uid', '', false); set role anon;");
  else if (who === "postgres") await db.exec("select set_config('test.uid', '', false);");
  else await db.exec(`select set_config('test.uid', '${who}', false); set role authenticated;`);
}
const q = async (db, sql, params) => (await db.query(sql, params)).rows;
async function expectError(name, fn, match) {
  try {
    await fn();
    record(name, false, "no error raised");
  } catch (e) {
    const msg = `${e.message}${e.hint ? " | hint: " + e.hint : ""}`;
    record(name, match ? match.test(msg) : true, msg);
  }
}
const num = (v) => Number(v);
const putObject = (db, path, size) =>
  q(db, "insert into storage.objects (bucket_id, name, metadata) values ('project-docs', $1, jsonb_build_object('size', $2::bigint))", [path, size]);
const register = (db, project, name, mime, size, hash, extra = {}) =>
  q(db, "select register_project_document($1, $2, $3, $4, $5, $6, $7, $8) r",
    [project, name, mime, size, hash, extra.type ?? "sales_quote", extra.quotation ?? null, extra.note ?? null]).then((r) => r[0].r);
const ITEMS = [
  { item_code: "D-01", description: "โต๊ะทำงาน", group_name: "เฟอร์นิเจอร์", unit: "ตัว", quantity: "2", unit_price: "5000.00", discount_amount: "0.00" },
  { description: "ค่าติดตั้ง", quantity: "1", unit_price: "1000.00", discount_amount: "0.00" },
];
const HEADER = { doc_no: "QT-IMP-01", vat_mode: "exclusive", vat_rate: "7", discount_amount: "0" };
const SOURCE = { sheet: "Sheet1", header_row: 1, mapping: { description: "B", quantity: "C", unit_price: "D" } };
const importDoc = (db, doc, base, series, header, items, warnings = [], totals = null, requestId = null) =>
  q(db, "select import_quotation_from_document($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::uuid) r",
    [doc, base, series, JSON.stringify(header), JSON.stringify(items), JSON.stringify(SOURCE), JSON.stringify(warnings),
     totals === null ? null : JSON.stringify(totals), requestId]).then((r) => r[0].r);

// ---------------------------------------------------------------------------
const db = await fresh();
await as(db, ADMIN);
const [p1] = await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งานเอกสาร 1') returning id", [CUST_A]);
const [p2] = await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งานเอกสาร 2') returning id", [CUST_A]);
const P1 = p1.id, P2 = p2.id;
const existingQ = (await q(db, "select save_quotation_draft(null, $1, 'ชุดเดิม', $2::jsonb, $3::jsonb) r",
  [P1, JSON.stringify({ doc_no: "QT-OLD" }), JSON.stringify(ITEMS)]))[0].r.id;
await as(db, "postgres");
const before = await q(db, "select (select count(*) from projects_mf) p, (select count(*) from quotations_mf) q, (select count(*) from quotation_events_mf) e, (select count(*) from customers_mf) c");
await db.exec(MIGRATION);
const after = await q(db, "select (select count(*) from projects_mf) p, (select count(*) from quotations_mf) q, (select count(*) from quotation_events_mf) e, (select count(*) from customers_mf) c");
record("M1 migration applies on top of 2A; existing rows unchanged", JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
const [bucket] = await q(db, "select public, file_size_limit, array_length(allowed_mime_types, 1) n from storage.buckets where id = 'project-docs'");
record("M2 bucket project-docs is private, 20 MB, 6 file types", bucket && bucket.public === false && num(bucket.file_size_limit) === 20971520 && bucket.n === 6, JSON.stringify(bucket));

// --- storage policies (the bucket itself) ---
const pathA = `${P1}/${sha("a")}.pdf`;
await as(db, STAFF);
await expectError("SP1 staff cannot upload to project-docs", () => putObject(db, `${P1}/${sha("s")}.pdf`, 10), /row-level security/);
await as(db, ADMIN_NOT_ALLOWED);
await expectError("SP2 admin role but not allowlisted cannot upload", () => putObject(db, `${P1}/${sha("s")}.pdf`, 10), /row-level security/);
await as(db, ADMIN);
await expectError("SP3 admin cannot upload outside <project>/<sha256>.<ext>", () => putObject(db, `${P1}/report.pdf`, 10), /row-level security/);
await expectError("SP4 admin cannot upload a disallowed extension", () => putObject(db, `${P1}/${sha("e")}.exe`, 10), /row-level security/);
await putObject(db, pathA, 1234);
record("SP5 admin can upload <project>/<sha256>.pdf", true);
const upd = await q(db, "update storage.objects set metadata = '{\"size\":1}' where name = $1 returning id", [pathA]);
const del = await q(db, "delete from storage.objects where name = $1 returning id", [pathA]);
record("SP6 admin cannot overwrite or delete stored files (no update/delete policy)", upd.length === 0 && del.length === 0);
record("SP7 admin can read (signed URL needs select)", (await q(db, "select 1 from storage.objects where name = $1", [pathA])).length === 1);
await as(db, STAFF);
record("SP8 staff cannot see project-docs files", (await q(db, "select 1 from storage.objects where bucket_id = 'project-docs'")).length === 0);
await as(db, OUTSIDER);
record("SP9 signed-in but not allowlisted cannot see files", (await q(db, "select 1 from storage.objects where bucket_id = 'project-docs'")).length === 0);
await as(db, "anon");
record("SP10 anon cannot see files", (await q(db, "select 1 from storage.objects where bucket_id = 'project-docs'")).length === 0);

// --- register ---
await as(db, ADMIN);
await expectError("RG1 register refused when the file is not in storage", () => register(db, P1, "x.pdf", PDF, 10, sha("b")), /ยังไม่พบไฟล์/);
await expectError("RG2 register refused when stored size differs", () => register(db, P1, "a.pdf", PDF, 999, sha("a")), /ขนาดไฟล์/);
await expectError("RG3 unsupported type refused", () => register(db, P1, "a.exe", "application/x-msdownload", 10, sha("a")), /ชนิดไฟล์ไม่รองรับ/);
await expectError("RG4 file over 20 MB refused", () => register(db, P1, "a.pdf", PDF, 20971521, sha("a")), /20 MB/);
await expectError("RG5 malformed checksum refused", () => register(db, P1, "a.pdf", PDF, 1234, "abc"), /รหัสตรวจสอบ/);
await expectError("RG6 quotation from another project refused", () => register(db, P2, "a.pdf", PDF, 1234, sha("a"), { quotation: existingQ }), /ไม่ได้อยู่ในโปรเจกต์นี้/);
const docA = (await register(db, P1, " ใบเสนอราคา ลูกค้า.pdf ", PDF, 1234, sha("a"), { quotation: existingQ })).id;
const [rowA] = await q(db, "select * from project_documents_mf where id = $1", [docA]);
record("RG7 registered: kind pdf, path <project>/<sha>.pdf, trimmed name, linked quotation",
  rowA.file_kind === "pdf" && rowA.storage_path === pathA && rowA.file_name === "ใบเสนอราคา ลูกค้า.pdf" && rowA.quotation_id === existingQ && rowA.uploaded_by === ADMIN);
await expectError("RG8 the same file again in the same project refused", () => register(db, P1, "copy.pdf", PDF, 1234, sha("a")), /มีในโปรเจกต์แล้ว: "ใบเสนอราคา ลูกค้า.pdf"/);
await putObject(db, `${P2}/${sha("a")}.pdf`, 1234);
const docA2 = (await register(db, P2, "same.pdf", PDF, 1234, sha("a"))).id;
record("RG9 the same file in another project is allowed (separate copy)", !!docA2);
await putObject(db, `${P1}/${sha("c")}.csv`, 300);
const docCsv = (await register(db, P1, "items.csv", CSV, 300, sha("c"))).id;
await putObject(db, `${P1}/${sha("d")}.xlsx`, 5000);
const docXlsx = (await register(db, P1, "items.xlsx", XLSX, 5000, sha("d"))).id;
record("RG10 CSV and XLSX registered with kinds csv / xlsx",
  (await q(db, "select string_agg(file_kind, ',' order by file_kind) k from project_documents_mf where id in ($1, $2)", [docCsv, docXlsx]))[0].k === "csv,xlsx");

for (const [label, who] of [["staff", STAFF], ["not allowlisted", OUTSIDER], ["admin not allowlisted", ADMIN_NOT_ALLOWED]]) {
  await as(db, who);
  await expectError(`P1 ${label} cannot register a document`, () => register(db, P1, "x.pdf", PDF, 1234, sha("a")), /Admin|permission/);
  await expectError(`P2 ${label} cannot archive`, () => q(db, "select archive_project_document($1, 'x')", [docA]), /Admin|permission/);
  await expectError(`P3 ${label} cannot import`, () => importDoc(db, docCsv, null, "x", HEADER, ITEMS), /Admin|permission/);
  record(`P4 ${label} reads no documents or extractions`,
    (await q(db, "select (select count(*) from project_documents_mf) + (select count(*) from document_extractions_mf) n"))[0].n == 0);
  await expectError(`P5 ${label} cannot insert a document row directly`, () =>
    q(db, "insert into project_documents_mf (project_id, file_kind, mime_type, file_name, size_bytes, sha256, storage_path) values ($1,'pdf',$2,'x',1,$3,'x')", [P1, PDF, sha("f")]), /permission/);
}
await as(db, "anon");
await expectError("P6 anon cannot call register", () => register(db, P1, "x.pdf", PDF, 1234, sha("a")), /permission/);
await expectError("P7 anon cannot read documents", () => q(db, "select * from project_documents_mf"), /permission/);
await as(db, ADMIN);
await expectError("P8 admin cannot update document rows directly", () => q(db, "update project_documents_mf set file_name = 'x'"), /permission/);
await expectError("P9 internal helpers not callable", () => q(db, "select mf_document_kind('application/pdf')"), /permission/);

// --- archive / restore ---
await expectError("AR1 archive without a reason refused", () => q(db, "select archive_project_document($1, ' ')", [docA]), /เหตุผล/);
await q(db, "select archive_project_document($1, 'อัปโหลดผิดไฟล์')", [docA]);
const [arch] = await q(db, "select archived_at is not null a, archive_reason, archived_by from project_documents_mf where id = $1", [docA]);
record("AR2 archived with reason and who; row kept", arch.a && arch.archive_reason === "อัปโหลดผิดไฟล์" && arch.archived_by === ADMIN);
await expectError("AR3 re-uploading an archived file tells you to restore it", () => register(db, P1, "again.pdf", PDF, 1234, sha("a")), /นำกลับมา/);
await q(db, "select restore_project_document($1)", [docA]);
record("AR4 restored", (await q(db, "select archived_at is null a, archive_reason is null r from project_documents_mf where id = $1", [docA]))[0].a);
await expectError("AR5 restoring a non-archived document refused", () => q(db, "select restore_project_document($1)", [docA]), /ไม่พบ/);

// --- link ---
await expectError("LK1 link to another project's quotation refused", async () => {
  const otherQ = (await q(db, "select save_quotation_draft(null, $1, 'ชุด P2', $2::jsonb, $3::jsonb) r", [P2, JSON.stringify({ doc_no: "QT-P2" }), JSON.stringify(ITEMS)]))[0].r.id;
  await q(db, "select link_project_document($1, $2)", [docA, otherQ]);
}, /ไม่ได้อยู่ในโปรเจกต์นี้/);
await q(db, "select link_project_document($1, null)", [docA]);
await q(db, "select link_project_document($1, $2)", [docA, existingQ]);
record("LK2 unlink and link again", (await q(db, "select quotation_id from project_documents_mf where id = $1", [docA]))[0].quotation_id === existingQ);

// --- import ---
await expectError("IM1 importing from a PDF refused", () => importDoc(db, docA, null, "จาก PDF", HEADER, ITEMS), /Excel \(XLSX\) หรือ CSV/);
const imp = await importDoc(db, docCsv, null, "นำเข้า CSV", HEADER, ITEMS, ["แถว 7 ไม่มีราคา — ไม่นำเข้า"]);
const [qi] = await q(db, "select status, revision_no, subtotal, vat_amount, total, doc_no from quotations_mf where id = $1", [imp.quotation_id]);
record("IM2 CSV import creates a DRAFT (new set, Rev.0) with server-computed totals",
  qi.status === "draft" && qi.revision_no === 0 && num(qi.subtotal) === 11000 && num(qi.vat_amount) === 770 && qi.doc_no === "QT-IMP-01", JSON.stringify(qi));
const [ex] = await q(db, "select method, status, quotation_id, source, warnings, result from document_extractions_mf where id = $1", [imp.extraction_id]);
record("IM3 extraction recorded: method csv, applied, mapping + warnings + items kept",
  ex.method === "csv" && ex.status === "applied" && ex.quotation_id === imp.quotation_id && ex.source.mapping.description === "B" && ex.warnings.length === 1 && ex.result.items.length === 2);
const evs = (await q(db, "select action, detail from quotation_events_mf where quotation_id = $1 order by id", [imp.quotation_id]));
record("IM4 history: created + imported (with file name)", evs.map((e) => e.action).join(",") === "created,imported" && evs[1].detail.file_name === "items.csv");
record("IM5 document linked to the imported quotation", (await q(db, "select quotation_id from project_documents_mf where id = $1", [docCsv]))[0].quotation_id === imp.quotation_id);
record("IM6 value unchanged: drafts are never counted",
  (await q(db, "select count(*) n from project_values_mf where project_id = $1", [P1]))[0].n == 0);

await q(db, "select confirm_quotation($1)", [imp.quotation_id]);
const imp2 = await importDoc(db, docXlsx, imp.quotation_id, null, { vat_mode: "exclusive", vat_rate: "7" }, [{ description: "โต๊ะทำงาน", quantity: "3", unit_price: "5000" }]);
const revs = await q(db, "select revision_no, status, doc_no, subtotal from quotations_mf where series_id = (select series_id from quotations_mf where id = $1) order by revision_no", [imp.quotation_id]);
record("IM7 Excel import into an existing set = new DRAFT revision; keeps the set's number; confirmed one untouched",
  revs.length === 2 && revs[0].status === "confirmed" && revs[1].status === "draft" && revs[1].doc_no === "QT-IMP-01" && num(revs[1].subtotal) === 15000, JSON.stringify(revs));
record("IM8 method excel recorded", (await q(db, "select method from document_extractions_mf where id = $1", [imp2.extraction_id]))[0].method === "excel");
record("IM9 value still the confirmed revision only (11,000)",
  num((await q(db, "select value_before_vat v from project_values_mf where project_id = $1", [P1]))[0].v) === 11000);

const countAll = async () => (await q(db, "select (select count(*) from quotation_series_mf) s, (select count(*) from quotations_mf) q, (select count(*) from document_extractions_mf) x"))[0];
let c0 = await countAll();
await expectError("IM10 importing into a set that already has a draft refused", () => importDoc(db, docXlsx, imp.quotation_id, null, {}, ITEMS), /มีฉบับร่าง/);
await expectError("IM11 invalid items refused", () => importDoc(db, docCsv, null, "ชุดผิด", { ...HEADER, doc_no: "QT-BAD" }, [{ description: "", quantity: "1", unit_price: "1" }]), /รายละเอียด/);
await expectError("IM12 another set's number refused (2A rule)", () => importDoc(db, docCsv, null, "ชุดเลขซ้ำ", { doc_no: "QT-OLD" }, ITEMS), /ถูกใช้แล้ว/);
await expectError("IM13 invalid VAT refused (2A rule)", () => importDoc(db, docCsv, null, "ชุด VAT", { doc_no: "QT-VATX", vat_mode: "inclusive", vat_rate: "-100" }, ITEMS), /อัตรา VAT/);
let c1 = await countAll();
record("IM14 refused imports left nothing behind (no set, revision or extraction)", JSON.stringify(c0) === JSON.stringify(c1), JSON.stringify([c0, c1]));
await q(db, "select archive_project_document($1, 'ทดสอบ')", [docCsv]);
await expectError("IM15 importing from an archived document refused", () => importDoc(db, docCsv, null, "จากไฟล์เก็บถาวร", { doc_no: "QT-ARCH" }, ITEMS), /เก็บถาวร/);
await q(db, "select restore_project_document($1)", [docCsv]);

// --- totals printed in the source document vs the database's own totals (PR #7 review) ---
// ITEMS: 2 x 5,000 + 1,000 = 11,000 before VAT, VAT 7% = 770, total 11,770
const tOk = await importDoc(db, docCsv, null, "ยอดตรง", { ...HEADER, doc_no: "QT-TOT-1" }, ITEMS, [],
  { subtotal: "11000.00", vat: "770.00", total: "11770.00" });
const [xOk] = await q(db, "select warnings, result from document_extractions_mf where id = $1", [tOk.extraction_id]);
record("TT1 matching totals: no warning, comparison stored (document / system / difference)",
  tOk.totals_mismatch === false && xOk.warnings.length === 0 && xOk.result.totals_check.mismatch === false &&
  num(xOk.result.totals_check.compared.total.document) === 11770 && num(xOk.result.totals_check.compared.total.difference) === 0,
  JSON.stringify(xOk.result.totals_check));
const tBad = await importDoc(db, docCsv, null, "ยอดไม่ตรง", { ...HEADER, doc_no: "QT-TOT-2" }, ITEMS, ["แถว 9: ผู้ใช้เลือกไม่นำเข้า"],
  { subtotal: "11000.00", vat: "700.00", total: "11700.00" });
const [xBad] = await q(db, "select warnings, result from document_extractions_mf where id = $1", [tBad.extraction_id]);
const [evBad] = await q(db, "select detail from quotation_events_mf where quotation_id = $1 and action = 'imported'", [tBad.quotation_id]);
record("TT2 different VAT and total: still a draft, two warnings first (with both amounts), user warning kept",
  tBad.totals_mismatch === true && xBad.warnings.length === 3 &&
  xBad.warnings[0] === "VAT ในเอกสารต้นฉบับ 700.00 ไม่ตรงกับที่ระบบคำนวณ 770.00 (ต่าง 70.00)" &&
  /^ยอดสุทธิ ในเอกสารต้นฉบับ 11,700\.00 ไม่ตรงกับที่ระบบคำนวณ 11,770\.00/.test(xBad.warnings[1]) && xBad.warnings[2] === "แถว 9: ผู้ใช้เลือกไม่นำเข้า",
  JSON.stringify(xBad.warnings));
record("TT3 the mismatch is in the quotation history (for review later)", evBad.detail.totals_mismatch === true && evBad.detail.warnings === 3);
const tNone = await importDoc(db, docCsv, null, "ไม่มียอด", { ...HEADER, doc_no: "QT-TOT-3" }, ITEMS);
const [xNone] = await q(db, "select result from document_extractions_mf where id = $1", [tNone.extraction_id]);
record("TT4 no document totals: nothing compared, no mismatch", tNone.totals_mismatch === false && JSON.stringify(xNone.result.totals_check.compared) === "{}");
c0 = await countAll();
await expectError("TT5 document totals that are not 2-dp numbers refused", () =>
  importDoc(db, docCsv, null, "ยอดผิด", { ...HEADER, doc_no: "QT-TOT-4" }, ITEMS, [], { total: "12,50" }), /ยอดจากเอกสารต้นฉบับ/);
await expectError("TT6 unknown total keys refused", () =>
  importDoc(db, docCsv, null, "ยอดผิด", { ...HEADER, doc_no: "QT-TOT-5" }, ITEMS, [], { grand: "1.00" }), /ยอดจากเอกสารต้นฉบับ/);
record("TT7 refused imports left nothing behind", JSON.stringify(c0) === JSON.stringify(await countAll()));

// --- retry after a dropped connection: the same request id never makes a second draft ---
const RID = "77777777-0000-4000-8000-000000000001";
const r1 = await importDoc(db, docCsv, null, "ลองซ้ำ", { ...HEADER, doc_no: "QT-RID-1" }, ITEMS, [], null, RID);
c0 = await countAll();
const r2 = await importDoc(db, docCsv, null, "ลองซ้ำ", { ...HEADER, doc_no: "QT-RID-1" }, ITEMS, [], null, RID);
record("RQ1 same request id again returns the same draft, creates nothing",
  r2.repeated === true && r2.quotation_id === r1.quotation_id && r2.extraction_id === r1.extraction_id && JSON.stringify(c0) === JSON.stringify(await countAll()));
await expectError("RQ2 a request id used for another document refused", () =>
  importDoc(db, docXlsx, null, "เอกสารอื่น", { ...HEADER, doc_no: "QT-RID-2" }, ITEMS, [], null, RID), /เอกสารอื่น/);

// --- constraints for 2C ---
await as(db, "postgres");
await expectError("EX1 AI fields only allowed on method ai", () =>
  q(db, "insert into document_extractions_mf (document_id, method, status, model) values ($1, 'csv', 'extracted', 'x')", [docCsv]), /ai_fields/);
await q(db, "insert into document_extractions_mf (document_id, method, status, model, input_tokens, output_tokens, est_cost_usd) values ($1, 'ai', 'extracted', 'claude-opus-5-5', 10, 5, 0.0001)", [docA]);
record("EX2 an AI extraction row (Phase 2C shape) is accepted", true);
await expectError("EX3 applied extraction must name its quotation", () =>
  q(db, "insert into document_extractions_mf (document_id, method, status) values ($1, 'csv', 'applied')", [docCsv]), /applied_ck/);

// --- rollback ---
await expectError("B1 rollback refuses while documents exist", () => db.exec(ROLLBACK), /Rollback aborted/);
await db.exec("rollback").catch(() => {});
const clean = await fresh();
await clean.exec(MIGRATION);
await clean.exec(MIGRATION);
record("B2 migration can be re-run", true);
await clean.exec(ROLLBACK);
const leftovers = await q(clean, "select (select count(*) from pg_tables where tablename in ('project_documents_mf','document_extractions_mf')) t, (select count(*) from storage.buckets where id = 'project-docs') b, (select count(*) from pg_policies where policyname like 'project_docs%') p");
record("B3 rollback removes tables, bucket and policies", leftovers[0].t == 0 && leftovers[0].b == 0 && leftovers[0].p == 0, JSON.stringify(leftovers));
await clean.exec(MIGRATION);
record("B4 migration applies again after rollback", true);

let fail = 0;
for (const r of results) {
  if (!r.ok) fail++;
  console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok ? "" : `  -> ${r.detail}`}`);
}
console.log(`${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
