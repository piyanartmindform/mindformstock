// Concurrency tests — Documents Phase 2B (PR #7 review). Needs real Postgres with two sessions at once, so it runs
// against the LOCAL Supabase stack only (the PGlite tests in run.mjs have a single connection).
//
//   npx supabase start && node scripts/local-test/setup-local-db.mjs
//   node supabase/tests/documents_phase2b/concurrency.mjs
//
// Each scenario starts two psql sessions inside the local DB container, signed in as the fake local admin. Session A
// holds its transaction open for a moment after its call, so session B really runs while A is in progress.
// It leaves fake rows behind (storage rows without files): run setup-local-db.mjs again before the e2e tests.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { LOCAL_PROJECT_ID, localStatus } from "../../../scripts/local-test/lib.mjs";

const status = localStatus(); // throws unless the local stack is up and local
const projectId = readFileSync("supabase/config.jsonc", "utf8").match(/^\s*"project_id":\s*"([^"]+)"/m)?.[1];
if (projectId !== LOCAL_PROJECT_ID) throw new Error(`supabase/config.jsonc project_id is "${projectId}", expected "${LOCAL_PROJECT_ID}"`);
const DB = `supabase_db_${LOCAL_PROJECT_ID}`;
const dbPort = new URL(status.DB_URL.replace(/^postgres(ql)?:/, "http:")).port;
const published = spawnSync("docker", ["port", DB, "5432/tcp"], { encoding: "utf8" }).stdout.trim().split(/\r?\n/);
if (!published.includes(`127.0.0.1:${dbPort}`) && !published.includes(`0.0.0.0:${dbPort}`)) throw new Error(`${DB} is not the local DB - refusing`);

const psqlArgs = ["exec", "-i", DB, "psql", "-X", "-q", "-A", "-t", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"];
const sql = (text) => {
  const r = spawnSync("docker", psqlArgs, { input: text, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
// one session in the background; resolves with its output, error text and how long it took
const session = (text) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn("docker", psqlArgs);
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ ok: code === 0, out: out.trim(), err: err.trim(), ms: Date.now() - t0 }));
    p.stdin.end(text);
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ADMIN = sql("select id from auth.users where email = 'admin@mindform.test'");
if (!/^[0-9a-f-]{36}$/.test(ADMIN)) throw new Error("fake local admin not found - run setup-local-db.mjs");
const asAdmin = (body, holdSeconds = 0) => `begin;
select set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
set local role authenticated;
${body}
${holdSeconds ? `select pg_sleep(${holdSeconds}) is null;` : ""}
commit;`;

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });

// --- fixtures: a fake project, a CSV document and a confirmed quotation set (local DB only) ---
// Re-runnable without a reset: own project, own document numbers (unique across projects) and fresh request ids.
const RUN = Date.now().toString(36);
const PROJECT = sql(`insert into projects_mf (customer_id, name)
  select id, 'งานทดสอบ concurrency ${RUN}' from customers_mf where name like 'ลูกค้าทดสอบ%' order by name limit 1 returning id;`);
const SHA = (c) => c.repeat(64);
sql(`insert into storage.objects (bucket_id, name, metadata) values
  ('project-docs', '${PROJECT}/${SHA("c")}.csv', '{"size": 100}'),
  ('project-docs', '${PROJECT}/${SHA("d")}.csv', '{"size": 100}');`);
const DOC = JSON.parse(sql(asAdmin(`select register_project_document('${PROJECT}', 'items.csv', 'text/csv', 100, '${SHA("c")}');`)).split("\n").pop()).id;
const ITEMS = JSON.stringify([{ description: "โต๊ะทดสอบ", quantity: "2", unit_price: "5000.00", discount_amount: "0.00" }]);
const header = (no) => JSON.stringify({ doc_no: no, vat_mode: "exclusive", vat_rate: "7", discount_amount: "0" });
const importCall = (base, series, no, rid) =>
  `select import_quotation_from_document('${DOC}', ${base ? `'${base}'` : "null"}, ${series ? `'${series}'` : "null"},
     '${header(no)}'::jsonb, '${ITEMS}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{"total":"10700.00"}'::jsonb, ${rid ? `'${rid}'` : "null"})::text;`;
const count = (where = "") =>
  Number(sql(`select count(*) from document_extractions_mf x join quotations_mf q on q.id = x.quotation_id where x.document_id = '${DOC}' ${where};`));
const last = (r) => r.out.split("\n").filter((l) => l.startsWith("{")).pop();

// C1: two different imports of the same document at the same moment -> both finish, one after the other, no deadlock
{
  const a = session(asAdmin(importCall(null, "พร้อมกัน A", `QT-CC-A-${RUN}`), 2));
  await sleep(400);
  const b = session(asAdmin(importCall(null, "พร้อมกัน B", `QT-CC-B-${RUN}`)));
  const [ra, rb] = await Promise.all([a, b]);
  record("C1 two imports of one document at once: both succeed, no deadlock", ra.ok && rb.ok, `${ra.err} ${rb.err}`);
  record("C1b the second waited for the first (document row locked during the import)", rb.ms >= 1500, `B took ${rb.ms} ms`);
  record("C1c two separate drafts and two extraction records", count() === 2, `count ${count()}`);
}

// C2: the same request sent twice at once (double submit / retry) -> exactly one draft
{
  const RID = crypto.randomUUID();
  const before = count();
  const a = session(asAdmin(importCall(null, "ส่งซ้ำ", `QT-CC-R-${RUN}`, RID), 2));
  await sleep(400);
  const b = session(asAdmin(importCall(null, "ส่งซ้ำ", `QT-CC-R-${RUN}`, RID)));
  const [ra, rb] = await Promise.all([a, b]);
  const ja = ra.ok ? JSON.parse(last(ra)) : {};
  const jb = rb.ok ? JSON.parse(last(rb)) : {};
  record("C2 same request id twice at once: one draft, the second call gets it back (repeated)",
    ra.ok && rb.ok && jb.repeated === true && jb.quotation_id === ja.quotation_id && count() === before + 1,
    `${JSON.stringify(ja)} ${JSON.stringify(jb)} ${ra.err} ${rb.err}`);
}

// C3: two imports as a new revision of the same set at once -> one draft revision; the other is refused cleanly
{
  const base = JSON.parse(last({ out: sql(asAdmin(importCall(null, "ชุดฐาน", `QT-CC-BASE-${RUN}`))) })).quotation_id;
  sql(asAdmin(`select confirm_quotation('${base}');`));
  const before = Number(sql(`select count(*) from quotations_mf where series_id = (select series_id from quotations_mf where id = '${base}');`));
  const a = session(asAdmin(importCall(base, null, ""), 2));
  await sleep(400);
  const b = session(asAdmin(importCall(base, null, "")));
  const [ra, rb] = await Promise.all([a, b]);
  const after = Number(sql(`select count(*) from quotations_mf where series_id = (select series_id from quotations_mf where id = '${base}');`));
  record("C3 two revision imports at once: exactly one new draft, the other refused with the 2A message",
    ra.ok !== rb.ok && /มีฉบับร่าง/.test(ra.err + rb.err) && after === before + 1, `${ra.err} | ${rb.err} | ${before}->${after}`);
}

// C4: the same file registered from two tabs at once -> one record, the other gets a clear message
{
  const reg = `select register_project_document('${PROJECT}', 'same.csv', 'text/csv', 100, '${SHA("d")}')::text;`;
  const a = session(asAdmin(reg, 2));
  await sleep(400);
  const b = session(asAdmin(reg));
  const [ra, rb] = await Promise.all([a, b]);
  const rows = Number(sql(`select count(*) from project_documents_mf where project_id = '${PROJECT}' and sha256 = '${SHA("d")}';`));
  record("C4 same file registered twice at once: one row, the other told it already exists",
    ra.ok && !rb.ok && /มีในโปรเจกต์แล้ว/.test(rb.err) && rows === 1, `${rb.err} rows=${rows}`);
}

// C5: the stored totals check survives (the reviewer can read it back later)
{
  const mism = sql(`select count(*) from document_extractions_mf where document_id = '${DOC}' and (result->'totals_check'->>'mismatch')::boolean = false
                    and (result->'totals_check'->'compared'->'total'->>'difference')::numeric = 0;`);
  record("C5 every import kept its totals comparison (10,700 = 10,700)", Number(mism) === count(), `${mism}/${count()}`);
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok ? "" : `  -> ${r.detail}`}`);
}
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
