// Concurrency tests — Documents Phase 2C (supplier prices, reader results). Real Postgres with two sessions at once,
// so LOCAL Supabase stack only (same harness as documents_phase2b/concurrency.mjs).
//
//   npx supabase start && node scripts/local-test/setup-local-db.mjs
//   node supabase/tests/documents_phase2c/concurrency.mjs
//
// Re-runnable without a reset: every run makes its own project and uses fresh request ids, so earlier runs never
// collide. Each run leaves its fake rows behind (a project named "งานทดสอบ concurrency 2C <run>", storage rows without files).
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
const last = (r) => r.out.split("\n").filter((l) => l.startsWith("{")).pop();

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });

// --- fixtures (local DB only): a project with two supplier CSVs and one PDF ---
const RUN = Date.now().toString(36);
const PROJECT = sql(`insert into projects_mf (customer_id, name)
  select id, 'งานทดสอบ concurrency 2C ${RUN}' from customers_mf where name like 'ลูกค้าทดสอบ%' order by name limit 1 returning id;`);
const SHA = (c) => c.repeat(64);
sql(`insert into storage.objects (bucket_id, name, metadata) values
  ('project-docs', '${PROJECT}/${SHA("e")}.csv', '{"size": 100}'),
  ('project-docs', '${PROJECT}/${SHA("f")}.csv', '{"size": 100}'),
  ('project-docs', '${PROJECT}/${SHA("9")}.pdf', '{"size": 100}');`);
const reg = (name, mime, c) =>
  JSON.parse(sql(asAdmin(`select register_project_document('${PROJECT}', '${name}', '${mime}', 100, '${SHA(c)}', 'supplier_quote');`)).split("\n").pop()).id;
const DOC1 = reg("sup-1.csv", "text/csv", "e");
const DOC2 = reg("sup-2.csv", "text/csv", "f");
const PDF = reg("sup.pdf", "application/pdf", "9");
const ITEMS = JSON.stringify([{ description: "Desk frame", quantity: "10", unit_price: "120.50", discount_amount: "0" }]);
const header = (no) => JSON.stringify({ supplier_name: "Concurrency Supplier", doc_no: no, currency: "USD", vat_mode: "none" });
const supplierCall = (doc, no, rid, ext) =>
  `select import_supplier_quote_from_document('${doc}', '${header(no)}'::jsonb, '${ITEMS}'::jsonb, '{}'::jsonb, '[]'::jsonb,
     '{"total":"1205.00"}'::jsonb, ${rid ? `'${rid}'` : "null"}, ${ext ? `'${ext}'` : "null"})::text;`;
const quotes = () => Number(sql(`select count(*) from supplier_quotes_mf where project_id = '${PROJECT}';`));

// S1: the same request id twice at once -> one supplier quote, the second call gets it back
{
  const rid = crypto.randomUUID();
  const a = session(asAdmin(supplierCall(DOC1, "PI-CC-1", rid), 2));
  await sleep(400);
  const b = session(asAdmin(supplierCall(DOC1, "PI-CC-1", rid)));
  const [ra, rb] = await Promise.all([a, b]);
  const ja = JSON.parse(last(ra) ?? "{}");
  const jb = JSON.parse(last(rb) ?? "{}");
  record("S1 same request id twice at once: one supplier quote, second call returns it (repeated)",
    ra.ok && rb.ok && quotes() === 1 && jb.repeated === true && jb.supplier_quote_id === ja.supplier_quote_id, `${ra.err} ${rb.err} ${quotes()}`);
}

// S2: the same supplier number from two different files at once -> exactly one, the other refused clearly
{
  const before = quotes();
  const a = session(asAdmin(supplierCall(DOC1, "PI-CC-2"), 2));
  await sleep(400);
  const b = session(asAdmin(supplierCall(DOC2, "PI-CC-2")));
  const [ra, rb] = await Promise.all([a, b]);
  const oneFailed = [ra, rb].filter((r) => !r.ok);
  record("S2 same supplier number twice at once: one saved, the other refused with the duplicate message",
    quotes() === before + 1 && oneFailed.length === 1 && /มีราคาจาก Concurrency Supplier เลขที่ PI-CC-2 แล้ว/.test(oneFailed[0].err), `${ra.err} | ${rb.err}`);
}

// S3: one reader result applied twice at once (different requests) -> used once, the other told it is used
{
  const ext = JSON.parse(
    last({ out: sql(asAdmin(`select save_ai_extraction('${PDF}', 'mock', '{"mock":true,"header":{},"items":[],"totals":{}}'::jsonb, null)::text;`)) }),
  ).extraction_id;
  const before = quotes();
  const a = session(asAdmin(supplierCall(PDF, "PI-CC-3", crypto.randomUUID(), ext), 2));
  await sleep(400);
  const b = session(asAdmin(supplierCall(PDF, "PI-CC-4", crypto.randomUUID(), ext)));
  const [ra, rb] = await Promise.all([a, b]);
  const st = sql(`select status || ' ' || (supplier_quote_id is not null) from document_extractions_mf where id = '${ext}';`);
  record("S3 one reader result applied twice at once: applied once, the second refused (already used)",
    ra.ok && !rb.ok && /ถูกใช้ไปแล้ว/.test(rb.err) && quotes() === before + 1 && st === "applied true", `${ra.err} | ${rb.err} | ${st}`);
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok ? "" : `  -> ${r.detail}`}`);
}
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
