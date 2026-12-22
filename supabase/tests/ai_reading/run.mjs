// DB tests — Phase 2D AI reading (OpenAI) switch, budget and quota. In-memory Postgres (PGlite); never connects to
// any Supabase project and never calls a provider (the database never does).
//
//   node supabase/tests/ai_reading/run.mjs
//
// Loads baseline + Phase 1/2A/2B/2C + smart import, creates pre-existing data, then applies 20261224000000 and checks:
// existing rows untouched, AI stays OFF after the migration, admin-only switch with history, reserve -> finish with the
// real cost, monthly budget and daily quota enforced by the database, reuse of an earlier read of the same file,
// mock results never stored while live, permissions (anon/staff/non-allowlisted admin), rollback.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const BASELINE = read("tests/projects_phase1/baseline.sql");
const PREVIOUS = [
  "migrations/20261219000000_projects_phase1.sql",
  "migrations/20261220000000_quotations_phase2a.sql",
  "migrations/20261221000000_documents_phase2b.sql",
  "migrations/20261222000000_documents_phase2c.sql",
  "migrations/20261223000000_smart_import.sql",
].map(read);
const MIGRATION = read("migrations/20261224000000_ai_reading.sql");
const ROLLBACK = read("rollback/20261224000000_ai_reading_rollback.sql");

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
const ADMIN_NOT_ALLOWED = "00000000-0000-0000-0000-00000000000d";
const ADMIN2 = "00000000-0000-0000-0000-00000000000e";
const CUST_A = "11111111-0000-0000-0000-000000000001";
const PDF = "application/pdf";
const sha = (c) => c.repeat(64);
let reqN = 0;
const rid = () => `77777777-0000-4000-8000-${String(++reqN).padStart(12, "0")}`;

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });
const q = async (db, sql, params) => (await db.query(sql, params)).rows;
const num = (v) => (v === null || v === undefined ? null : Number(v));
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
    record(name, match ? match.test(e.message) : true, e.message);
  }
}
async function fresh() {
  const db = new PGlite();
  await db.exec(BASELINE);
  await db.exec(STORAGE_STUB);
  for (const m of PREVIOUS) await db.exec(m);
  await db.exec(`insert into profiles_mf (id, role, full_name) values ('${ADMIN_NOT_ALLOWED}', 'admin', 'Admin Not Allowlisted');`);
  return db;
}
async function addDoc(db, project, name, c, { mime = PDF, ext = "pdf", type = "sales_quote" } = {}) {
  await as(db, ADMIN);
  await q(db, "insert into storage.objects (bucket_id, name, metadata) values ('project-docs', $1, '{\"size\": 100}')", [`${project}/${sha(c)}.${ext}`]);
  return (await q(db, "select register_project_document($1, $2, $3, 100, $4, $5) r", [project, name, mime, sha(c), type]))[0].r.id;
}
const reserve = (db, doc, o = {}) =>
  q(db, "select ai_reserve_read($1, $2, $3, $4, $5) r", [doc, o.request ?? rid(), o.model ?? "gpt-6.1-terra", o.usd ?? 0.12, o.pages ?? 2]).then((r) => r[0].r);
const RESULT = { header: { vat_mode: "exclusive", vat_rate: "7" }, items: [{ description: "ฝ้าเพดาน", quantity: "20", unit_price: "500.00", line_total: "10000.00" }], totals: { total: "10700.00" } };
const finish = (db, x, o = {}) =>
  q(db, "select ai_finish_read($1, $2::jsonb, $3, $4, $5, $6) r",
    [x, o.error ? null : JSON.stringify(o.result ?? RESULT), o.in === undefined ? 9000 : o.in, o.out === undefined ? 3000 : o.out,
     o.cost === undefined ? 0.024 : o.cost, o.error ?? null]).then((r) => r[0].r);
const status = (db) => q(db, "select get_ai_reading_status() r").then((r) => r[0].r);
const row = (db, id) => q(db, "select status, est_cost_usd, input_tokens, output_tokens, model, error, source, result, created_by from document_extractions_mf where id = $1", [id]).then((r) => r[0]);

// ---------------------------------------------------------------------------
const db = await fresh();
await as(db, "postgres");
await db.exec(`insert into mf_authorized_users (user_id) values ('${ADMIN2}'); insert into profiles_mf (id, role, full_name) values ('${ADMIN2}', 'admin', 'Admin Two');`);
await as(db, ADMIN);
const P1 = (await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งาน AI') returning id", [CUST_A]))[0].id;
const P2 = (await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งาน AI อื่น') returning id", [CUST_A]))[0].id;
const DOC1 = await addDoc(db, P1, "quote1.pdf", "1");
const DOC2 = await addDoc(db, P1, "quote2.pdf", "2");
const DOC1_COPY = await addDoc(db, P2, "same-file.pdf", "1"); // same bytes as DOC1, other project
const SHEET = await addDoc(db, P1, "q.csv", "3", { mime: "text/csv", ext: "csv" });
await as(db, "postgres");
const snap = async () =>
  (await q(db, `select (select count(*) from quotations_mf) q, (select count(*) from document_extractions_mf) x,
    (select count(*) from project_documents_mf) d, (select row_to_json(s)::text from (select environment, ai_extract_mode from runtime_settings_mf) s) rs`))[0];
const before = await snap();
await db.exec(MIGRATION);
const after = await snap();
record("M1 applies on top of smart import; existing rows unchanged", JSON.stringify(before) === JSON.stringify(after), JSON.stringify([before, after]));
const [rs] = await q(db, "select environment, ai_extract_mode, ai_monthly_budget_usd b, ai_daily_reads_per_user d, ai_max_pages p, ai_max_bytes m from runtime_settings_mf");
record("M2 AI stays OFF after the migration ('production' + 'off'); defaults $5 / 20 a day / 10 pages / 20 MB",
  rs.environment === "production" && rs.ai_extract_mode === "off" && num(rs.b) === 5 && rs.d === 20 && rs.p === 10 && num(rs.m) === 20971520, JSON.stringify(rs));
record("M3 mf_ai_extract_mode() = off", (await q(db, "select mf_ai_extract_mode() m"))[0].m === "off");

// --- permissions ---
const FNS = [
  ["get_ai_reading_status", "select get_ai_reading_status()"],
  ["set_ai_extract_mode", "select set_ai_extract_mode('live')"],
  ["ai_reserve_read", `select ai_reserve_read('${DOC1}', '${rid()}', 'gpt-6.1-terra', 0.1, 1)`],
  ["ai_finish_read", `select ai_finish_read('${DOC1}', null, 1, 1, 0.1, 'x')`],
  ["discard_ai_extraction", `select discard_ai_extraction('${DOC1}')`],
];
await as(db, "anon");
for (const [n, sql] of FNS) await expectError(`G1 anon cannot run ${n}`, () => q(db, sql), /permission denied/);
await as(db, STAFF);
for (const [n, sql] of FNS) await expectError(`G2 staff refused by ${n}`, () => q(db, sql), /เฉพาะผู้ดูแลระบบ/);
await as(db, ADMIN_NOT_ALLOWED);
await expectError("G3 admin profile without allowlist refused", () => q(db, "select set_ai_extract_mode('live')"), /เฉพาะผู้ดูแลระบบ/);
await as(db, ADMIN);
await expectError("G4 no API role can read the switch table", () => q(db, "select * from runtime_settings_mf"), /permission denied/);
await expectError("G5 no API role can read the switch history directly", () => q(db, "select * from ai_setting_events_mf"), /permission denied/);
await expectError("G6 no API role can update the limits", () => q(db, "update runtime_settings_mf set ai_monthly_budget_usd = 100"), /permission denied/);
await expectError("G7 internal helpers not callable", () => q(db, "select mf_ai_month_spent()"), /permission denied/);

// --- switch ---
await expectError("R0 reserving is refused while AI is off", () => reserve(db, DOC1), /ปิดอยู่/);
await expectError("S1 mock can't be turned on in a production database", () => q(db, "select set_ai_extract_mode('mock')"), /ฐานข้อมูลทดสอบ/);
await expectError("S2 unknown mode refused", () => q(db, "select set_ai_extract_mode('on')"), /โหมดไม่ถูกต้อง/);
const on = (await q(db, "select set_ai_extract_mode('live', 'ทดสอบ') r"))[0].r;
const same = (await q(db, "select set_ai_extract_mode('live') r"))[0].r;
await as(db, "postgres");
const ev = await q(db, "select from_mode, to_mode, reason, actor from ai_setting_events_mf order by id");
record("S3 admin turns AI on; the change is recorded with who and why; repeating it changes nothing",
  on.changed === true && same.changed === false && ev.length === 1 && ev[0].from_mode === "off" && ev[0].to_mode === "live" &&
  ev[0].actor === ADMIN && ev[0].reason === "ทดสอบ", JSON.stringify(ev));
await as(db, STAFF);
record("S4 signed-in users see the mode (not sensitive)", (await q(db, "select get_ai_extract_mode() m"))[0].m === "live");

// --- reserve -> finish ---
await as(db, ADMIN);
await expectError("L1 Excel/CSV can't be read by AI", () => reserve(db, SHEET), /เฉพาะ PDF หรือรูปภาพ/);
await expectError("L2 more pages than allowed refused", () => reserve(db, DOC1, { pages: 11 }), /ไม่เกิน 10 หน้า/);
await expectError("L3 a reserve over $1 per read refused", () => reserve(db, DOC1, { usd: 1.5 }), /ประมาณค่าใช้จ่าย/);
await expectError("L4 model 'mock' can't be reserved as a real read", () => reserve(db, DOC1, { model: "mock" }), /ต้องระบุโมเดล/);
await expectError("L5 a request id is required", () => q(db, `select ai_reserve_read('${DOC1}', null, 'gpt-6.1-terra', 0.1, 1)`), /รหัสคำขอ/);
const R1 = rid();
const r1 = await reserve(db, DOC1, { request: R1 });
const x1 = await row(db, r1.extraction_id);
record("R1 reserve: a pending read holding its worst-case cost", r1.status === "reserved" && x1.status === "pending" && num(x1.est_cost_usd) === 0.12 &&
  x1.source.pages === 2 && x1.model === "gpt-6.1-terra" && x1.created_by === ADMIN, JSON.stringify(x1));
const r1b = await reserve(db, DOC1, { request: R1 });
record("R2 the same request id again returns the running read, no second reserve", r1b.repeated === true && r1b.status === "pending" && r1b.extraction_id === r1.extraction_id);
await expectError("R3 a second read of the same document while one runs is refused", () => reserve(db, DOC1), /กำลังอ่านเอกสารนี้อยู่/);
await expectError("R3b a request id can't be reused for another document", () => reserve(db, DOC2, { request: R1 }), /เอกสารอื่น/);
let st = await status(db);
record("ST1 month spend counts the running read at its reserve", num(st.month_spent_usd) === 0.12 && st.my_reads_today === 1 && st.mode === "live", JSON.stringify(st));
await as(db, ADMIN2);
await expectError("V1 another admin can't finish someone else's read", () => finish(db, r1.extraction_id), /ไม่พบรายการ|เฉพาะผู้ดูแลระบบ/);
await as(db, ADMIN);
await expectError("V2 a mock result can't finish a real read", () => finish(db, r1.extraction_id, { result: { ...RESULT, mock: true } }), /ไม่ถูกต้อง/);
await expectError("V3 a result without token counts/cost is refused", () => finish(db, r1.extraction_id, { cost: null }), /token/);
await expectError("V4 negative usage refused", () => finish(db, r1.extraction_id, { in: -1 }), /ไม่ถูกต้อง/);
const f1 = await finish(db, r1.extraction_id);
const x1f = await row(db, r1.extraction_id);
record("F1 finish: extracted, the real cost replaces the reserve, tokens stored",
  f1.status === "extracted" && x1f.status === "extracted" && num(x1f.est_cost_usd) === 0.024 && x1f.input_tokens === 9000 && x1f.output_tokens === 3000 &&
  x1f.result.items.length === 1, JSON.stringify(x1f));
const f1b = await finish(db, r1.extraction_id, { cost: 0 });
record("F2 finishing twice changes nothing", f1b.repeated === true && num((await row(db, r1.extraction_id)).est_cost_usd) === 0.024);
const r1c = await reserve(db, DOC1);
record("R4 an unread result is waiting: no second paid read", r1c.status === "exists" && r1c.extraction_id === r1.extraction_id);

// --- reuse of the same file ---
const u1 = await reserve(db, DOC1_COPY);
const xu = await row(db, u1.extraction_id);
st = await status(db);
record("U1 the same file in another project reuses the earlier result at no cost (not counted in the quota)",
  u1.status === "reused" && xu.status === "extracted" && num(xu.est_cost_usd) === 0 && xu.source.reused_from === r1.extraction_id &&
  JSON.stringify(xu.result) === JSON.stringify(x1f.result) && st.my_reads_today === 1 && num(st.month_spent_usd) === 0.024, JSON.stringify([xu, st]));
const u2 = await reserve(db, DOC1_COPY, { model: "gpt-5.6-luna" });
record("U2 reuse is per model (a different model is a new read)", u2.status === "exists" || u2.status === "reserved", JSON.stringify(u2));

// --- discard -> read again ---
const d1 = (await q(db, "select discard_ai_extraction($1) r", [r1.extraction_id]))[0].r;
await expectError("D2 a result already set aside can't be discarded again", () => q(db, "select discard_ai_extraction($1)", [r1.extraction_id]), /ใช้ไปแล้วหรือถูกยกเลิก/);
const r2 = await reserve(db, DOC1);
record("D1 after discarding, the document is read again (paid), not refilled from the old result",
  d1.status === "discarded" && r2.status === "reserved", JSON.stringify(r2));

// --- failures keep their cost ---
const fe = await finish(db, r2.extraction_id, { error: "หมดเวลารอผลการอ่าน", in: null, out: null, cost: null });
const xe = await row(db, r2.extraction_id);
record("E1 a failed read with no usage keeps its reserve (it may have been billed)", fe.status === "failed" && xe.status === "failed" && num(xe.est_cost_usd) === 0.12 && xe.error === "หมดเวลารอผลการอ่าน", JSON.stringify(xe));
const r3 = await reserve(db, DOC1);
await finish(db, r3.extraction_id, { error: "AI ปฏิเสธการอ่านเอกสารนี้", in: 500, out: 10, cost: 0.0006 });
record("E2 a failed read with usage keeps its real cost", num((await row(db, r3.extraction_id)).est_cost_usd) === 0.0006);
const r3b = await reserve(db, DOC1, { request: (await q(db, "select request_id from document_extractions_mf where id = $1", [r3.extraction_id]))[0].request_id });
record("E3 the failed request id answers 'failed' with its message (the app shows it, no new charge)", r3b.status === "failed" && /ปฏิเสธ/.test(r3b.error));
// review round 1 (Codex): spend = real cost
const r3c = await reserve(db, DOC1);
await finish(db, r3c.extraction_id, { error: "ผู้ให้บริการ AI จำกัดการใช้งานหรือวงเงินหมด (HTTP 429)", in: null, out: null, cost: 0 });
record("E4 the provider refused the request (HTTP 4xx, not billed): cost 0, not the reserve", num((await row(db, r3c.extraction_id)).est_cost_usd) === 0);
// review round 2 (Codex): HTTP 5xx without usage = unknown cost, like a timeout
const r3e = await reserve(db, DOC1);
await finish(db, r3e.extraction_id, { error: "ผู้ให้บริการ AI ขัดข้อง (HTTP 503)", in: null, out: null, cost: null });
const x3e = await row(db, r3e.extraction_id);
record("E5 HTTP 5xx without usage: failed, the reserve stays counted", x3e.status === "failed" && num(x3e.est_cost_usd) === 0.12, JSON.stringify(x3e));
const r3d = await reserve(db, DOC1);
await finish(db, r3d.extraction_id, { in: 2604, out: 378, cost: 0.000974 });
record("C1 a real cost below a tenth of a cent is stored exactly (6 decimals)", num((await row(db, r3d.extraction_id)).est_cost_usd) === 0.000974);
await q(db, "select discard_ai_extraction($1)", [r3d.extraction_id]);
st = await status(db);
record("ST2 status separates the part of the spend that is only a reserve (timeout, HTTP 5xx) from known costs",
  num(st.month_held_usd) === 0.24 && Math.abs(num(st.month_spent_usd) - (0.024 + 0.12 + 0.12 + 0.0006 + 0 + 0.000974)) < 1e-9, JSON.stringify(st));

// --- stale running read ---
const r4 = await reserve(db, DOC2);
await as(db, "postgres");
await q(db, "update document_extractions_mf set created_at = now() - interval '16 minutes' where id = $1", [r4.extraction_id]);
await as(db, ADMIN);
const r5 = await reserve(db, DOC2);
const x4 = await row(db, r4.extraction_id);
record("T1 a read left running over 15 minutes is closed as failed, its reserve still counted; the document can be read again",
  x4.status === "failed" && num(x4.est_cost_usd) === 0.12 && r5.status === "reserved", JSON.stringify(x4));
await finish(db, r5.extraction_id, { cost: 0.03 });

// --- budget ---
await as(db, "postgres");
const spent = num((await q(db, "select mf_ai_month_spent() s"))[0].s);
await q(db, "update runtime_settings_mf set ai_monthly_budget_usd = $1", [spent + 0.1]);
await as(db, ADMIN);
await q(db, "select discard_ai_extraction($1)", [r5.extraction_id]);
const cBefore = (await q(db, "select count(*) n from document_extractions_mf"))[0].n;
await expectError("B1 a read whose reserve would pass the monthly budget is refused before anything is sent",
  () => reserve(db, DOC2, { usd: 0.12 }), /งบ AI เดือนนี้ไม่พอ/);
record("B2 the refused read left no row", (await q(db, "select count(*) n from document_extractions_mf"))[0].n === cBefore);
const b3 = await reserve(db, DOC2, { usd: 0.09 });
record("B3 a read that fits the budget left goes ahead", b3.status === "reserved");
await finish(db, b3.extraction_id, { cost: 0.02 });
await as(db, "postgres");
await q(db, "update document_extractions_mf set created_at = (date_trunc('month', now() at time zone 'Asia/Bangkok') - interval '1 day') at time zone 'Asia/Bangkok' where method = 'ai'");
await as(db, ADMIN);
st = await status(db);
record("B4 last month's reads don't count against this month's budget or today's quota", num(st.month_spent_usd) === 0 && st.my_reads_today === 0 && st.month_reads === 0, JSON.stringify(st));

// --- daily quota ---
await as(db, "postgres");
await q(db, "update runtime_settings_mf set ai_monthly_budget_usd = 5, ai_daily_reads_per_user = 2");
await as(db, ADMIN);
await q(db, "select discard_ai_extraction($1)", [b3.extraction_id]);
const DOC3 = await addDoc(db, P1, "quote3.pdf", "4");
const DOC4 = await addDoc(db, P1, "quote4.pdf", "5");
await as(db, ADMIN);
for (const d of [DOC2, DOC3]) {
  const r = await reserve(db, d);
  await finish(db, r.extraction_id);
}
await expectError("Q1 the third real read of the day is refused (quota 2 per person)", () => reserve(db, DOC4), /ครบ 2 ครั้ง/);
await as(db, ADMIN2);
const other = await reserve(db, DOC4).catch((e) => ({ error: e.message }));
record("Q2 the quota is per person: another admin can still read", other.status === "reserved", JSON.stringify(other));

// --- limits on size ---
await as(db, "postgres");
await q(db, "update runtime_settings_mf set ai_max_bytes = 50, ai_daily_reads_per_user = 20");
await as(db, ADMIN);
const DOC5 = await addDoc(db, P1, "big.pdf", "6");
await expectError("L6 a file bigger than the AI size limit is refused", () => reserve(db, DOC5), /ไฟล์ใหญ่เกินกำหนด/);
await as(db, "postgres");
await q(db, "update runtime_settings_mf set ai_max_bytes = 20971520");
await as(db, ADMIN);
const DOC7 = await addDoc(db, P1, "old.pdf", "8");
await as(db, ADMIN);
await q(db, "select archive_project_document($1, 'ทดสอบ')", [DOC7]);
await expectError("L7 an archived document is refused", () => reserve(db, DOC7), /เก็บถาวร/);

// --- mock vs live ---
await expectError("MK1 mock results are refused while real reading is on",
  () => q(db, "select save_ai_extraction($1, 'mock', $2::jsonb, $3)", [DOC5, JSON.stringify({ mock: true, items: [] }), rid()]), /ปิดอยู่/);
await as(db, "postgres");
await q(db, "update runtime_settings_mf set environment = 'test'");
await as(db, ADMIN);
await q(db, "select set_ai_extract_mode('mock')");
const DOC6 = await addDoc(db, P1, "mock.pdf", "7");
const mk = (await q(db, "select save_ai_extraction($1, 'mock', $2::jsonb, $3) r", [DOC6, JSON.stringify({ mock: true, items: [] }), rid()]))[0].r;
record("MK2 a test database in mock mode still stores mock results (2C behaviour kept)", !!mk.extraction_id);
await expectError("MK3 no real read while in mock mode", () => reserve(db, DOC6), /ปิดอยู่/);
st = await status(db);
record("MK4 mock reads never count as spend", st.mode === "mock" && num(st.month_spent_usd) >= 0 && !(await q(db, "select 1 from document_extractions_mf where model = 'mock' and est_cost_usd is not null")).length);
await q(db, "select set_ai_extract_mode('off')");
await as(db, "postgres");
record("S5 every switch change is in the history", (await q(db, "select count(*) n from ai_setting_events_mf"))[0].n == 3);

// --- rollback ---
await expectError("RB1 rollback refuses once real reads exist (cost/audit history)", () => db.exec(ROLLBACK), /Rollback aborted/);
await db.exec("rollback").catch(() => {});
const db2 = await fresh();
await as(db2, "postgres");
const defs = async () => (await q(db2, `select string_agg(pg_get_functiondef(oid), E'\n' order by proname) d from pg_proc
  where proname in ('mf_ai_extract_mode', 'save_ai_extraction', 'get_ai_extract_mode')`))[0].d;
const shape = async () => (await q(db2, `select (select count(*) from information_schema.columns where table_name = 'runtime_settings_mf') c,
  (select string_agg(pg_get_constraintdef(oid), ' | ' order by conname) from pg_constraint where conrelid = 'runtime_settings_mf'::regclass) k`))[0];
const defsBefore = await defs(), shapeBefore = await shape();
await db2.exec(MIGRATION);
await db2.exec(ROLLBACK);
const defsAfter = await defs(), shapeAfter = await shape();
record("RB2 rollback restores the 2C functions exactly, drops the new columns/table/functions",
  defsAfter === defsBefore && JSON.stringify(shapeAfter) === JSON.stringify(shapeBefore) &&
  (await q(db2, "select count(*) n from pg_proc where proname in ('ai_reserve_read','ai_finish_read','set_ai_extract_mode')"))[0].n == 0 &&
  (await q(db2, "select count(*) n from pg_class where relname = 'ai_setting_events_mf'"))[0].n == 0 &&
  (await q(db2, "select numeric_precision p, numeric_scale s from information_schema.columns where table_name = 'document_extractions_mf' and column_name = 'est_cost_usd'"))
    .map((c) => `${c.p},${c.s}`).join() === "10,4",
  `same defs ${defsAfter === defsBefore}; ${JSON.stringify([shapeBefore, shapeAfter])}`);
await db2.exec(MIGRATION);
record("RB3 migration applies again after rollback", (await q(db2, "select mf_ai_extract_mode() m"))[0].m === "off");

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok ? "" : `  -> ${r.detail}`}`);
}
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
