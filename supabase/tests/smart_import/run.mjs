// DB tests — Smart Document Import. In-memory Postgres (PGlite); never connects to any Supabase project.
//
//   node supabase/tests/smart_import/run.mjs
//
// Loads baseline + Phase 1/2A/2B/2C, creates pre-existing data, then applies the smart-import migration and checks:
// existing rows untouched, material/labour kept through import -> edit -> revision (sales) and import (supplier),
// totals never adjusted to fit, saved mappings accept structure only (no customer data / prices), permissions, rollback.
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
].map(read);
const MIGRATION = read("migrations/20261223000000_smart_import.sql");
const ROLLBACK = read("rollback/20261223000000_smart_import_rollback.sql");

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
const CUST_A = "11111111-0000-0000-0000-000000000001";
const CSV = "text/csv";
const sha = (c) => c.repeat(64);
const HASH = "a".repeat(64);

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });
const q = async (db, sql, params) => (await db.query(sql, params)).rows;
const num = (v) => (v === null ? null : Number(v));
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
  return db;
}
async function addDoc(db, project, name, c, type = "sales_quote") {
  await as(db, ADMIN);
  await q(db, "insert into storage.objects (bucket_id, name, metadata) values ('project-docs', $1, '{\"size\": 100}')", [`${project}/${sha(c)}.csv`]);
  return (await q(db, "select register_project_document($1, $2, $3, 100, $4, $5) r", [project, name, CSV, sha(c), type]))[0].r.id;
}
const salesImport = (db, doc, series, header, items, totals = null) =>
  q(db, "select import_quotation_from_document($1, null, $2, $3::jsonb, $4::jsonb, '{}'::jsonb, '[]'::jsonb, $5::jsonb, null, null) r",
    [doc, series, JSON.stringify(header), JSON.stringify(items), totals ? JSON.stringify(totals) : null]).then((r) => r[0].r);
const supplierImport = (db, doc, header, items) =>
  q(db, "select import_supplier_quote_from_document($1, $2::jsonb, $3::jsonb, '{}'::jsonb, '[]'::jsonb, null, null, null) r",
    [doc, JSON.stringify(header), JSON.stringify(items)]).then((r) => r[0].r);
const items = (db, table, key, id) =>
  q(db, `select line_no, unit_price, material_unit_price m, labour_unit_price l, line_total from ${table} where ${key} = $1 order by line_no`, [id]);
const saveMapping = (db, purpose, hash, spec) =>
  q(db, "select save_import_mapping($1, $2, $3::jsonb) r", [purpose, hash, JSON.stringify(spec)]).then((r) => r[0].r);

// a BOQ-style split (fake numbers): 1 x (42,699.50 + 8,756.00), 2 x (13,984.00 + 1,342.00)
const SPLIT = [
  { item_code: "SF-1", description: "โต๊ะสเตนเลส 1", group_name: "ห้อง A", unit: "ชุด", quantity: "1",
    unit_price: "51455.50", material_unit_price: "42699.50", labour_unit_price: "8756.00" },
  { description: "โต๊ะสเตนเลส 2\nรายละเอียดบรรทัดที่สอง", group_name: "ห้อง A", unit: "ชุด", quantity: "2",
    material_unit_price: "13984.00", labour_unit_price: "1342.00" },
  { description: "ค่าขนส่ง (ไม่แยก)", quantity: "1", unit_price: "1500.00" },
];
const SPEC = { header_start: 11, header_rows: 2, col_from: "A", col_to: "K",
  fields: { description: "D", item_code: "C", group_name: "B", quantity: "E", unit: "F", material_unit_price: "G",
            material_amount: "H", labour_unit_price: "I", labour_amount: "J", line_total: "K" },
  options: { line_discount: "amount" } };

// ---------------------------------------------------------------------------
const db = await fresh();
await as(db, ADMIN);
const P1 = (await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งาน smart import') returning id", [CUST_A]))[0].id;
// pre-existing data: a confirmed sales quotation and a supplier quote made before this migration
const old = await salesImport(db, await addDoc(db, P1, "old.csv", "1"), "งานเดิม", { doc_no: "QT-OLD", vat_mode: "exclusive", vat_rate: "7" },
  [{ description: "โต๊ะ", quantity: "2", unit_price: "5000.00" }, { description: "ติดตั้ง", quantity: "1", unit_price: "1000.00", discount_amount: "100" }]);
await q(db, "select confirm_quotation($1)", [old.quotation_id]);
const oldSup = await supplierImport(db, await addDoc(db, P1, "old-sup.csv", "2", "supplier_quote"),
  { supplier_name: "Fake Supplier", doc_no: "PI-1", currency: "USD", vat_mode: "none" }, [{ description: "Frame", quantity: "3", unit_price: "10.50" }]);
await as(db, "postgres");
const snap = async () => (await q(db, `select
  (select json_agg(t order by id) from (select id, status, subtotal, vat_amount, total from quotations_mf) t) q,
  (select json_agg(t order by id) from (select id, quantity, unit_price, discount_amount, line_total from quotation_items_mf) t) i,
  (select json_agg(t order by id) from (select id, total from supplier_quotes_mf) t) s,
  (select json_agg(t order by id) from (select id, unit_price, line_total from supplier_quote_items_mf) t) si,
  (select coalesce(sum(value_before_vat), 0) from project_values_mf) v`))[0];
const before = await snap();
await db.exec(MIGRATION);
record("M1 applies on top of 2C; existing quotations, items, supplier quotes and project value unchanged",
  JSON.stringify(before) === JSON.stringify(await snap()), JSON.stringify(before.v));
const legacy = await q(db, "select count(*) n from quotation_items_mf where material_unit_price is not null or labour_unit_price is not null");
record("M2 existing lines are not backfilled (split stays empty)", legacy[0].n == 0);
await db.exec(MIGRATION);
record("M3 migration can be re-run", JSON.stringify(before) === JSON.stringify(await snap()));

// --- material / labour through import -> edit -> revision ---
await as(db, ADMIN);
const imp = await salesImport(db, await addDoc(db, P1, "boq.csv", "3"), "BOQ", { doc_no: "QT-BOQ", vat_mode: "exclusive", vat_rate: "7" }, SPLIT,
  { subtotal: "83607.50", vat: "5852.53", total: "89460.03" });
let it = await items(db, "quotation_items_mf", "quotation_id", imp.quotation_id);
record("S1 import keeps material/labour; unit price = material + labour; line totals as before",
  num(it[0].m) === 42699.5 && num(it[0].l) === 8756 && num(it[0].unit_price) === 51455.5 &&
  num(it[1].unit_price) === 15326 && num(it[1].line_total) === 30652 && it[2].m === null && num(it[2].unit_price) === 1500, JSON.stringify(it));
const [tq] = await q(db, "select subtotal, vat_amount, total from quotations_mf where id = $1", [imp.quotation_id]);
record("S2 totals computed by the DB from the lines (83,607.50 + VAT 5,852.53 = 89,460.03), totals check matches",
  num(tq.subtotal) === 83607.5 && num(tq.vat_amount) === 5852.53 && num(tq.total) === 89460.03 && imp.totals_mismatch === false, JSON.stringify([tq, imp]));
const desc = await q(db, "select description from quotation_items_mf where quotation_id = $1 and line_no = 2", [imp.quotation_id]);
record("S3 multi-line description kept", desc[0].description === "โต๊ะสเตนเลส 2\nรายละเอียดบรรทัดที่สอง");

const imp2 = await salesImport(db, await addDoc(db, P1, "boq-off.csv", "4"), "BOQ ยอดต่าง", { doc_no: "QT-BOQ2", vat_mode: "exclusive", vat_rate: "7" }, SPLIT,
  { total: "89460.00" });
const [t2] = await q(db, "select total from quotations_mf where id = $1", [imp2.quotation_id]);
record("S4 a source total that differs by rounding is NOT adjusted: draft keeps the computed total, mismatch recorded",
  num(t2.total) === 89460.03 && imp2.totals_mismatch === true, JSON.stringify(imp2));

const edited = SPLIT.map((x, i) => (i === 0 ? { ...x, unit_price: "52000.00", material_unit_price: "43244.00", labour_unit_price: "8756.00" } : x));
await q(db, "select save_quotation_draft($1, $2, null, $3::jsonb, $4::jsonb)",
  [imp.quotation_id, P1, JSON.stringify({ doc_no: "QT-BOQ", vat_mode: "exclusive", vat_rate: "7" }), JSON.stringify(edited)]);
it = await items(db, "quotation_items_mf", "quotation_id", imp.quotation_id);
record("S5 editing a draft keeps (and changes) the split", num(it[0].m) === 43244 && num(it[0].unit_price) === 52000 && num(it[1].l) === 1342, JSON.stringify(it));
await q(db, "select confirm_quotation($1)", [imp.quotation_id]);
const rev = (await q(db, "select create_quotation_revision($1) r", [imp.quotation_id]))[0].r;
const revIt = await items(db, "quotation_items_mf", "quotation_id", rev.id);
record("S6 a new revision copies material/labour line by line", JSON.stringify(revIt) === JSON.stringify(it), JSON.stringify(revIt));
const oldRev = (await q(db, "select create_quotation_revision($1) r", [old.quotation_id]))[0].r;
const oldRevIt = await items(db, "quotation_items_mf", "quotation_id", oldRev.id);
record("S7 revision of a pre-existing quotation still works (no split, same prices)",
  oldRevIt.length === 2 && oldRevIt.every((x) => x.m === null) && num(oldRevIt[1].line_total) === 900);

await expectError("S8 unit price that is not material + labour is refused (never adjusted)",
  async () => salesImport(db, await addDoc(db, P1, "bad1.csv", "5"), "ผิด1", { doc_no: "QT-B1" }, [{ ...SPLIT[0], unit_price: "51455.49" }]),
  /ราคาต่อหน่วย \(51455.49\) ไม่เท่ากับค่าวัสดุ \+ ค่าแรง \(42699.50 \+ 8756.00 = 51455.50\)/);
await expectError("S9 only one of material / labour is refused",
  async () => salesImport(db, await addDoc(db, P1, "bad2.csv", "6"), "ผิด2", { doc_no: "QT-B2" }, [{ description: "x", quantity: "1", material_unit_price: "10" }]),
  /ต้องมีทั้งค่าวัสดุและค่าแรง/);
await expectError("S10 negative labour refused",
  async () => salesImport(db, await addDoc(db, P1, "bad3.csv", "7"), "ผิด3", { doc_no: "QT-B3" }, [{ description: "x", quantity: "1", material_unit_price: "10", labour_unit_price: "-1" }]),
  /ไม่ติดลบ/);
await expectError("S11 direct table write that breaks material + labour = unit price is refused by the constraint",
  async () => { await as(db, "postgres"); await q(db, "update quotation_items_mf set labour_unit_price = labour_unit_price + 1 where quotation_id = $1 and line_no = 1", [rev.id]); },
  /quotation_items_mf_split_ck/);
await as(db, ADMIN);
const zeroLab = await salesImport(db, await addDoc(db, P1, "zero.csv", "8"), "ค่าแรง 0", { doc_no: "QT-Z" }, [{ description: "วัสดุอย่างเดียว", quantity: "1", material_unit_price: "100", labour_unit_price: "0" }]);
const zl = await items(db, "quotation_items_mf", "quotation_id", zeroLab.quotation_id);
record("S12 labour 0 allowed (material only, split kept)", num(zl[0].m) === 100 && num(zl[0].l) === 0 && num(zl[0].unit_price) === 100);

// --- review r3: both split columns set or both empty, at the table itself ---
await as(db, "postgres");
const [line1] = await q(db, "select id from quotation_items_mf where quotation_id = $1 and line_no = 1", [rev.id]);
await expectError("C1 sales line with labour but no material is refused by the constraint",
  () => q(db, "update quotation_items_mf set material_unit_price = null where id = $1", [line1.id]), /quotation_items_mf_split_ck/);
await expectError("C2 sales line with material but no labour is refused by the constraint",
  () => q(db, "update quotation_items_mf set labour_unit_price = null where id = $1", [line1.id]), /quotation_items_mf_split_ck/);
await expectError("C3 unsplit sales line given only a material price is refused by the constraint",
  () => q(db, "update quotation_items_mf set material_unit_price = unit_price where quotation_id = $1 and line_no = 3", [rev.id]), /quotation_items_mf_split_ck/);
await as(db, ADMIN);

// --- review r3: an app that predates the split must not wipe it ---
const legacyPayload = SPLIT.map(({ material_unit_price, labour_unit_price, ...x }) =>
  ({ ...x, unit_price: x.unit_price ?? (Number(material_unit_price) + Number(labour_unit_price)).toFixed(2) }));
const draftHeader = JSON.stringify({ doc_no: "QT-BOQ2", vat_mode: "exclusive", vat_rate: "7" });
const keep = await items(db, "quotation_items_mf", "quotation_id", imp2.quotation_id);
await expectError("L1 saving a split draft from a payload with no split keys (old app) is refused",
  () => q(db, "select save_quotation_draft($1, $2, null, $3::jsonb, $4::jsonb)", [imp2.quotation_id, P1, draftHeader, JSON.stringify(legacyPayload)]),
  /หน้าจอเป็นเวอร์ชันเก่า/);
record("L2 ... and the saved lines, split and totals are unchanged",
  JSON.stringify(await items(db, "quotation_items_mf", "quotation_id", imp2.quotation_id)) === JSON.stringify(keep), JSON.stringify(keep));
const explicitNull = legacyPayload.map((x) => ({ ...x, material_unit_price: null, labour_unit_price: null }));
await q(db, "select save_quotation_draft($1, $2, null, $3::jsonb, $4::jsonb)", [imp2.quotation_id, P1, draftHeader, JSON.stringify(explicitNull)]);
const cleared = await items(db, "quotation_items_mf", "quotation_id", imp2.quotation_id);
record("L3 the new app removing the split on purpose (keys sent as null) is saved; prices unchanged",
  cleared.every((x) => x.m === null && x.l === null) && cleared.map((x) => x.unit_price).join() === keep.map((x) => x.unit_price).join(), JSON.stringify(cleared));
await q(db, "select save_quotation_draft($1, $2, null, $3::jsonb, $4::jsonb)", [imp2.quotation_id, P1, draftHeader, JSON.stringify(legacyPayload)]);
record("L4 an old-app payload on a draft without any split still saves as before",
  (await items(db, "quotation_items_mf", "quotation_id", imp2.quotation_id)).length === 3);

// --- supplier keeps the split, separate from sales ---
const valueBefore = (await q(db, "select coalesce(sum(value_before_vat), 0) v from project_values_mf"))[0].v;
const sup = await supplierImport(db, await addDoc(db, P1, "sup-boq.csv", "9", "supplier_quote"),
  { supplier_name: "Fake Supplier", doc_no: "PI-2", currency: "THB", vat_mode: "inclusive", vat_rate: "7" }, SPLIT);
const supIt = await items(db, "supplier_quote_items_mf", "supplier_quote_id", sup.supplier_quote_id);
record("SU1 supplier import keeps material/labour", num(supIt[0].m) === 42699.5 && num(supIt[1].l) === 1342 && supIt[2].m === null, JSON.stringify(supIt));
record("SU2 supplier quote does not change the project's sales value",
  (await q(db, "select coalesce(sum(value_before_vat), 0) v from project_values_mf"))[0].v === valueBefore);
const oldSupIt = await items(db, "supplier_quote_items_mf", "supplier_quote_id", oldSup.supplier_quote_id);
record("SU3 pre-existing supplier lines untouched", oldSupIt.length === 1 && num(oldSupIt[0].line_total) === 31.5 && oldSupIt[0].m === null);

await as(db, "postgres");
await expectError("L5 supplier writer refuses the same old-app payload for lines that have a split",
  async () => {
    const [s] = await q(db, "select id from supplier_quotes_mf where doc_no = 'PI-2'");
    await q(db, "select mf_supplier_quote_put_items($1, $2::jsonb)", [s.id, JSON.stringify(legacyPayload)]);
  }, /หน้าจอเป็นเวอร์ชันเก่า/);
await expectError("C4 supplier line with labour but no material is refused by the constraint",
  () => q(db, "update supplier_quote_items_mf set material_unit_price = null where material_unit_price is not null"), /supplier_quote_items_mf_split_ck/);
await expectError("C5 supplier line with material but no labour is refused by the constraint",
  () => q(db, "update supplier_quote_items_mf set labour_unit_price = null where labour_unit_price is not null"), /supplier_quote_items_mf_split_ck/);
await as(db, ADMIN);

// --- saved mappings: structure only ---
const m1 = await saveMapping(db, "sales", HASH, SPEC);
const [row] = await q(db, "select purpose, header_hash, spec, use_count, created_by from import_mappings_mf where id = $1", [m1.id]);
record("MP1 admin saves a mapping (structure only)", row.use_count === 1 && row.created_by === ADMIN && row.spec.fields.material_unit_price === "G");
const m1b = await saveMapping(db, "sales", HASH, { ...SPEC, header_start: 12 });
const [row2] = await q(db, "select use_count, spec from import_mappings_mf where id = $1", [m1.id]);
record("MP2 same layout again updates the same mapping (no duplicate)", m1b.id === m1.id && row2.use_count === 2 && row2.spec.header_start === 12);
const ms = await saveMapping(db, "supplier", HASH, SPEC);
record("MP3 supplier mappings are separate from sales mappings", ms.id !== m1.id);
const bad = [
  ["MP4 customer name in an extra key refused", { ...SPEC, customer: "มูลนิธิตัวอย่าง" }, /ไม่อนุญาต \(customer\)/],
  ["MP5 header labels (free text) refused", { ...SPEC, header_labels: ["ลำดับ", "รายการ"] }, /ไม่อนุญาต/],
  ["MP6 a price instead of a column letter refused", { ...SPEC, fields: { ...SPEC.fields, unit_price: "51455.50" } }, /ตัวอักษรคอลัมน์/],
  ["MP7 a number as a column refused", { ...SPEC, fields: { ...SPEC.fields, quantity: 5 } }, /ตัวอักษรคอลัมน์/],
  ["MP8 a column outside the chosen range refused (cost columns after K)", { ...SPEC, fields: { ...SPEC.fields, line_total: "N" } }, /ในช่วงที่เลือก/],
  ["MP9 unknown field refused", { ...SPEC, fields: { ...SPEC.fields, customer_name: "B" } }, /ไม่รู้จักช่อง/],
  ["MP10 free-text option refused", { ...SPEC, options: { note: "ลูกค้า VIP" } }, /ไม่อนุญาต/],
  ["MP11 header rows > 3 refused", { ...SPEC, header_rows: 4 }, /1–3/],
  ["MP12 description column required", { ...SPEC, fields: { unit_price: "G" } }, /รายละเอียด/],
  ["MP13 header position as text refused", { ...SPEC, header_start: "11 ลูกค้า" }, /1–500/],
];
for (const [name, spec, re] of bad) await expectError(name, () => saveMapping(db, "sales", "b".repeat(64), spec), re);
await expectError("MP14 header hash must be a SHA-256 hex (not the header text)", () => saveMapping(db, "sales", "ลำดับ|รายการ|จำนวน", SPEC), /รหัสหัวตาราง/);
await expectError("MP15 unknown purpose refused", () => saveMapping(db, "customer", HASH, SPEC), /sales หรือ supplier/);

await as(db, STAFF);
await expectError("MP16 staff can't save a mapping", () => saveMapping(db, "sales", "c".repeat(64), SPEC), /ผู้ดูแลระบบ/);
record("MP17 staff can't read mappings", (await q(db, "select count(*) n from import_mappings_mf"))[0].n == 0);
await as(db, OUTSIDER);
await expectError("MP18 non-allowlisted user can't save", () => saveMapping(db, "sales", "c".repeat(64), SPEC), /ผู้ดูแลระบบ/);
record("MP19 non-allowlisted user can't read", (await q(db, "select count(*) n from import_mappings_mf"))[0].n == 0);
await as(db, "anon");
await expectError("MP20 anon can't read mappings", () => q(db, "select * from import_mappings_mf"), /permission denied/);
await expectError("MP21 anon can't call save", () => saveMapping(db, "sales", "c".repeat(64), SPEC), /permission denied/);
await as(db, ADMIN);
await expectError("MP22 admin can't write the table directly", () => q(db, "insert into import_mappings_mf (purpose, header_hash, spec) values ('sales', $1, '{}')", ["d".repeat(64)]), /permission denied/);
await expectError("MP23 admin can't delete mappings directly", () => q(db, "delete from import_mappings_mf"), /permission denied/);
await q(db, "select archive_import_mapping($1)", [m1.id]);
const after = await q(db, "select archived_at from import_mappings_mf where id = $1", [m1.id]);
record("MP24 archive keeps the row (no hard delete) and frees the layout for a new mapping",
  after[0].archived_at !== null && (await saveMapping(db, "sales", HASH, SPEC)).id !== m1.id);
await as(db, "postgres");
const internal = await q(db, `select p.proname, has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') n
  from pg_proc p where proname in ('mf_item_price', 'mf_col_index', 'mf_import_mapping_check')`);
record("PM1 internal helpers not callable by clients", internal.length === 3 && internal.every((r) => !r.a && !r.n), JSON.stringify(internal));
const rls = await q(db, "select relrowsecurity r from pg_class where relname = 'import_mappings_mf'");
record("PM2 RLS on import_mappings_mf", rls[0].r === true);

// --- rollback ---
record("B0 rollback locks the item and mapping tables before checking (no split written between check and drop)",
  /lock table quotation_items_mf, supplier_quote_items_mf, import_mappings_mf in share row exclusive mode;[\s\S]*Rollback aborted/.test(ROLLBACK));
await expectError("B1 rollback refuses while split lines / saved mappings exist", () => db.exec(ROLLBACK), /Rollback aborted/);
await db.exec("rollback");
const db2 = await fresh();
await as(db2, "postgres");
const defs = async () => (await q(db2, `select string_agg(pg_get_functiondef(oid), E'\n' order by proname) d from pg_proc
  where proname in ('mf_quotation_put_items', 'mf_supplier_quote_put_items', 'create_quotation_revision')`))[0].d;
const cols = async () => (await q(db2, "select count(*) n from information_schema.columns where table_name in ('quotation_items_mf','supplier_quote_items_mf')"))[0].n;
const defsBefore = await defs();
const colsBefore = await cols();
await db2.exec(MIGRATION);
await db2.exec(ROLLBACK);
const defsAfter = await defs(), colsAfter = await cols();
record("B2 rollback restores the previous functions exactly and drops the new columns/table",
  defsAfter === defsBefore && colsAfter === colsBefore &&
  (await q(db2, "select count(*) n from pg_class where relname = 'import_mappings_mf'"))[0].n == 0,
  `cols ${colsBefore}->${colsAfter}; same defs ${defsAfter === defsBefore}`);
await as(db2, ADMIN);
const P9 = (await q(db2, "insert into projects_mf (customer_id, name) values ($1, 'หลัง rollback') returning id", [CUST_A]))[0].id;
const r9 = await salesImport(db2, await addDoc(db2, P9, "rb.csv", "a"), "หลัง rollback", { doc_no: "QT-RB" }, [{ description: "x", quantity: "1", unit_price: "1" }]);
record("B3 import works after rollback", !!r9.quotation_id);
await as(db2, "postgres");
await db2.exec(MIGRATION);
record("B4 migration applies again after rollback", true);

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok ? "" : `  -> ${r.detail}`}`);
}
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
