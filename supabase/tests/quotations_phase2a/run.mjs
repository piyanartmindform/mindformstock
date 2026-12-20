// DB tests — Quotations Phase 2A. In-memory Postgres (PGlite); never connects to any Supabase project.
//
//   node supabase/tests/quotations_phase2a/run.mjs
//
// Loads the Phase 1 test baseline + Phase 1 migration, then the Phase 2A migration (and its rollback).
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const BASELINE = readFileSync(new URL("tests/projects_phase1/baseline.sql", root), "utf8");
const PHASE1 = readFileSync(new URL("migrations/20261219000000_projects_phase1.sql", root), "utf8");
const MIGRATION = readFileSync(new URL("migrations/20261220000000_quotations_phase2a.sql", root), "utf8");
const ROLLBACK = readFileSync(new URL("rollback/20261220000000_quotations_phase2a_rollback.sql", root), "utf8");

const ADMIN = "00000000-0000-0000-0000-00000000000a";
const STAFF = "00000000-0000-0000-0000-00000000000b";
const OUTSIDER = "00000000-0000-0000-0000-00000000000c"; // signed in, not allowlisted
const ADMIN_NOT_ALLOWED = "00000000-0000-0000-0000-00000000000d"; // admin role but not allowlisted
const CUST_A = "11111111-0000-0000-0000-000000000001";
const CUST_B = "11111111-0000-0000-0000-000000000002";

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });

async function fresh() {
  const db = new PGlite();
  await db.exec(BASELINE);
  await db.exec(PHASE1);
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
const save = (db, id, project, series, header, items) =>
  q(db, "select save_quotation_draft($1, $2, $3, $4::jsonb, $5::jsonb) r", [id, project, series, JSON.stringify(header), JSON.stringify(items)]).then((r) => r[0].r.id);
const row = async (db, id) => (await q(db, "select * from quotations_mf where id = $1", [id]))[0];

const db = await fresh();
const before = await q(db, "select (select count(*) from projects_mf) p, (select count(*) from stock_out_mf) o, (select count(*) from customers_mf) c");
await db.exec(MIGRATION);
const after = await q(db, "select (select count(*) from projects_mf) p, (select count(*) from stock_out_mf) o, (select count(*) from customers_mf) c");
record("M1 migration applies on top of Phase 1; existing row counts unchanged", JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));

// fixtures: two projects for customer A, one for B
await as(db, ADMIN);
const [p1] = await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งานทดสอบ 1') returning id", [CUST_A]);
const [p2] = await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งานทดสอบ 2') returning id", [CUST_A]);
const P1 = p1.id, P2 = p2.id;

const ITEMS = [
  { item_code: "D-01", description: "โต๊ะทำงาน", group_name: "เฟอร์นิเจอร์", unit: "ตัว", quantity: 3, unit_price: 1000, discount_amount: 100 },
  { description: "ค่าติดตั้ง", quantity: 1, unit_price: 500 },
];

// --- totals: exclusive / inclusive / none ---
const qEx = await save(db, null, P1, "งานหลัก", { doc_no: "QT-001", vat_mode: "exclusive", vat_rate: 7, discount_amount: 400 }, ITEMS);
let r = await row(db, qEx);
// gross = 2900 + 500 = 3400; after doc discount 3000; vat 210; total 3210
record("T1 exclusive VAT: subtotal 3000 / vat 210 / total 3210 (line + document discounts)",
  num(r.gross_amount) === 3400 && num(r.subtotal) === 3000 && num(r.vat_amount) === 210 && num(r.total) === 3210 && r.revision_no === 0 && r.status === "draft",
  JSON.stringify({ g: r.gross_amount, s: r.subtotal, v: r.vat_amount, t: r.total }));
const lines = await q(db, "select line_no, line_total, item_code from quotation_items_mf where quotation_id = $1 order by line_no", [qEx]);
record("T2 line totals computed in DB, order kept, blank code stored as null",
  lines.length === 2 && num(lines[0].line_total) === 2900 && num(lines[1].line_total) === 500 && lines[1].item_code === null, JSON.stringify(lines));

const qIn = await save(db, null, P1, "งานเพิ่มเติม", { doc_no: "QT-002", vat_mode: "inclusive", vat_rate: 7 }, [{ description: "ชั้นวาง", quantity: 1, unit_price: 1070 }]);
r = await row(db, qIn);
record("T3 inclusive VAT: total 1070 -> subtotal 1000 / vat 70", num(r.subtotal) === 1000 && num(r.vat_amount) === 70 && num(r.total) === 1070,
  JSON.stringify({ s: r.subtotal, v: r.vat_amount, t: r.total }));

const qNo = await save(db, null, P2, "งานหลัก", { doc_no: "QT-003", vat_mode: "none", vat_rate: 7 }, [{ description: "บริการ", quantity: 2.5, unit_price: 99.99 }]);
r = await row(db, qNo);
record("T4 no VAT: rate forced to 0, decimal quantity, rounding to 2 dp", num(r.vat_rate) === 0 && num(r.vat_amount) === 0 && num(r.subtotal) === 249.98 && num(r.total) === 249.98,
  JSON.stringify({ rate: r.vat_rate, s: r.subtotal, t: r.total }));

// --- validation ---
await expectError("V1 missing doc_no rejected", () => save(db, null, P1, "ชุดอื่น", { doc_no: " " }, ITEMS), /เลขที่เอกสาร/);
await expectError("V2 no items rejected", () => save(db, null, P1, "ชุดอื่น", { doc_no: "X" }, []), /อย่างน้อย 1/);
await expectError("V3 zero quantity rejected", () => save(db, null, P1, "ชุดอื่น", { doc_no: "X" }, [{ description: "a", quantity: 0, unit_price: 1 }]), /จำนวน/);
await expectError("V4 line discount above line value rejected", () => save(db, null, P1, "ชุดอื่น", { doc_no: "X" }, [{ description: "a", quantity: 1, unit_price: 10, discount_amount: 11 }]), /ส่วนลด/);
await expectError("V5 document discount above items rejected", () => save(db, null, P1, "ชุดอื่น", { doc_no: "X", discount_amount: 999 }, [{ description: "a", quantity: 1, unit_price: 10 }]), /ส่วนลดท้ายเอกสาร/);
await expectError("V6 duplicate set name in the same project rejected", () => save(db, null, P1, "งานหลัก", { doc_no: "X" }, ITEMS), /มีชุดชื่อ/);
await expectError("V7 missing set name rejected", () => save(db, null, P1, "", { doc_no: "X" }, ITEMS), /ชื่อชุด/);
for (const [label, rate] of [["text", "abc"], ["negative", "-5"], ["above 100", "150"], ["exponent", "1e2"]]) {
  await expectError(`V9 VAT rate ${label} rejected with a clear message`, () => save(db, null, P1, "ชุดอื่น", { doc_no: "X", vat_mode: "inclusive", vat_rate: rate }, ITEMS), /อัตรา VAT ต้องเป็นตัวเลข 0–100/);
}
await expectError("V10 unknown VAT mode rejected with a clear message", () => save(db, null, P1, "ชุดอื่น", { doc_no: "X", vat_mode: "half" }, ITEMS), /รูปแบบ VAT/);
record("V11 rejected VAT saves left no set behind", num((await q(db, "select count(*) n from quotation_series_mf where name = 'ชุดอื่น'"))[0].n) === 0);
const nSeries = await q(db, "select count(*)::int n from quotation_series_mf");
record("V8 failed saves left nothing behind (header + items are one transaction)", nSeries[0].n === 3, JSON.stringify(nSeries));

// edit a draft: items replaced atomically, history written
await save(db, qEx, null, null, { doc_no: "QT-001", vat_mode: "exclusive", vat_rate: 7, discount_amount: 0 }, [ITEMS[1]]);
r = await row(db, qEx);
const cnt = await q(db, "select count(*)::int n from quotation_items_mf where quotation_id = $1", [qEx]);
record("E1 editing a draft replaces its items and recomputes", cnt[0].n === 1 && num(r.subtotal) === 500, JSON.stringify({ n: cnt[0].n, s: r.subtotal }));
await expectError("E2 failed edit keeps previous items (rolled back)",
  () => save(db, qEx, null, null, { doc_no: "QT-001" }, [{ description: "", quantity: 1, unit_price: 1 }]), /รายละเอียด/);
const cnt2 = await q(db, "select count(*)::int n from quotation_items_mf where quotation_id = $1", [qEx]);
record("E3 ...items still there after the failed edit", cnt2[0].n === 1, JSON.stringify(cnt2));
await save(db, qEx, null, null, { doc_no: "QT-001", vat_mode: "exclusive", vat_rate: 7, discount_amount: 400 }, ITEMS);

// --- value before any confirmation ---
let v = await q(db, "select * from project_values_mf where project_id = $1", [P1]);
record("C0 no confirmed quotation -> no value row (not zero)", v.length === 0, JSON.stringify(v));

// --- confirm / revise / supersede ---
await q(db, "select confirm_quotation($1)", [qEx]);
await q(db, "select confirm_quotation($1)", [qIn]);
v = await q(db, "select * from project_values_mf where project_id = $1", [P1]);
record("C1 project value = sum of confirmed sets (3000 + 1000), before VAT", v.length === 1 && num(v[0].value_before_vat) === 4000 && v[0].confirmed_sets === 2 && num(v[0].total) === 4280,
  JSON.stringify(v));
await expectError("C2 confirmed quotation cannot be edited", () => save(db, qEx, null, null, { doc_no: "QT-001" }, ITEMS), /เฉพาะฉบับร่าง/);
await as(db, "postgres");
await expectError("C3 unique index: a second confirmed revision in the same set is impossible even at table level",
  async () => {
    const [x] = await q(db, "insert into quotations_mf (series_id, project_id, revision_no, doc_no, status) select series_id, project_id, 99, 'X', 'confirmed' from quotations_mf where id = $1 returning id", [qEx]);
    return x;
  }, /duplicate key|unique/);
await as(db, ADMIN);

const rev = (await q(db, "select create_quotation_revision($1) r", [qEx]))[0].r;
record("R1 revision copies header + items as a draft with revision 1", rev.revision_no === 1 && (await row(db, rev.id)).status === "draft"
  && (await q(db, "select count(*)::int n from quotation_items_mf where quotation_id = $1", [rev.id]))[0].n === 2, JSON.stringify(rev));
await expectError("R2 only one open draft per set", () => q(db, "select create_quotation_revision($1)", [qEx]), /ฉบับร่าง/);
v = await q(db, "select value_before_vat from project_values_mf where project_id = $1", [P1]);
record("R3 an unconfirmed revision does not change the project value", num(v[0].value_before_vat) === 4000, JSON.stringify(v));

await save(db, rev.id, null, null, { doc_no: "QT-001", vat_mode: "exclusive", vat_rate: 7, discount_amount: 0 }, [{ description: "โต๊ะทำงาน (แก้ไข)", quantity: 4, unit_price: 1000 }]);
await q(db, "select confirm_quotation($1)", [rev.id]);
const old = await row(db, qEx);
v = await q(db, "select value_before_vat, confirmed_sets from project_values_mf where project_id = $1", [P1]);
record("R4 confirming rev 1 supersedes rev 0; value counts only the latest (4000 + 1000)", old.status === "superseded" && num(v[0].value_before_vat) === 5000 && v[0].confirmed_sets === 2,
  JSON.stringify({ old: old.status, v }));
await expectError("R5 superseded revision cannot be edited", () => save(db, qEx, null, null, { doc_no: "QT-001" }, ITEMS), /เฉพาะฉบับร่าง/);

// re-adopt the older revision
await q(db, "select confirm_quotation($1)", [qEx]);
const states = await q(db, "select revision_no, status from quotations_mf where series_id = (select series_id from quotations_mf where id = $1) order by revision_no", [qEx]);
v = await q(db, "select value_before_vat from project_values_mf where project_id = $1", [P1]);
record("R6 re-confirming an older revision swaps which one counts", states[0].status === "confirmed" && states[1].status === "superseded" && num(v[0].value_before_vat) === 4000,
  JSON.stringify({ states, v }));

// --- void ---
await expectError("X1 void without a reason rejected", () => q(db, "select void_quotation($1, '  ')", [qIn]), /เหตุผล/);
await q(db, "select void_quotation($1, 'ลูกค้ายกเลิกงานเพิ่มเติม')", [qIn]);
r = await row(db, qIn);
v = await q(db, "select value_before_vat, confirmed_sets from project_values_mf where project_id = $1", [P1]);
record("X2 voiding a confirmed set removes it from the value and keeps the reason", r.status === "void" && r.void_reason === "ลูกค้ายกเลิกงานเพิ่มเติม" && num(v[0].value_before_vat) === 3000 && v[0].confirmed_sets === 1,
  JSON.stringify({ s: r.status, v }));
await expectError("X3 void quotation cannot be confirmed again", () => q(db, "select confirm_quotation($1)", [qIn]), /สถานะ void/);

const ev = await q(db, "select action from quotation_events_mf where quotation_id = $1 order by id", [qEx]);
record("H1 history kept: created, edited (x2), confirmed, superseded, reconfirmed",
  JSON.stringify(ev.map((e) => e.action)) === JSON.stringify(["created", "edited", "edited", "confirmed", "superseded", "reconfirmed"]), JSON.stringify(ev));
const evVoid = await q(db, "select detail from quotation_events_mf where quotation_id = $1 and action = 'voided'", [qIn]);
record("H2 void event stores the reason and previous status", evVoid[0]?.detail?.reason === "ลูกค้ายกเลิกงานเพิ่มเติม" && evVoid[0]?.detail?.previous_status === "confirmed", JSON.stringify(evVoid));

// --- document number unique across sets (revisions of one set share it) ---
await expectError("D1 another set in the same project cannot reuse a number", () => save(db, null, P1, "ชุดซ้ำ", { doc_no: "QT-001" }, ITEMS), /ถูกใช้แล้วในชุด "งานหลัก"/);
await expectError("D2 number check ignores case and spaces, across projects", () => save(db, null, P2, "ชุดซ้ำ", { doc_no: "  qt-001 " }, ITEMS), /ถูกใช้แล้ว.*สร้างฉบับแก้ไข/);
await expectError("D3 a void set's number stays used", () => save(db, null, P2, "ชุดซ้ำ", { doc_no: "QT-002" }, ITEMS), /ถูกใช้แล้วในชุด "งานเพิ่มเติม"/);
const qD = await save(db, null, P2, "ชุด D", { doc_no: "QT-D1" }, ITEMS);
await expectError("D4 editing a draft to another set's number rejected", () => save(db, qD, null, null, { doc_no: "QT-003" }, ITEMS), /ถูกใช้แล้ว/);
record("D5 rejected saves left nothing behind (no set, number unchanged)",
  num((await q(db, "select count(*) n from quotation_series_mf where name = 'ชุดซ้ำ'"))[0].n) === 0 && (await row(db, qD)).doc_no === "QT-D1");
const qDrev = await save(db, qD, null, null, { doc_no: "QT-D1" }, [ITEMS[1]]);
record("D6 the same set keeps its own number when saved again", qDrev === qD);
await q(db, "select void_quotation($1, 'ทดสอบเลขซ้ำ')", [qD]);

// --- project customer lock ---
await expectError("L1 project customer cannot change once it has quotations",
  () => q(db, "update projects_mf set customer_id = $1 where id = $2", [CUST_B, P2]), /มีใบเสนอราคา/);

// --- permissions ---
for (const [label, who] of [["staff", STAFF], ["not-allowlisted user", OUTSIDER], ["admin not on allowlist", ADMIN_NOT_ALLOWED]]) {
  await as(db, who);
  const seen = await q(db, `select (select count(*) from quotations_mf)::int q, (select count(*) from quotation_items_mf)::int i,
    (select count(*) from quotation_series_mf)::int s, (select count(*) from quotation_events_mf)::int e, (select count(*) from project_values_mf)::int v`);
  record(`P1 ${label} reads no quotations, items, sets, history or values`, Object.values(seen[0]).every((n) => n === 0), JSON.stringify(seen[0]));
  await expectError(`P2 ${label} cannot create a quotation`, () => save(db, null, P1, "แอบสร้าง", { doc_no: "H" }, ITEMS), /Admin|permission/);
  await expectError(`P3 ${label} cannot confirm`, () => q(db, "select confirm_quotation($1)", [rev.id]), /Admin|permission/);
  await expectError(`P4 ${label} cannot void`, () => q(db, "select void_quotation($1, 'x')", [qEx]), /Admin|permission/);
  await expectError(`P5 ${label} cannot write the table directly`, () => q(db, "update quotations_mf set subtotal = 1"), /permission/);
}
await as(db, "anon");
await expectError("P6 anon cannot read quotations", () => q(db, "select * from quotations_mf"), /permission/);
await expectError("P7 anon cannot read project values", () => q(db, "select * from project_values_mf"), /permission/);
await expectError("P8 anon cannot call save_quotation_draft", () => save(db, null, P1, "x", { doc_no: "x" }, ITEMS), /permission/);
await as(db, ADMIN);
await expectError("P9 even an admin cannot write the tables directly (only through the functions)",
  () => q(db, "update quotations_mf set subtotal = 1 where id = $1", [qEx]), /permission/);
await expectError("P10 internal helpers are not callable by clients", () => q(db, "select mf_quotation_recalc($1)", [qEx]), /permission/);

// --- rollback + re-run ---
await as(db, "postgres");
await expectError("B1 rollback refuses while quotation sets exist", () => db.exec(ROLLBACK), /Rollback aborted/);
const db2 = await fresh();
await db2.exec(MIGRATION);
await db2.exec(MIGRATION).then(() => record("B2 migration is idempotent on re-run", true), (e) => record("B2 migration re-run", false, e.message));
await db2.exec(ROLLBACK);
const gone = await q(db2, "select to_regclass('public.quotations_mf') t, to_regclass('public.project_values_mf') v, (select count(*)::int from projects_mf) p");
record("B3 rollback on an unused install removes the objects, keeps projects", gone[0].t === null && gone[0].v === null, JSON.stringify(gone[0]));

let fail = 0;
for (const x of results) {
  if (!x.ok) fail++;
  console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.detail && !x.ok ? "  -> " + x.detail : ""}`);
}
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
