// DB tests — Documents Phase 2C (AI off). In-memory Postgres (PGlite); never connects to any Supabase project.
//
//   node supabase/tests/documents_phase2c/run.mjs
//
// Loads the Phase 1 test baseline + Phase 1 + 2A + 2B migrations + a storage stand-in (as in the 2B tests), creates
// 2B-era data, then applies 2C and checks: supplier quotations never touch sales value, kinds can't be mixed,
// AI extractions (mock results) go through the same import, permissions, idempotency and rollback.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const BASELINE = read("tests/projects_phase1/baseline.sql");
const PHASE1 = read("migrations/20261219000000_projects_phase1.sql");
const PHASE2A = read("migrations/20261220000000_quotations_phase2a.sql");
const PHASE2B = read("migrations/20261221000000_documents_phase2b.sql");
const MIGRATION = read("migrations/20261222000000_documents_phase2c.sql");
const ROLLBACK = read("rollback/20261222000000_documents_phase2c_rollback.sql");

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
const PNG = "image/png";
const CSV = "text/csv";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const sha = (c) => c.repeat(64);

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });
const q = async (db, sql, params) => (await db.query(sql, params)).rows;
const num = (v) => Number(v);
async function as(db, who) {
  await db.exec("reset role");
  if (who === "anon") await db.exec("select set_config('test.uid', '', false); set role anon;");
  else if (who === "postgres") await db.exec("select set_config('test.uid', '', false);");
  else await db.exec(`select set_config('test.uid', '${who}', false); set role authenticated;`);
}
async function expectError(name, fn, match) {
  try {
    await fn();
    record(name, false, "no error raised");
  } catch (e) {
    const msg = `${e.message}${e.hint ? " | hint: " + e.hint : ""}`;
    record(name, match ? match.test(msg) : true, msg);
  }
}
async function fresh() {
  const db = new PGlite();
  await db.exec(BASELINE);
  await db.exec(STORAGE_STUB);
  await db.exec(PHASE1);
  await db.exec(PHASE2A);
  await db.exec(PHASE2B);
  await db.exec(`insert into profiles_mf (id, role, full_name) values ('${ADMIN_NOT_ALLOWED}', 'admin', 'Admin Not Allowlisted');`);
  return db;
}
async function addDoc(db, project, name, mime, ext, c, type = "sales_quote") {
  await as(db, ADMIN);
  await q(db, "insert into storage.objects (bucket_id, name, metadata) values ('project-docs', $1, '{\"size\": 100}')", [`${project}/${sha(c)}.${ext}`]);
  return (await q(db, "select register_project_document($1, $2, $3, 100, $4, $5) r", [project, name, mime, sha(c), type]))[0].r.id;
}
const ITEMS = [
  { item_code: "D-01", description: "โต๊ะทำงาน", group_name: "เฟอร์นิเจอร์", unit: "ตัว", quantity: "2", unit_price: "5000.00", discount_amount: "0.00" },
  { description: "ค่าติดตั้ง", quantity: "1", unit_price: "1000.00", discount_amount: "0.00" },
];
// supplier: 10 x 1,200.50 USD + 1 x 500 = 12,505.00, VAT none
const SUP_ITEMS = [
  { item_code: "FR-160", description: "Desk frame 160", unit: "set", quantity: "10", unit_price: "1200.50", discount_amount: "0" },
  { description: "Freight", quantity: "1", unit_price: "500", discount_amount: "0" },
];
const SUP_HEADER = { supplier_name: "Acme Furniture Co.", doc_no: "PI-2026-77", currency: "USD", vat_mode: "none", discount_amount: "0" };
const salesImport = (db, doc, series, header, items, opts = {}) =>
  q(db, "select import_quotation_from_document($1, null, $2, $3::jsonb, $4::jsonb, '{}'::jsonb, $5::jsonb, $6::jsonb, $7, $8) r",
    [doc, series, JSON.stringify(header), JSON.stringify(items), JSON.stringify(opts.warnings ?? []),
     opts.totals ? JSON.stringify(opts.totals) : null, opts.request ?? null, opts.extraction ?? null]).then((r) => r[0].r);
const supplierImport = (db, doc, header, items, opts = {}) =>
  q(db, "select import_supplier_quote_from_document($1, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8) r",
    [doc, JSON.stringify(header), JSON.stringify(items), JSON.stringify(opts.source ?? {}), JSON.stringify(opts.warnings ?? []),
     opts.totals ? JSON.stringify(opts.totals) : null, opts.request ?? null, opts.extraction ?? null]).then((r) => r[0].r);
const MOCK = (items, header = {}) => ({ mock: true, header, items, totals: {} });
const saveAi = (db, doc, result, request = null, model = "mock") =>
  q(db, "select save_ai_extraction($1, $2, $3::jsonb, $4) r", [doc, model, JSON.stringify(result), request]).then((r) => r[0].r);

// ---------------------------------------------------------------------------
const db = await fresh();
await as(db, ADMIN);
const P1 = (await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งาน 2C') returning id", [CUST_A]))[0].id;
const P2 = (await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งาน 2C อื่น') returning id", [CUST_A]))[0].id;
// 2B-era data: a CSV imported as a sales draft, then confirmed (value 11,000)
const csv2b = await addDoc(db, P1, "sales.csv", CSV, "csv", "1");
const imp2b = (await q(db, "select import_quotation_from_document($1, null, 'งานหลัก', $2::jsonb, $3::jsonb) r",
  [csv2b, JSON.stringify({ doc_no: "QT-2C-01", vat_mode: "exclusive", vat_rate: "7" }), JSON.stringify(ITEMS)]))[0].r;
await q(db, "select confirm_quotation($1)", [imp2b.quotation_id]);
await as(db, "postgres");
const snap = async () =>
  (await q(db, `select (select count(*) from quotations_mf) q, (select count(*) from quotation_items_mf) i,
    (select count(*) from document_extractions_mf) x, (select count(*) from project_documents_mf) d,
    (select coalesce(sum(value_before_vat), 0) from project_values_mf) v`))[0];
const before = await snap();
await db.exec(MIGRATION);
record("M1 2C applies on top of 2B; existing rows and project value unchanged", JSON.stringify(before) === JSON.stringify(await snap()), JSON.stringify(before));
const [oldX] = await q(db, "select status, quotation_id, supplier_quote_id, apply_request_id from document_extractions_mf where id = $1", [imp2b.extraction_id]);
record("M2 2B extraction rows still valid (applied to a sales quotation, no supplier link)",
  oldX.status === "applied" && oldX.quotation_id === imp2b.quotation_id && oldX.supplier_quote_id === null && oldX.apply_request_id === null);
const sig = await q(db, "select pg_get_function_identity_arguments(oid) a from pg_proc where proname = 'import_quotation_from_document'");
record("M3 one sales import function (10 args, the 9-arg 2B call still resolves via defaults)", sig.length === 1 && /p_extraction_id uuid/.test(sig[0].a));

// --- the 2B call shape keeps working ---
await as(db, ADMIN);
const csv2 = await addDoc(db, P1, "sales2.csv", CSV, "csv", "2");
const old9 = (await q(db, "select import_quotation_from_document($1, null, 'งานเสริม', $2::jsonb, $3::jsonb, '{}'::jsonb, '[]'::jsonb, null, null) r",
  [csv2, JSON.stringify({ doc_no: "QT-2C-02" }), JSON.stringify(ITEMS)]))[0].r;
record("C1 2B-style call (9 args) still imports a sales draft", !!old9.quotation_id);

// --- document types ---
const supCsv = await addDoc(db, P1, "supplier.csv", CSV, "csv", "3", "supplier_quote");
record("DT1 a document can be registered as a supplier quotation",
  (await q(db, "select doc_type from project_documents_mf where id = $1", [supCsv]))[0].doc_type === "supplier_quote");
const wrongType = await addDoc(db, P1, "oops.csv", CSV, "csv", "4");
await q(db, "select set_project_document_type($1, 'supplier_quote')", [wrongType]);
const dtEv = await q(db, "select action, detail, actor from project_document_events_mf where document_id = $1", [wrongType]);
record("DT2 an unused document's type is corrected in place (no re-upload) and the change is in its history",
  (await q(db, "select doc_type from project_documents_mf where id = $1", [wrongType]))[0].doc_type === "supplier_quote"
  && dtEv.length === 1 && dtEv[0].detail.from === "sales_quote" && dtEv[0].detail.to === "supplier_quote" && dtEv[0].actor === ADMIN,
  JSON.stringify(dtEv));
await expectError("DT3 a document behind a live sales quotation can't become a supplier document",
  () => q(db, "select set_project_document_type($1, 'supplier_quote', 'ผิด')", [csv2b]), /ใบเสนอราคาขายจากเอกสารนี้ที่ใช้งานอยู่: QT-2C-01/);
await expectError("DT3b a used document needs a reason for any type change",
  () => q(db, "select set_project_document_type($1, 'other')", [csv2b]), /ต้องระบุเหตุผล/);
await expectError("DT4 unknown type refused", () => q(db, "select set_project_document_type($1, 'invoice')", [wrongType]), /ประเภทเอกสารไม่ถูกต้อง/);

// --- separation: sales and supplier can't be mixed ---
const c0 = await snap();
await expectError("SEP1 a supplier document can't be imported as a SALES quotation",
  () => salesImport(db, supCsv, "ผิดประเภท", { doc_no: "QT-X" }, ITEMS), /Supplier \(ต้นทุน\)/);
await expectError("SEP2 a sales document can't be imported as a SUPPLIER quotation",
  () => supplierImport(db, csv2, SUP_HEADER, SUP_ITEMS), /ไม่ได้เป็นประเภท/);
await expectError("SEP3 a supplier document can't be linked to a sales quotation",
  () => q(db, "select link_project_document($1, $2)", [supCsv, imp2b.quotation_id]), /ผูกกับใบเสนอราคาขายไม่ได้/);
await expectError("SEP3b registering a supplier document under a sales quotation refused",
  () => q(db, "insert into storage.objects (bucket_id, name, metadata) values ('project-docs', $1, '{\"size\": 100}')", [`${P1}/${sha("8")}.csv`])
    .then(() => q(db, "select register_project_document($1, 'sup-linked.csv', $2, 100, $3, 'supplier_quote', $4)", [P1, CSV, sha("8"), imp2b.quotation_id])),
  /supplier_no_sales_link/);
record("SEP4 refused imports left nothing behind", JSON.stringify(c0) === JSON.stringify(await snap()));

// --- supplier quotation import ---
const valueBefore = (await q(db, "select value_before_vat v, confirmed_sets n from project_values_mf where project_id = $1", [P1]))[0];
const sq = await supplierImport(db, supCsv, SUP_HEADER, SUP_ITEMS, {
  source: { sheet: "S1" }, warnings: ["แถว 9: ผู้ใช้เลือกไม่นำเข้า"], totals: { total: "12505.00" }, request: "99999999-0000-4000-8000-000000000001",
});
const [s1] = await q(db, "select status, currency, supplier_name, doc_no, subtotal, vat_amount, total, document_id, project_id from supplier_quotes_mf where id = $1", [sq.supplier_quote_id]);
record("SQ1 supplier CSV -> DRAFT supplier quote in its own currency (USD), totals computed by the DB",
  s1.status === "draft" && s1.currency === "USD" && s1.supplier_name === "Acme Furniture Co." && num(s1.subtotal) === 12505 &&
  num(s1.vat_amount) === 0 && num(s1.total) === 12505 && s1.document_id === supCsv && s1.project_id === P1, JSON.stringify(s1));
const sItems = await q(db, "select line_no, item_code, quantity, unit_price, line_total, product_id from supplier_quote_items_mf where supplier_quote_id = $1 order by line_no", [sq.supplier_quote_id]);
record("SQ2 items stored with stable ids, product link empty (Phase 3)",
  sItems.length === 2 && num(sItems[0].line_total) === 12005 && sItems.every((i) => i.product_id === null));
const [sx] = await q(db, "select method, status, quotation_id, supplier_quote_id, warnings, result from document_extractions_mf where id = $1", [sq.extraction_id]);
record("SQ3 extraction: csv, applied to the SUPPLIER quote only, totals check stored",
  sx.method === "csv" && sx.status === "applied" && sx.quotation_id === null && sx.supplier_quote_id === sq.supplier_quote_id &&
  sx.result.totals_check.mismatch === false && sx.warnings.length === 1);
const valueAfter = (await q(db, "select value_before_vat v, confirmed_sets n from project_values_mf where project_id = $1", [P1]))[0];
record("SQ4 project SALES value unchanged by a supplier quote (11,000 before and after)",
  num(valueBefore.v) === 11000 && JSON.stringify(valueBefore) === JSON.stringify(valueAfter), JSON.stringify([valueBefore, valueAfter]));
record("SQ5 no sales quotation was created and the document has no sales link",
  (await snap()).q === c0.q && (await q(db, "select quotation_id from project_documents_mf where id = $1", [supCsv]))[0].quotation_id === null);
const sev = await q(db, "select action, detail from supplier_quote_events_mf where supplier_quote_id = $1", [sq.supplier_quote_id]);
record("SQ6 history: imported (file, method, warnings)", sev.length === 1 && sev[0].action === "imported" && sev[0].detail.file_name === "supplier.csv");
const again = await supplierImport(db, supCsv, SUP_HEADER, SUP_ITEMS, { request: "99999999-0000-4000-8000-000000000001" });
record("SQ7 same request id again returns the same supplier quote (no duplicate)",
  again.repeated === true && again.supplier_quote_id === sq.supplier_quote_id &&
  (await q(db, "select count(*) n from supplier_quotes_mf"))[0].n == 1);
await expectError("SQ8 same supplier number twice in one project refused", () => supplierImport(db, wrongType, SUP_HEADER, SUP_ITEMS), /มีราคาจาก Acme Furniture Co\. เลขที่ PI-2026-77 แล้ว/);
await expectError("SQ9 supplier name required", () => supplierImport(db, wrongType, { ...SUP_HEADER, supplier_name: " " }, SUP_ITEMS), /ชื่อ Supplier/);
await expectError("SQ10 currency must be a 3-letter code", () => supplierImport(db, wrongType, { ...SUP_HEADER, doc_no: "X", currency: "US$" }, SUP_ITEMS), /สกุลเงิน/);
const mis = await supplierImport(db, wrongType, { ...SUP_HEADER, doc_no: "PI-2026-78", vat_mode: "exclusive", vat_rate: "7" }, SUP_ITEMS, { totals: { vat: "800.00" } });
const [mx] = await q(db, "select warnings from document_extractions_mf where id = $1", [mis.extraction_id]);
record("SQ11 supplier totals mismatch -> warning stored (amounts in the quote's currency)",
  mis.totals_mismatch === true && mx.warnings[0] === "VAT ในเอกสารต้นฉบับ 800.00 ไม่ตรงกับที่ระบบคำนวณ 875.35 (ต่าง 75.35)", JSON.stringify(mx.warnings));

// --- record / void ---
await q(db, "select record_supplier_quote($1)", [sq.supplier_quote_id]);
record("RV1 draft -> recorded", (await q(db, "select status, recorded_by from supplier_quotes_mf where id = $1", [sq.supplier_quote_id]))[0].recorded_by === ADMIN);
await expectError("RV2 recording twice refused", () => q(db, "select record_supplier_quote($1)", [sq.supplier_quote_id]), /เฉพาะฉบับร่าง/);
await expectError("RV3 void needs a reason", () => q(db, "select void_supplier_quote($1, ' ')", [sq.supplier_quote_id]), /เหตุผล/);
await q(db, "select void_supplier_quote($1, 'Supplier ส่งราคาใหม่')", [sq.supplier_quote_id]);
const [v1] = await q(db, "select status, void_reason from supplier_quotes_mf where id = $1", [sq.supplier_quote_id]);
record("RV4 recorded -> void with reason, row kept", v1.status === "void" && v1.void_reason === "Supplier ส่งราคาใหม่");
const supCsv2 = await addDoc(db, P1, "supplier-v2.csv", CSV, "csv", "5", "supplier_quote");
const reuse = await supplierImport(db, supCsv2, SUP_HEADER, SUP_ITEMS);
record("RV5 after void, the same supplier number can be imported again", !!reuse.supplier_quote_id);
record("RV6 sales value still 11,000 after recording/voiding supplier quotes",
  num((await q(db, "select value_before_vat v from project_values_mf where project_id = $1", [P1]))[0].v) === 11000);

// --- AI path (mock results only) ---
const pdf = await addDoc(db, P1, "quote.pdf", PDF, "pdf", "6");
const png = await addDoc(db, P1, "supplier-photo.png", PNG, "png", "7", "supplier_quote");
// --- AI reading is off in the database until it is marked as a test database ---
const mode0 = await q(db, "select get_ai_extract_mode() m");
record("AO1 after the migration the database says AI reading is off", mode0[0].m === "off");
await expectError("AO2 while off, even an admin can't store a (mock) reader result", () => saveAi(db, pdf, MOCK(ITEMS)), /ปิดอยู่ในระบบนี้/);
await as(db, "postgres");
await expectError("AO3 mock mode can't be switched on in a production database",
  () => q(db, "update runtime_settings_mf set ai_extract_mode = 'mock'"), /mock_only_in_test/);
for (const role of ["authenticated", "service_role", "anon"]) {
  await db.exec(`reset role; set role ${role};`);
  await expectError(`AO4 ${role} can't read or change the AI switch`, () => q(db, "update runtime_settings_mf set environment = 'test', ai_extract_mode = 'mock'"), /permission denied/);
}
await db.exec("reset role");
await q(db, "update runtime_settings_mf set environment = 'test', ai_extract_mode = 'mock'");
await as(db, ADMIN);
record("AO5 a test database reports mock", (await q(db, "select get_ai_extract_mode() m"))[0].m === "mock");
await expectError("AO6 even in a test database, only mock results are accepted (no real model)",
  () => saveAi(db, pdf, { ...MOCK(ITEMS), mock: false }, null, "claude-opus-5-5"), /เฉพาะผลจำลอง/);
await expectError("AO7 token/cost figures (a real call) refused",
  () => q(db, "select save_ai_extraction($1, 'mock', $2::jsonb, null, 100, 10, 0.01)", [pdf, JSON.stringify(MOCK(ITEMS))]), /เฉพาะผลจำลอง/);
await expectError("AI1 reading an Excel/CSV through the AI path refused", () => saveAi(db, csv2, MOCK(ITEMS)), /เฉพาะ PDF หรือรูปภาพ/);
await expectError("AI2 a result without items refused", () => saveAi(db, pdf, { mock: true, header: {} }), /ต้องมี items/);
await expectError("AI3 a PDF can't be imported directly (must be read first)", () => salesImport(db, pdf, "PDF ตรง", { doc_no: "QT-PDF" }, ITEMS), /อ่านข้อมูลก่อน/);
const ai1 = await saveAi(db, pdf, MOCK(ITEMS, { doc_no: "QT-AI-1" }), "88888888-0000-4000-8000-000000000001");
const [ax] = await q(db, "select method, status, model, input_tokens, est_cost_usd, result from document_extractions_mf where id = $1", [ai1.extraction_id]);
record("AI4 read result stored as an 'extracted' AI extraction (model mock, no cost)",
  ax.method === "ai" && ax.status === "extracted" && ax.model === "mock" && ax.input_tokens === null && ax.est_cost_usd === null && ax.result.mock === true);
const ai1b = await saveAi(db, pdf, MOCK(ITEMS), "88888888-0000-4000-8000-000000000001");
record("AI5 the same read request again returns the same extraction", ai1b.repeated === true && ai1b.extraction_id === ai1.extraction_id);
const aiImp = await salesImport(db, pdf, "จาก PDF", { doc_no: "QT-AI-1", vat_mode: "exclusive", vat_rate: "7" }, ITEMS,
  { extraction: ai1.extraction_id, request: "88888888-0000-4000-8000-000000000002", totals: { total: "11770.00" } });
const [ax2] = await q(db, "select status, quotation_id, apply_request_id, result from document_extractions_mf where id = $1", [ai1.extraction_id]);
const [aq] = await q(db, "select status, subtotal from quotations_mf where id = $1", [aiImp.quotation_id]);
record("AI6 reviewed AI result -> sales DRAFT; the same extraction row becomes applied, raw result kept",
  aq.status === "draft" && num(aq.subtotal) === 11000 && aiImp.extraction_id === ai1.extraction_id && ax2.status === "applied" &&
  ax2.quotation_id === aiImp.quotation_id && ax2.result.mock === true && ax2.result.applied.items.length === 2 &&
  ax2.result.totals_check.mismatch === false && ax2.apply_request_id === "88888888-0000-4000-8000-000000000002");
const aev = await q(db, "select detail from quotation_events_mf where quotation_id = $1 and action = 'imported'", [aiImp.quotation_id]);
record("AI7 sales history notes the AI method", aev[0].detail.method === "ai");
const aiRep = await salesImport(db, pdf, "จาก PDF", { doc_no: "QT-AI-1" }, ITEMS,
  { extraction: ai1.extraction_id, request: "88888888-0000-4000-8000-000000000002" });
record("AI8 retry of the same apply returns the same draft", aiRep.repeated === true && aiRep.quotation_id === aiImp.quotation_id);
await expectError("AI9 an applied AI result can't be used again", () => salesImport(db, pdf, "อีกรอบ", { doc_no: "QT-AI-9" }, ITEMS, { extraction: ai1.extraction_id }), /ถูกใช้ไปแล้ว/);
const aiS = await saveAi(db, png, MOCK(SUP_ITEMS, SUP_HEADER));
await expectError("AI10 an extraction of another document refused", () => salesImport(db, pdf, "ข้าม", { doc_no: "QT-AI-10" }, ITEMS, { extraction: aiS.extraction_id }), /ไม่พบผลการอ่าน/);
const aiSup = await supplierImport(db, png, { ...SUP_HEADER, doc_no: "PI-PHOTO-1" }, SUP_ITEMS, { extraction: aiS.extraction_id });
record("AI11 supplier photo -> AI result -> supplier DRAFT; sales untouched",
  !!aiSup.supplier_quote_id && (await q(db, "select supplier_quote_id, quotation_id from document_extractions_mf where id = $1", [aiS.extraction_id]))[0].quotation_id === null);
await as(db, "postgres");
await expectError("AI12 an extraction can never point at both a sales and a supplier quote",
  () => q(db, "update document_extractions_mf set quotation_id = $1 where id = $2", [aiImp.quotation_id, aiS.extraction_id]), /applied_ck/);

await as(db, "postgres");
await q(db, "update runtime_settings_mf set ai_extract_mode = 'off'");
await as(db, ADMIN);
await expectError("AO8 switched off again: a stored reader result can't be imported",
  () => supplierImport(db, png, { ...SUP_HEADER, doc_no: "AO8" }, SUP_ITEMS, { extraction: aiS.extraction_id }), /ปิดอยู่ในระบบนี้/);
await as(db, "postgres");
await q(db, "update runtime_settings_mf set ai_extract_mode = 'mock'");
await as(db, ADMIN);

// --- correcting a wrong type after the document was used: no re-upload, nothing deleted, history kept ---
const tcDoc = await addDoc(db, P1, "tc.csv", CSV, "csv", "e");
const tcSale = await salesImport(db, tcDoc, "ผิดประเภท", { doc_no: "QT-TC-1" }, ITEMS);
await expectError("TC1 still behind a live sales draft -> refused, says which one and what to do",
  () => q(db, "select set_project_document_type($1, 'supplier_quote', 'อัปโหลดผิด')", [tcDoc]), /QT-TC-1 Rev\.0.*\| hint: ยกเลิกใบเสนอราคาขาย/);
await q(db, "select void_quotation($1, 'เอกสารนี้เป็นราคา Supplier')", [tcSale.quotation_id]);
await expectError("TC2 used document: reason required", () => q(db, "select set_project_document_type($1, 'supplier_quote')", [tcDoc]), /ต้องระบุเหตุผล/);
const valBefore = (await q(db, "select coalesce(sum(value_before_vat),0) v from project_values_mf"))[0].v;
await q(db, "select set_project_document_type($1, 'supplier_quote', 'อัปโหลดผิดประเภท')", [tcDoc]);
const [tcD] = await q(db, "select doc_type, quotation_id, storage_path from project_documents_mf where id = $1", [tcDoc]);
const [tcE] = await q(db, "select detail from project_document_events_mf where document_id = $1", [tcDoc]);
const [tcX] = await q(db, "select status, quotation_id from document_extractions_mf where id = $1", [tcSale.extraction_id]);
const [tcQ] = await q(db, "select status from quotations_mf where id = $1", [tcSale.quotation_id]);
record("TC3 corrected in place: same file, link to the void sales draft moved to history, old import + void draft kept",
  tcD.doc_type === "supplier_quote" && tcD.quotation_id === null && tcE.detail.reason === "อัปโหลดผิดประเภท"
  && tcE.detail.unlinked_quotation_id === tcSale.quotation_id && tcX.status === "applied" && tcX.quotation_id === tcSale.quotation_id
  && tcQ.status === "void", JSON.stringify({ tcD, tcE, tcX, tcQ }));
const tcSup = await supplierImport(db, tcDoc, { ...SUP_HEADER, doc_no: "PI-TC-1" }, SUP_ITEMS);
record("TC4 the same file now imports as a supplier price; sales value unchanged",
  !!tcSup.supplier_quote_id && (await q(db, "select coalesce(sum(value_before_vat),0) v from project_values_mf"))[0].v === valBefore);
await expectError("TC5 back to sales refused while its supplier price is live",
  () => q(db, "select set_project_document_type($1, 'sales_quote', 'x')", [tcDoc]), /ราคา Supplier จากเอกสารนี้ที่ใช้งานอยู่: Acme Furniture Co\. · PI-TC-1/);
const tcPdf = await addDoc(db, P1, "tc.pdf", PDF, "pdf", "f");
await saveAi(db, tcPdf, MOCK(ITEMS));
await q(db, "select set_project_document_type($1, 'supplier_quote')", [tcPdf]);
const [tcPx] = await q(db, "select status from document_extractions_mf where document_id = $1", [tcPdf]);
const [tcPe] = await q(db, "select detail from project_document_events_mf where document_id = $1", [tcPdf]);
record("TC6 an unread result of the old type is set aside (kept, 'discarded'), noted in history",
  tcPx.status === "discarded" && tcPe.detail.discarded_reads === 1, JSON.stringify({ tcPx, tcPe }));
record("TC7 same type again is a no-op (no extra history)",
  (await q(db, "select set_project_document_type($1, 'supplier_quote') r", [tcPdf]))[0].r.changed === false
  && (await q(db, "select count(*) c from project_document_events_mf where document_id = $1", [tcPdf]))[0].c == 1);
await expectError("TC8 history can't be edited or deleted, even by an admin",
  () => q(db, "delete from project_document_events_mf where document_id = $1", [tcPdf]), /permission denied/);
await q(db, "select archive_project_document($1, 'เก็บ')", [tcPdf]);
await expectError("TC9 archived document: type can't be changed", () => q(db, "select set_project_document_type($1, 'other')", [tcPdf]), /เก็บถาวร/);

// --- permissions ---
for (const [who, label] of [[STAFF, "staff"], [OUTSIDER, "signed-in outsider"], [ADMIN_NOT_ALLOWED, "admin not allowlisted"]]) {
  await as(db, who);
  const rows = await q(db, "select (select count(*) from supplier_quotes_mf) a, (select count(*) from supplier_quote_items_mf) b, (select count(*) from supplier_quote_events_mf) c, (select count(*) from project_document_events_mf) e");
  record(`PM ${label}: sees no supplier quotes, items, history or document history`, rows[0].a == 0 && rows[0].b == 0 && rows[0].c == 0 && rows[0].e == 0);
  record(`PM ${label}: AI mode visible only as off/mock`, ["off", "mock"].includes((await q(db, "select get_ai_extract_mode() m"))[0].m));
  await expectError(`PM ${label}: can't import a supplier quote`, () => supplierImport(db, supCsv2, { ...SUP_HEADER, doc_no: "Z" }, SUP_ITEMS), /Admin|permission/);
  await expectError(`PM ${label}: can't store an AI result`, () => saveAi(db, pdf, MOCK(ITEMS)), /Admin|permission/);
  await expectError(`PM ${label}: can't change a document type`, () => q(db, "select set_project_document_type($1, 'other')", [wrongType]), /Admin|permission/);
  await expectError(`PM ${label}: can't record or void`, () => q(db, "select record_supplier_quote($1)", [reuse.supplier_quote_id]), /Admin|permission/);
}
await as(db, "anon");
for (const fn of ["import_supplier_quote_from_document(null, null, null)", "save_ai_extraction(null, null, null, null)", "record_supplier_quote(null)", "set_project_document_type(null, null)"]) {
  await expectError(`PM anon: ${fn.split("(")[0]} not executable`, () => q(db, `select ${fn}`), /permission denied/);
}
await expectError("PM anon: supplier table not readable", () => q(db, "select * from supplier_quotes_mf"), /permission denied/);
await as(db, ADMIN);
for (const fn of ["mf_import_prepare(null, null, null, 'sales', null, null)", "mf_totals_check(null, null)", "mf_supplier_quote_recalc(null)", "mf_import_finish(null, null, null, null, null, null, null, null, null)"]) {
  await expectError(`PM admin: helper ${fn.split("(")[0]} not callable directly`, () => q(db, `select ${fn}`), /permission denied/);
}
await expectError("PM admin: no direct insert into supplier quotes", () => q(db, "insert into supplier_quotes_mf (project_id, supplier_name) values ($1, 'x')", [P1]), /permission denied/);

// --- rollback ---
await as(db, "postgres");
await expectError("B1 rollback refuses while supplier quotes / AI extractions exist", () => db.exec(ROLLBACK), /Rollback aborted/);
await db.exec("rollback");
await db.exec(MIGRATION);
record("B2 migration can be re-run", true);
const db2 = await fresh();
await as(db2, ADMIN);
const P9 = (await q(db2, "insert into projects_mf (customer_id, name) values ($1, 'งาน rollback') returning id", [CUST_A]))[0].id;
await as(db2, "postgres");
await db2.exec(MIGRATION);
await db2.exec(ROLLBACK);
const gone = await q(db2, "select (select count(*) from pg_class where relname like 'supplier_quote%') t, (select count(*) from pg_proc where proname in ('save_ai_extraction','import_supplier_quote_from_document','mf_import_prepare')) f, (select pg_get_function_identity_arguments(oid) from pg_proc where proname = 'import_quotation_from_document') s");
record("B3 rollback removes 2C and restores the 2B import function", gone[0].t == 0 && gone[0].f == 0 && !/p_extraction_id/.test(gone[0].s), JSON.stringify(gone[0]));
const d9 = await addDoc(db2, P9, "after-rollback.csv", CSV, "csv", "9");
const r9 = (await q(db2, "select import_quotation_from_document($1, null, 'หลัง rollback', $2::jsonb, $3::jsonb) r", [d9, JSON.stringify({ doc_no: "QT-RB" }), JSON.stringify(ITEMS)]))[0].r;
record("B4 2B import works after rollback", !!r9.quotation_id);
await as(db2, "postgres");
await db2.exec(MIGRATION);
record("B5 migration applies again after rollback", true);

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok ? "" : `  -> ${r.detail}`}`);
}
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
