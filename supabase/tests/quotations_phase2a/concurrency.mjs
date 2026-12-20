// Concurrency tests for Quotations Phase 2A, on the LOCAL Supabase stack (real Postgres, two sessions at once).
//
//   node scripts/local-test/setup-local-db.mjs        # once: local stack with Phase 1 + 2A and fake users
//   PG_URL=postgres://postgres:postgres@127.0.0.1:54322/postgres node supabase/tests/quotations_phase2a/concurrency.mjs
//
// Needs the `pg` package (not a repo dependency): run from a folder where `npm i pg` was done, or install it
// temporarily. Refuses any host other than localhost. Does NOT wipe anything: it acts as the seeded fake admin
// through the real RPCs (RLS + grants as in production), creates its own project for "ลูกค้าทดสอบ A", and deletes
// that project and its quotations at the end.
//
// Each case: session A starts an RPC inside an open transaction, session B calls a conflicting RPC, the test
// checks that B WAITS (row/advisory lock) instead of acting on stale data, then commits A and checks B's result
// and that the invariants hold (one confirmed and one draft per set, value counted once).
import pg from "pg";

const url = process.env.PG_URL;
if (!url) {
  console.error("usage: PG_URL=postgres://postgres:postgres@127.0.0.1:54322/postgres node concurrency.mjs");
  process.exit(2);
}
if (!["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname)) {
  console.error(`refusing to run against non-local host ${new URL(url).hostname}`);
  process.exit(2);
}

const ADMIN = "e2e00000-0000-4000-8000-00000000000a"; // seeded by scripts/local-test (allowlisted admin)
const ADMIN2 = ADMIN; // same account in two browser tabs is the realistic race; both sessions use it
const WAIT_MS = 600;
const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });

async function connect(uid) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  if (uid) {
    await c.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role: "authenticated" })]);
    await c.query("set role authenticated");
  }
  return c;
}
const rows = async (c, sql, params) => (await c.query(sql, params)).rows;
const one = async (c, sql, params) => (await rows(c, sql, params))[0];

function settleOrBlocked(p) {
  return Promise.race([p.then(() => "done", () => "error"), new Promise((r) => setTimeout(() => r("blocked"), WAIT_MS))]);
}
async function outcome(p) {
  try {
    return { ok: true, value: await p };
  } catch (e) {
    return { ok: false, msg: e.message };
  }
}

const sup = await connect(null); // postgres: fixtures lookup + cleanup only
const cust = await one(sup, "select id from customers_mf where name = 'ลูกค้าทดสอบ A'");
if (!cust) {
  console.error("seed customer ลูกค้าทดสอบ A not found: run scripts/local-test/setup-local-db.mjs first");
  process.exit(2);
}
const allow = await one(sup, "select count(*)::int n from mf_authorized_users where user_id = $1", [ADMIN]);
if (!allow.n) {
  console.error("fake admin not allowlisted: run scripts/local-test/setup-local-db.mjs first");
  process.exit(2);
}

const A = await connect(ADMIN);
const B = await connect(ADMIN2);
const tag = `CC-${Date.now()}`;
const { id: project } = await one(A, "insert into projects_mf (customer_id, name) values ($1, $2) returning id", [cust.id, `ทดสอบพร้อมกัน ${tag}`]);

const ITEM = (price) => JSON.stringify([{ description: "รายการ", quantity: 1, unit_price: price }]);
const newSet = (c, name, docNo, price) =>
  one(c, "select save_quotation_draft(null, $1, $2, $3::jsonb, $4::jsonb) r", [project, name, JSON.stringify({ doc_no: docNo, vat_mode: "exclusive", vat_rate: 7 }), ITEM(price)]).then((r) => r.r.id);
const call = (c, fn, ...args) => one(c, `select ${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) r`, args).then((r) => r.r);
const statuses = (seriesOf) =>
  rows(sup, "select revision_no, status from quotations_mf where series_id = (select series_id from quotations_mf where id = $1) order by revision_no", [seriesOf]);
const confirmedCount = async (seriesOf) => (await statuses(seriesOf)).filter((r) => r.status === "confirmed").length;

// Run A's step inside an open transaction, start B, check B waits, commit A, return B's outcome.
async function race(name, stepA, stepB) {
  await A.query("begin");
  const a = await outcome(stepA());
  if (!a.ok) {
    await A.query("rollback");
    record(`${name}: setup (A)`, false, a.msg);
    return null;
  }
  const pB = stepB();
  const state = await settleOrBlocked(pB);
  record(`${name}: B waits while A's transaction is open`, state === "blocked", `B was ${state}`);
  await A.query("commit");
  return outcome(pB);
}

try {
  // K1 the same draft confirmed twice at once (two tabs / double click from two devices)
  const s1 = await newSet(A, `ชุด1 ${tag}`, `${tag}-1`, 1000);
  let b = await race("K1 confirm the same draft twice", () => call(A, "confirm_quotation", s1), () => call(B, "confirm_quotation", s1));
  record("K1 second confirm rejected (already confirmed)", b && !b.ok && /สถานะ confirmed/.test(b.msg), b && (b.msg || "succeeded"));
  record("K1 exactly one confirmed revision", (await confirmedCount(s1)) === 1);

  // K2 two different revisions confirmed at once: new draft rev1 vs re-adopting superseded rev0
  const r1 = (await call(A, "create_quotation_revision", s1)).id;
  await call(A, "save_quotation_draft", r1, null, null, JSON.stringify({ doc_no: `${tag}-1`, vat_mode: "exclusive", vat_rate: 7 }), ITEM(3000));
  await call(A, "confirm_quotation", r1); // rev0 superseded, rev1 confirmed (value 3000)
  const r2 = (await call(A, "create_quotation_revision", r1)).id;
  await call(A, "save_quotation_draft", r2, null, null, JSON.stringify({ doc_no: `${tag}-1`, vat_mode: "exclusive", vat_rate: 7 }), ITEM(5000));
  b = await race("K2 confirm rev2 vs re-adopt rev0", () => call(A, "confirm_quotation", r2), () => call(B, "confirm_quotation", s1));
  const st2 = await statuses(s1);
  record("K2 both succeed one after the other; last one wins (rev0)", b && b.ok && st2.find((r) => r.revision_no === 0).status === "confirmed", JSON.stringify(st2));
  record("K2 exactly one confirmed revision; rev1 and rev2 superseded", st2.filter((r) => r.status === "confirmed").length === 1 && st2.filter((r) => r.status === "superseded").length === 2, JSON.stringify(st2));

  // K3 two "create revision" at once from the confirmed revision
  b = await race("K3 create revision twice", () => call(A, "create_quotation_revision", s1), () => call(B, "create_quotation_revision", s1));
  record("K3 second create rejected (set already has a draft)", b && !b.ok && /มีฉบับร่าง/.test(b.msg), b && (b.msg || "succeeded"));
  const st3 = await statuses(s1);
  record("K3 exactly one draft in the set", st3.filter((r) => r.status === "draft").length === 1, JSON.stringify(st3));

  // K4 void the confirmed revision while another tab confirms the draft
  const draft4 = (await one(sup, "select id from quotations_mf where series_id = (select series_id from quotations_mf where id = $1) and status = 'draft'", [s1])).id;
  b = await race("K4 confirm draft vs void the confirmed one", () => call(A, "confirm_quotation", draft4), () => call(B, "void_quotation", s1, "ทดสอบพร้อมกัน"));
  record("K4 void rejected: the revision it targeted was superseded meanwhile", b && !b.ok && /สถานะ superseded/.test(b.msg), b && (b.msg || "succeeded"));
  record("K4 still exactly one confirmed revision", (await confirmedCount(s1)) === 1);

  // K7 void the confirmed revision while another tab creates a revision from it
  const s7 = await newSet(A, `ชุด7 ${tag}`, `${tag}-7`, 700);
  await call(A, "confirm_quotation", s7);
  b = await race("K7 void vs create revision from it", () => call(A, "void_quotation", s7, "ทดสอบพร้อมกัน"), () => call(B, "create_quotation_revision", s7));
  record("K7 create revision rejected: status is re-read after the lock (now void)", b && !b.ok && /ยืนยันหรือถูกแทนที่เท่านั้น/.test(b.msg), b && (b.msg || "succeeded"));
  const st7 = await statuses(s7);
  record("K7 no draft copied from the void revision", st7.length === 1 && st7[0].status === "void", JSON.stringify(st7));

  // K5 two new sets with the same document number at once
  b = await race("K5 same new number in two sets", () => newSet(A, `ชุด5a ${tag}`, `${tag}-5`, 100), () => newSet(B, `ชุด5b ${tag}`, `${tag}-5`, 100));
  record("K5 second set rejected (number already used)", b && !b.ok && /ถูกใช้แล้ว/.test(b.msg), b && (b.msg || "succeeded"));
  const n5 = await one(sup, "select count(distinct series_id)::int n from quotations_mf where doc_no = $1", [`${tag}-5`]);
  record("K5 the number belongs to exactly one set", n5.n === 1, JSON.stringify(n5));

  // K6 value counted once per set
  const s6 = await newSet(A, `ชุด6 ${tag}`, `${tag}-6`, 2000);
  await call(A, "confirm_quotation", s6);
  const expect = await one(sup, "select coalesce(sum(subtotal),0)::numeric v from quotations_mf where project_id = $1 and status = 'confirmed'", [project]);
  const v = await one(A, "select value_before_vat, confirmed_sets from project_values_mf where project_id = $1", [project]);
  record("K6 project value = one confirmed revision per set", Number(v.value_before_vat) === Number(expect.v) && Number(v.confirmed_sets) === 2, JSON.stringify(v));
} finally {
  for (const c of [A, B]) await c.query("rollback").catch(() => {});
  await A.end();
  await B.end();
  // cleanup: only this run's project (local DB, superuser)
  await sup.query("begin");
  await sup.query("delete from quotation_events_mf where quotation_id in (select id from quotations_mf where project_id = $1)", [project]);
  await sup.query("delete from quotation_items_mf where quotation_id in (select id from quotations_mf where project_id = $1)", [project]);
  await sup.query("delete from quotations_mf where project_id = $1", [project]);
  await sup.query("delete from quotation_series_mf where project_id = $1", [project]);
  await sup.query("delete from projects_mf where id = $1", [project]);
  await sup.query("commit");
  const left = await one(sup, "select count(*)::int n from projects_mf where id = $1", [project]);
  record("cleanup: test project removed", left.n === 0);
  await sup.end();
}

let fail = 0;
for (const r of results) {
  if (!r.ok) fail++;
  console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok ? "" : `  -> ${r.detail}`}`);
}
console.log(`${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
