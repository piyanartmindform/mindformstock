// DB tests — Phase 3B-1 (purchase orders). In-memory Postgres (PGlite); never connects to any Supabase project.
//
//   node supabase/tests/purchase_orders/run.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const PREVIOUS = ["20261219000000_projects_phase1", "20261220000000_quotations_phase2a", "20261221000000_documents_phase2b", "20261222000000_documents_phase2c",
  "20261223000000_smart_import", "20261224000000_ai_reading", "20261225000000_cost_mapping", "20261229000000_cost_compare", "20261230000000_cost_budget"].map((m) => read(`migrations/${m}.sql`));
const MIGRATION = read("migrations/20261231000000_purchase_orders.sql");
const ROLLBACK = read("rollback/20261231000000_purchase_orders_rollback.sql");
const STORAGE_STUB = `
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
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

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
const q = async (db, sql, params) => (await db.query(sql, params)).rows;
const j = JSON.stringify;
async function as(db, who) {
  await db.exec("reset role");
  if (who === "anon") await db.exec("select set_config('test.uid', '', false); set role anon;");
  else if (who === "postgres") await db.exec("select set_config('test.uid', '', false);");
  else await db.exec(`select set_config('test.uid', '${who}', false); set role authenticated;`);
}
async function expectError(name, fn, match) {
  try { await fn(); record(name, false, "no error raised"); } catch (e) { record(name, match.test(e.message), e.message); }
}
const near = (a, b) => a !== null && Math.abs(Number(a) - b) < 0.001;

const db = new PGlite();
await db.exec(read("tests/projects_phase1/baseline.sql"));
await db.exec("alter table products_mf add column if not exists model text, add column if not exists cost_thb numeric(12,2), add column if not exists unit text");
await db.exec(STORAGE_STUB);
for (const m of PREVIOUS) await db.exec(m);

const rpc = async (fn, ...a) => (await q(db, `select ${fn}(${a.map((x, i) => `$${i + 1}${x !== null && typeof x === "object" ? "::jsonb" : ""}`).join(", ")}) r`, a.map((x) => (x !== null && typeof x === "object" ? j(x) : x))))[0].r;
const costing = (p) => rpc("get_project_costing", p);
const add = async (p, costs, method, lines, rev, req = crypto.randomUUID()) => rpc("save_project_costs", p, costs, method, lines.map((l) => ({ line_id: l.line_id })), req, rev ?? (await costing(p)).cost_revision).then((r) => r.ids);
const removeCost = async (p, id) => rpc("remove_project_cost", id, "ทดสอบ", (await costing(p)).cost_revision);
const check = async (p, l, why = null) => rpc("set_cost_line_check", p, l.line_id, l.quotation_id, (await costing(p)).cost_revision, true, why);
const confirmAll = async (p) => {
  const c = await costing(p);
  for (const l of c.lines) await check(p, l, l.cost_count ? null : "ไม่มีต้นทุน");
  if (c.central_pending) await rpc("confirm_central_costs", p, c.cost_revision);
};
const saveSet = async (p, set, name, members, chosen, revision) => rpc("save_cost_set", p, set, revision ?? (await costing(p)).cost_revision, name, members.map(([cost_id, option_no]) => ({ cost_id, option_no })), chosen).then((r) => r.id);
const choose = async (p, set, option, revision) => rpc("choose_cost_option", set, revision ?? (await costing(p)).cost_revision, option);
const replace = async (p, id, pairs, fx = [null, null], revision) => rpc("replace_supplier_quote", id, revision ?? (await costing(p)).cost_revision, pairs, ...fx);
const pair = (cost_id, item, quantity) => ({ cost_id, item_id: item?.id ?? null, quantity: String(quantity ?? item?.quantity ?? "") });
const labour = (description, price, extra = {}) => ({ source_type: "labour", description, quantity: "1", unit_cost: String(price), price_vat: "none", ...extra });
const sup = (item, extra = {}) => ({ source_type: "supplier", supplier_quote_item_id: item.id, quantity: String(item.quantity), import_cost: "na", confirmed: true, ...extra });
async function project(name, lines) {
  await as(db, ADMIN);
  const id = (await q(db, "insert into projects_mf (customer_id, name) values ($1, $2) returning id", [CUST_A, name]))[0].id;
  const quote = (await rpc("save_quotation_draft", null, id, "งานหลัก", { doc_no: `QT-${name}`, vat_mode: "none", discount_amount: "0" }, lines)).id;
  await rpc("confirm_quotation", quote);
  return { id, quote };
}
async function supplier(p, h, lines) { // recorded unless h.status says otherwise
  await as(db, "postgres");
  const id = (await q(db, `insert into supplier_quotes_mf (project_id, supplier_name, doc_no, currency, vat_mode, vat_rate, discount_amount) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [p, h.name, h.doc_no ?? null, h.currency ?? "THB", h.vat ?? "none", h.vat && h.vat !== "none" ? 7 : 0, h.discount ?? 0]))[0].id;
  await q(db, "select mf_supplier_quote_put_items($1, $2::jsonb)", [id, j(lines)]);
  await q(db, "select mf_supplier_quote_recalc($1)", [id]);
  if (h.supersedes) await q(db, "update supplier_quotes_mf set supersedes_id = $2 where id = $1", [id, h.supersedes]);
  if (h.status !== "draft") await q(db, "update supplier_quotes_mf set status = 'recorded', recorded_at = now() where id = $1", [id]);
  const items = await q(db, "select * from supplier_quote_items_mf where supplier_quote_id = $1 order by line_no", [id]);
  await as(db, ADMIN);
  return { id, items };
}
const shape = (d) => q(d, `select 'f ' || p.proname || pg_get_function_identity_arguments(p.oid) k, md5(p.prosrc) || coalesce(p.proacl::text, '') v from pg_proc p where p.pronamespace = 'public'::regnamespace
  union all select 'c ' || table_name || '.' || column_name, data_type || is_nullable from information_schema.columns where table_schema = 'public'
  union all select 'k ' || conrelid::regclass || conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace
  union all select 'i ' || indexname, indexdef from pg_indexes where schemaname = 'public'
  union all select 'p ' || tablename || policyname, coalesce(qual, '') from pg_policies where schemaname = 'public'
  union all select 't ' || tgrelid::regclass || tgname, pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
  union all select 'g ' || table_name || grantee || privilege_type, '' from information_schema.table_privileges where table_schema = 'public' order by 1, 2`);
const id = () => crypto.randomUUID();
const buy = (p) => rpc("get_project_purchasing", p);
const po = (x) => rpc("get_purchase_order", x);
const money = (v) => [v.remaining_thb, v.committed_thb, v.outside_thb].map(Number).join(" ");
const H = (s, x = {}) => ({ supplier_id: s, origin: "system", vat_mode: "exclusive", vat_rate: "7", ...x });
const L = (cost, quantity, unit_price, x = {}) => ({ cost_id: cost, quantity: String(quantity), unit_price: String(unit_price), plan_quantity: String(quantity), description: "ตู้", unit: "ใบ", route: "site", ...x });
const save = (p, h, lines, old = null, req = id()) => rpc("save_purchase_order", p, old?.id ?? null, old?.version ?? null, h, lines, req);
const issue = (x, reason = "ทดสอบ", req = id()) => rpc("issue_purchase_order", x.id, x.version, reason, req);
const make = async (p, h, lines) => { const d = await save(p, h, lines); return { ...d, ...(await issue(d)) }; };
const revise = async (x, h, lines, reason = "แก้ตามตกลง") => rpc("revise_purchase_order", x, (await po(x)).version, h, lines, reason, id());
const cancel = async (x, line, n, reason = "ไม่เอาแล้ว") => rpc("cancel_po_remaining", line, (await po(x)).version, String(n), reason, id());
const kill = async (x, reason = "ผิดใบ") => rpc("void_purchase_order", x, (await po(x)).version, reason, id());
const supp = async (name, x = {}) => (await rpc("save_supplier", null, null, { name, ...x }, id())).id;
const cost = (description, quantity, unit_cost, x = {}) => ({ source_type: "other", description, quantity: String(quantity), unit: "ใบ", unit_cost: String(unit_cost), price_vat: "none", ...x });
const plain = async (name) => { const p = await project(name, [{ description: "งาน", quantity: "1", unit_price: "100000" }]); return { ...p, line: (await costing(p.id)).lines[0] }; };
const again = (v, x = {}) => ({ expected_date: v.expected_date, currency: v.currency, fx_rate: String(v.fx_rate), fx_date: v.fx_date, vat_mode: v.vat_mode, vat_rate: String(v.vat_rate), discount_amount: String(v.discount_amount), doc_no: v.doc_no, doc_date: v.doc_date, source_total: v.source_total === null ? "" : String(v.source_total), document_id: v.document_id, ...x });
const same = (l, x = {}) => ({ id: l.id, cost_id: l.cost_id, outside_reason: l.outside_reason, basis: l.basis, description: l.description, unit: l.unit, quantity: String(l.quantity), plan_quantity: l.plan_quantity === null ? null : String(l.plan_quantity), unit_price: String(l.unit_price), route: l.route, ...x });

// --------------------------------------------------------------------------- the migration changes nothing that exists
const P = await plain("M");
const [K] = await add(P.id, [cost("ตู้ 10 ใบ", 10, 100)], "value", [P.line]);
const before = await costing(P.id);
await as(db, "postgres");
const s0 = await shape(db);
const had = (await q(db, "select proname n from pg_proc where pronamespace = 'public'::regnamespace")).map((f) => f.n);
await db.exec(MIGRATION);
const s1 = await shape(db);
const touched = s0.filter((x) => !s1.some((y) => y.k === x.k && y.v === x.v)).map((x) => x.k);
record("M1 only the document functions and the two document type rules changed", touched.length === 7 && touched.every((k) => /register_project_document|archive_project_document|mf_import_prepare|set_project_document_type|link_project_document|doc_type_check|supplier_no_sales_link_ck/.test(k)), touched);
await db.exec(MIGRATION);
record("M2 can be re-run", j(s1) === j(await shape(db)));
await as(db, ADMIN);
record("M3 costs and totals are the same", j(before) === j(await costing(P.id)));

// --------------------------------------------------------------------------- suppliers
const S = await supp("  บริษัท   เอ  จำกัด ", { tax_id: "0105500000001", branch: "00000", address: "กรุงเทพ" });
const S2 = await supp("Supplier B");
record("S1 name is tidied", (await q(db, "select name from suppliers_mf where id = $1", [S]))[0].name === "บริษัท เอ จำกัด");
await expectError("S2 same tax id and branch: refused, with the name", () => supp("อีกชื่อ", { tax_id: "0105500000001", branch: "00000" }), /บริษัท เอ จำกัด/);
record("S3 another branch is fine", !!(await supp("เอ สาขา 1", { tax_id: "0105500000001", branch: "00001" })));
await rpc("save_supplier", S2, 1, { name: "Supplier B", phone: "02" }, id());
await expectError("S4 edited meanwhile: refused", () => rpc("save_supplier", S2, 1, { name: "x" }, id()), /โหลดหน้าใหม่/);
await expectError("S5 a name is needed", () => supp(" "), /ชื่อ Supplier/);

// --------------------------------------------------------------------------- draft, issue, amounts
let v = await buy(P.id);
record("A1 nothing bought: all is still to buy", money(v) === "1000 0 0" && v.plan_thb == 1000 && v.budget === null, money(v));
let d = await save(P.id, H(S), [L(K, 6, 100)]);
v = await buy(P.id);
record("A2 a draft counts nothing and has no number", money(v) === "1000 0 0" && v.orders.length === 1 && v.orders[0].doc_no === null, money(v));
let x = await po(d.id);
record("A3 totals with VAT", Number(x.subtotal) === 600 && Number(x.vat_amount) === 42 && Number(x.total) === 642);
record("A4 no budget yet: a reason is needed", x.issues.length === 1 && x.issues[0].code === "no_budget", x.issues);
await expectError("A5 without the reason: refused", () => issue(d, " "), /เหตุผล/);
const req = id();
let o1 = await issue(d, "เร่งงาน", req);
const YEAR = Number(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }).slice(0, 4)) + 543;
record("A6 number of the year", o1.doc_no === `PO-${YEAR}-0001`, o1.doc_no);
record("A7 the same click again: the same answer, nothing twice", (await issue(d, "เร่งงาน", req)).repeated === true && (await q(db, "select count(*) n from purchase_order_versions_mf where po_id = $1", [d.id]))[0].n == 1);
await expectError("A8 the same request with other data: refused", () => issue(d, "อื่น", req), /ถูกส่งไปแล้ว/);
v = await buy(P.id);
record("A9 6 of 10 ordered: 400 to buy, 600 committed", money(v) === "400 600 0", money(v));
await expectError("A10 a draft save on an issued PO: refused", () => save(P.id, H(S), [L(K, 1, 1)], { id: d.id, version: o1.version }), /ออกหรือยกเลิกไปแล้ว/);
await expectError("A11 an outdated screen: refused", () => rpc("void_purchase_order", d.id, 1, "x", id()), /โหลดหน้าใหม่/);
d = await save(P.id, H(S2), [L(K, 5, 110)]);
x = await po(d.id);
record("A12 over the plan by 1, and dearer than the plan by 50", x.issues.some((i) => i.code === "over_plan" && Number(i.over) === 1) && x.issues.some((i) => i.code === "price_over" && Number(i.over) === 50), x.issues);
await issue(d, "ของขึ้นราคา");
v = await buy(P.id);
record("A13 over the plan: nothing left to buy, never negative", money(v) === "0 1150 0" && Number(v.costs[0].over) === 1, money(v));
await expectError("A14 undoing the only line by cancelling: void instead", async () => cancel(d.id, (await po(d.id)).lines[0].id, 5), /ยกเลิกทั้งใบ/);
await kill(d.id);
record("A15 void: back to before", money(await buy(P.id)) === "400 600 0");
await expectError("A16 a void PO never comes back", () => kill(d.id), /ยกเลิกไปแล้ว/);
d = await make(P.id, H(S), [L(K, 1, 100)]);
record("A17 the number of a void PO is not used again", d.doc_no === `PO-${YEAR}-0003`, d.doc_no);
await expectError("A18 cancel more than is open: refused", async () => cancel(o1.id, (await po(o1.id)).lines[0].id, 6.001), /ไม่เกินยอดค้าง/);
await cancel(o1.id, (await po(o1.id)).lines[0].id, 2);
x = await po(o1.id);
record("A19 cancel 2 of 6: Rev. 1, amounts for 4", x.revision_no === 1 && Number(x.subtotal) === 400 && Number(x.total) === 428 && money(await buy(P.id)) === "500 500 0", money(await buy(P.id)));
await expectError("A20 the reason of a cancellation is needed", () => cancel(o1.id, x.lines[0].id, 1, " "), /เหตุผล/);

// --------------------------------------------------------------------------- revisions
await expectError("R1 nothing changed: refused", () => revise(o1.id, again(x), [same(x.lines[0])]), /ยังไม่มีอะไรเปลี่ยน/);
await expectError("R2 below what was cancelled: refused", () => revise(o1.id, again(x), [same(x.lines[0], { quantity: "1", plan_quantity: "1" })]), /ยกเลิกไปแล้ว/);
await expectError("R3 a line can't be left out", () => revise(o1.id, again(x), [L(K, 1, 1)]), /ยกเลิกยอดค้าง/);
await expectError("R4 a revision needs a reason", () => revise(o1.id, again(x), [same(x.lines[0], { unit_price: "90" })], ""), /เหตุผล/);
await revise(o1.id, again(x), [same(x.lines[0], { quantity: "8", plan_quantity: "8", unit_price: "90" }), { description: "ค่าติดตั้งเพิ่ม", quantity: "1", unit: "งาน", unit_price: "50", outside_reason: "ลูกค้าขอเพิ่ม" }]);
const x2 = await po(o1.id);
record("R5 Rev. 2: same line id, 6 in force at 90, 50 outside the plan", x2.revision_no === 2 && x2.lines[0].id === x.lines[0].id && money(await buy(P.id)) === "300 690 50", money(await buy(P.id)));
const versions = await q(db, "select revision_no, snapshot from purchase_order_versions_mf where po_id = $1 order by 1", [o1.id]);
record("R6 every revision is kept as it was", versions.map((r) => `${r.revision_no}:${Number(r.snapshot.subtotal)}:${r.snapshot.revision_no}`).join(" ") === "0:600:0 1:400:1 2:590:2", versions.map((r) => r.snapshot.subtotal));
await expectError("R7 the currency stays", () => revise(o1.id, again(x2, { currency: "USD", fx_rate: "30", fx_date: "2026-12-30" }), x2.lines.map((l) => same(l))), /สกุลเงิน/);
await rpc("save_supplier", S, 1, { name: "ชื่อใหม่", tax_id: "0105500000001", branch: "00000" }, id());
record("R8 an issued PO keeps the supplier as it was", (await po(o1.id)).supplier.name === "บริษัท เอ จำกัด");

// --------------------------------------------------------------------------- units, lump sums, discount, currency
{
  const p = await plain("U");
  const [pieces, job, usd] = await add(p.id, [cost("แผ่น", 40, 25, { unit: "ชิ้น" }), cost("ค่าแรง", 30, 900, { unit: "คน-วัน" }), cost("นำเข้า", 3, 1000, { unit: "ใบ" })], "value", [p.line]);
  await expectError("U1 another unit without confirming the factor: refused", () => save(p.id, H(S), [L(pieces, 3, 100, { unit: "กล่อง", plan_quantity: "3" })]), /ต้องยืนยัน/);
  await expectError("U2 the same unit with another quantity: refused", () => save(p.id, H(S), [L(pieces, 3, 100, { unit: "ชิ้น", plan_quantity: "12" })]), /จำนวนไม่เท่ากัน/);
  const a = await make(p.id, H(S), [L(pieces, 3, 100, { unit: "กล่อง", plan_quantity: "12", factor_confirmed: true })]);
  let g = await buy(p.id);
  record("U3 3 boxes of 4 use 12 of 40", Number(g.costs[0].left_quantity) === 28 && Number(g.costs[0].remaining_thb) === 700 && Number(g.costs[0].committed_thb) === 300, g.costs[0]);
  await cancel(a.id, (await po(a.id)).lines[0].id, 2);
  g = await buy(p.id);
  record("U4 2 boxes cancelled: 4 used, 100 committed", Number(g.costs[0].left_quantity) === 36 && Number(g.costs[0].committed_thb) === 100);
  const b = await make(p.id, H(S, { vat_mode: "none", vat_rate: "0" }), [L(job, 13500, 99, { basis: "amount", plan_quantity: "15", unit: "งาน", route: "service" })]);
  g = await buy(p.id);
  record("U5 a lump sum of 13,500 for half the work", Number(g.costs[1].left_quantity) === 15 && Number(g.costs[1].remaining_thb) === 13500 && Number(g.costs[1].committed_thb) === 13500 && Number((await po(b.id)).lines[0].unit_price) === 1);
  await expectError("U6 a lump sum can't go to the warehouse", () => save(p.id, H(S), [L(job, 100, 1, { basis: "amount", plan_quantity: "1", route: "stock" })]), /เข้าคลังไม่ได้/);
  await expectError("U7 a foreign PO needs a rate and its date", () => save(p.id, H(S, { currency: "USD", fx_rate: "30" }), [L(usd, 1, 1)]), /อัตราแลกเปลี่ยน/);
  const c = await make(p.id, H(S, { currency: "USD", fx_rate: "33.3333", fx_date: "2026-12-30", vat_mode: "none", discount_amount: "1" }), [L(usd, 1, 10), L(usd, 1, 10), L(usd, 1, 10.01)]);
  const cx = await po(c.id);
  record("U8 the discount is spread and adds up", cx.lines.reduce((n, l) => n + Math.round(l.net * 100), 0) === 2901 && Number(cx.total) === 29.01, cx.lines.map((l) => l.net));
  record("U9 committed in baht is the sum of the lines", Number(cx.committed_thb) === cx.lines.reduce((n, l) => n + Math.round(l.net_thb * 100), 0) / 100);
  const i = await make(p.id, H(S, { vat_mode: "inclusive" }), [{ description: "ของ", quantity: "3", unit: "ใบ", unit_price: "107", outside_reason: "x" }]);
  record("U10 prices with VAT: committed before VAT", Number((await po(i.id)).committed_thb) === 300 && Number((await po(i.id)).total) === 321);
  await cancel(i.id, (await po(i.id)).lines[0].id, 1);
  const ix = await po(i.id);
  record("U11 and after a cancellation the parts still add up", Number(ix.subtotal) === 200 && Number(ix.vat_amount) === 14 && Number(ix.total) === 214, [ix.subtotal, ix.vat_amount, ix.total]);
  for (const [n, h, l, m] of [["a discount above the total", H(S, { discount_amount: "999" }), [L(pieces, 1, 1, { unit: "ชิ้น" })], /ส่วนลด/], ["no lines", H(S), [], /อย่างน้อย 1/], ["quantity 0", H(S), [L(pieces, 0, 1, { unit: "ชิ้น" })], /มากกว่า 0/], ["outside the plan without a reason", H(S), [{ description: "x", quantity: "1", unit_price: "1" }], /เหตุผล/], ["a cost of another project", H(S), [L(K, 1, 1)], /ไม่พบต้นทุน/], ["no supplier", H(null), [L(pieces, 1, 1)], /เลือก Supplier/], ["a negative price", H(S), [L(pieces, 1, -1, { unit: "ชิ้น" })], /ตัวเลข/], ["a date that isn't one", H(S, { expected_date: "2026-02-31" }), [L(pieces, 1, 1, { unit: "ชิ้น" })], /วันที่/]])
    await expectError(`U12 refused: ${n}`, () => save(p.id, h, l), m);
  await expectError("U13 the unit of a cost that is being bought can't change", async () => rpc("update_project_cost", pieces, (await costing(p.id)).costs.find((k) => k.id === pieces).version, cost("แผ่น", 40, 25, { unit: "กล่อง" }), "value", [{ line_id: p.line.line_id }], (await costing(p.id)).cost_revision), /เปลี่ยนหน่วย/);
  await rpc("update_project_cost", pieces, (await costing(p.id)).costs.find((k) => k.id === pieces).version, cost("แผ่น", 50, 25, { unit: "ชิ้น" }), "value", [{ line_id: p.line.line_id }], (await costing(p.id)).cost_revision);
  record("U14 its quantity can", Number((await buy(p.id)).costs.find((k) => k.id === pieces).left_quantity) === 46);
}

// --------------------------------------------------------------------------- another option, removing a cost, changing a set
{
  const p = await plain("O");
  const [a, b, c] = await add(p.id, [cost("ทาง A", 10, 100), cost("ทาง B", 5, 180, { unit: "กล่อง" }), cost("อื่น", 1, 50)], "value", [p.line]);
  const set = await saveSet(p.id, null, "ตู้", [[a, 1], [b, 2]], null);
  let t = await save(p.id, H(S), [L(a, 4, 100)]);
  await expectError("O1 a comparison without a choice can't be bought", () => issue(t), /ชุดเทียบราคา/);
  await choose(p.id, set, 1);
  t = { ...t, ...(await issue(t)) };
  const line = (await po(t.id)).lines[0].id;
  const rev = async () => (await costing(p.id)).cost_revision;
  const state = async () => j([await costing(p.id), await buy(p.id)]);
  const s = await state();
  const blocked = /ใบสั่งซื้อที่ใช้อยู่/;
  await expectError("O2 the old function: refused at the end of the command", async () => rpc("choose_cost_option", set, await rev(), 2), blocked);
  await expectError("O3 the old remove: refused", () => removeCost(p.id, a), blocked);
  await expectError("O4 the old set change: refused", () => saveSet(p.id, set, "ตู้", [[a, 1], [b, 2]], null), blocked);
  await db.exec("reset role; select set_config('test.uid', '', false); set role service_role;");
  await expectError("O5 a direct update of the option by the service role: refused", () => q(db, "update project_cost_sets_mf set chosen_option = 2 where id = $1", [set]), /ใบสั่งซื้อที่ใช้อยู่|permission denied/);
  await as(db, ADMIN);
  let e = null;
  try { await rpc("move_purchases_and_choose_option", set, await rev(), 2, [], id()); } catch (err) { e = err; }
  const need = JSON.parse(e?.detail ?? "[]");
  record("O6 the answer lists the lines to move", need.length === 1 && need[0].line_id === line && Number(need[0].quantity) === 4 && need[0].cost_unit === "ใบ", need);
  await expectError("O7 moved to the option that is left: refused", async () => rpc("move_purchases_and_choose_option", set, await rev(), 2, [{ line_id: line, to_cost_id: a, plan_quantity: "4" }], id()), /ต้นทุนที่นับอยู่/);
  await expectError("O8 outside the plan without a reason: refused", async () => rpc("move_purchases_and_choose_option", set, await rev(), 2, [{ line_id: line, to_cost_id: null }], id()), /เหตุผล/);
  record("O9 after every refusal nothing changed", s === (await state()));
  await rpc("move_purchases_and_choose_option", set, await rev(), 2, [{ line_id: line, to_cost_id: b, plan_quantity: "2" }], id());
  let g = await buy(p.id);
  const kb = g.costs.find((k) => k.id === b);
  record("O10 4 pieces are now 2 of 5 boxes", Number(kb.remaining_thb) === 540 && Number(kb.committed_thb) === 400 && !g.costs.some((k) => k.id === a), kb);
  record("O11 the paper is the same revision, the move is in the history", (await po(t.id)).revision_no === 0 && (await q(db, "select detail from purchase_events_mf where po_id = $1 and action = 'line_moved'", [t.id]))[0].detail.to === "ทาง B");
  await expectError("O12 moving a line that doesn't have to: refused", async () => rpc("move_purchases_and_remove_cost", c, "x", await rev(), [{ line_id: line, to_cost_id: b, plan_quantity: "1" }], id()), /ไม่ตรงกับใบสั่งซื้อล่าสุด/);
  await rpc("move_purchases_and_remove_cost", c, "ไม่ใช้", await rev(), [], id());
  record("O13 a cost nobody bought is removed as before", !(await costing(p.id)).costs.some((k) => k.id === c));
  await cancel(t.id, line, 2).then(() => 0);
  const rq = [b, "เลิก", await rev(), [{ line_id: line, to_cost_id: null, outside_reason: "ซื้อไปแล้ว" }], id()];
  await rpc("move_purchases_and_remove_cost", ...rq);
  record("O14 the cost removed, its line outside the plan", money(await buy(p.id)) === "0 200 200", money(await buy(p.id)));
  record("O15 the same click again: once", (await rpc("move_purchases_and_remove_cost", ...rq)).repeated === true);
  const [n1, n2] = await add(p.id, [cost("ใหม่ 1", 10, 10), cost("ใหม่ 2", 10, 12)], "value", [p.line]);
  const u = await make(p.id, H(S), [L(n1, 5, 10)]);
  const ul = (await po(u.id)).lines[0].id;
  await cancel(u.id, ul, 3);
  await rpc("move_purchases_and_save_cost_set", p.id, null, await rev(), "คู่ใหม่", [{ cost_id: n1, option_no: 1 }, { cost_id: n2, option_no: 2 }], 2, [{ line_id: ul, to_cost_id: n2, plan_quantity: "2" }], id());
  g = await buy(p.id);
  record("O16 a set that takes the cost out, moved after a part was cancelled", Number(g.costs.find((k) => k.id === n2).left_quantity) === 8, g.costs);
  await kill(u.id);
  await choose(p.id, (await costing(p.id)).sets.find((k) => k.name === "คู่ใหม่").id, 1);
  record("O17 a void PO holds nothing back", true);
}

// --------------------------------------------------------------------------- a PO that already has a document
let fileNo = 0;
async function file(p, type = "purchase_order", sha = (++fileNo).toString(16).padStart(64, "0")) {
  await as(db, "postgres");
  await q(db, "insert into storage.buckets (id, name) values ('project-docs', 'project-docs') on conflict do nothing");
  await q(db, "insert into storage.objects (bucket_id, name, metadata) values ('project-docs', $1, '{\"size\": 10}') on conflict do nothing", [`${p}/${sha}.pdf`]);
  await as(db, ADMIN);
  return { id: (await rpc("register_project_document", p, `f${fileNo}.pdf`, "application/pdf", 10, sha, type, null, null)).id, sha };
}
{
  const p = await plain("E1"), p2 = await plain("E2");
  const E = (no, f = null, x2 = {}) => H(S, { origin: "external", doc_no: no, doc_date: "2026-12-01", source_total: "107", document_id: f, ...x2 });
  const line = [{ description: "ของ", quantity: "1", unit: "ใบ", unit_price: "100", outside_reason: "x" }];
  const f = await file(p.id);
  const a = await make(p.id, E("AB 12", f.id), line);
  const ax = await po(a.id);
  record("E1 number, date, file and total come from the original", ax.doc_no === "AB 12" && ax.doc_date === "2026-12-01" && ax.document_id === f.id && Number(ax.source_total) === 107 && a.doc_no === "AB 12", ax);
  const dup = await save(p2.id, E("ab12"), line);
  await expectError("E2 the same number in another project: refused, it says where", () => issue(dup), /AB 12 ในโปรเจกต์/);
  record("E3 the draft is still there", (await po(dup.id)).status === "draft");
  const f2 = await file(p2.id, "other", f.sha);
  const dup2 = await save(p2.id, E("ZZ-1", f2.id), line);
  await expectError("E4 the same file under another number: refused", () => issue(dup2), /AB 12/);
  record("E5 and the file keeps its type", (await q(db, "select doc_type from project_documents_mf where id = $1", [f2.id]))[0].doc_type === "other");
  record("E6 the same number of another supplier is another paper", !!(await make(p2.id, { ...E("AB12"), supplier_id: S2 }, line)));
  await expectError("E7 a file in use can't be archived", () => rpc("archive_project_document", f.id, "x"), /AB 12/);
  await expectError("E8 or change its type", () => rpc("set_project_document_type", f.id, "other", "x"), /AB 12/);
  await revise(a.id, again(ax, { source_total: "214" }), [same(ax.lines[0], { quantity: "2" })]);
  record("E9 a corrected paper with the same number: the same original", Number((await po(a.id)).source_total) === 214 && (await q(db, "select count(*) n from supplier_documents_mf where doc_no = 'AB 12'"))[0].n == 1);
  await expectError("E10 another number is another paper", async () => revise(a.id, again(await po(a.id), { doc_no: "AB 13" }), (await po(a.id)).lines.map((l) => same(l, { unit_price: "1" }))), /เลขที่เอกสารเปลี่ยนไม่ได้/);
  await kill(a.id);
  const back = await issue({ id: dup2.id, version: dup2.version });
  record("E11 after the void the paper is free, a new original replaces the old one", back.doc_no === "ZZ-1" && (await q(db, "select count(*) n from supplier_documents_mf where sha256 = $1 and voided_at is null", [f.sha]))[0].n == 1);
  record("E12 the void PO still shows its paper", (await po(a.id)).doc_no === "AB 12");
  record("E13 the 'other' file became a PO file, with history", (await q(db, "select doc_type from project_documents_mf where id = $1", [f2.id]))[0].doc_type === "purchase_order" && (await q(db, "select count(*) n from project_document_events_mf where document_id = $1", [f2.id]))[0].n == 1);
  const bad = await save(p.id, E("X-1", null, { source_total: "500" }), line);
  record("E14 a total that doesn't match the paper needs a reason", (await po(bad.id)).issues.some((k) => k.code === "source_total"));
  const none = await save(p.id, H(S, { origin: "external" }), line);
  await expectError("E15 number, date and total are needed", () => issue(none), /ต้องมีเลขที่/);
  const sq = await file(p.id, "supplier_quote");
  await expectError("E16 a file of another kind: refused", async () => issue(await save(p.id, E("X-2", sq.id), line)), /ไม่ใช่ใบสั่งซื้อ/);
  await expectError("E17 a file of another project: refused", () => save(p.id, E("X-3", f2.id), line), /ไม่ได้อยู่ในโปรเจกต์/);
  await as(db, "postgres");
  const bill = (await q(db, "insert into supplier_documents_mf (supplier_id, kind, doc_no, doc_date, currency, total) values ($1, 'bill', 'B-1', '2026-12-01', 'THB', 1) returning id", [S]))[0].id;
  await expectError("E18 the database refuses an original of another kind", () => q(db, "update purchase_orders_mf set source_document_id = $1 where id = $2", [bill, back.id]), /เปลี่ยนเลขที่|violates/);
  await expectError("E19 or a second PO in force on one original", () => q(db, `insert into purchase_orders_mf (project_id, supplier_id, origin, status, issued_at, supplier_snapshot, source_document_id, version) select project_id, supplier_id, 'external', 'issued', now(), '{}', source_document_id, 1 from purchase_orders_mf where id = $1`, [back.id]), /purchase_orders_mf_source_uq/);
  await as(db, ADMIN);
  for (const type of ["purchase_order", "supplier_bill"]) {
    const g = await file(p.id, type);
    await expectError(`E20 ${type}: never a sales quotation`, () => rpc("link_project_document", g.id, p.quote), /ฝั่งต้นทุน/);
  }
  await expectError("E21 an unknown type: refused", () => rpc("register_project_document", p.id, "x.pdf", "application/pdf", 10, "f".repeat(64), "nonsense", null, null), /ประเภทเอกสาร/);
}

// --------------------------------------------------------------------------- Codex review round 1
{ // P1-01: whatever is cancelled, discount and VAT never go below zero and the parts add up
  const p = await plain("R1");
  const out = (quantity, unit_price) => ({ description: "ของ", quantity: String(quantity), unit: "ใบ", unit_price: String(unit_price), outside_reason: "x" });
  const sums = async (x3) => { const v3 = await po(x3); return { v3, c: ["gross_amount", "subtotal", "vat_amount", "total"].map((k) => Math.round(v3[k] * 100)), com: Math.round(v3.committed_thb * 100) }; };
  const a = await make(p.id, H(S, { vat_mode: "inclusive", discount_amount: "0.01" }), [out(1, "0.01"), out(1, "0.01")]);
  await cancel(a.id, (await po(a.id)).lines[1].id, 1);
  const r = await sums(a.id);
  record("X1 the case of the review: 0.01 + VAT 0 = 0.01, not VAT -0.01", r.c.join(" ") === "1 1 0 1", r.c);
  let seed = 11, bad = null, steps = 0;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 70 && !bad; i++) {
    const mode = ["inclusive", "inclusive", "exclusive", "none"][rnd(4)], rate = mode === "none" ? "0" : ["7", "10", "0", "100", "6.25"][rnd(5)];
    const lines = Array.from({ length: 1 + rnd(5) }, () => out([1, 2, 3, 0.5, 0.333, 7][rnd(6)], (rnd(3) ? rnd(30) : rnd(100000)) / 100));
    const gross = lines.reduce((n, l) => n + Math.floor(Math.round(l.quantity * 1000) * Math.round(l.unit_price * 100) / 1000), 0);
    const t = await make(p.id, H(S, { vat_mode: mode, vat_rate: rate, discount_amount: (rnd(gross + 1) / 100).toFixed(2) }), lines);
    for (let k = 0; k < 4 && !bad; k++) {
      const { v3, c: [g, sub, vat, tot], com } = await sums(t.id);
      const all = v3.lines.every((l) => Number(l.cancelled_quantity) === 0), net = v3.lines.reduce((n, l) => n + Math.round(l.net * 100), 0);
      const after = Math.round(v3.lines.reduce((n, l) => n + Math.round(l.line_total * 100), 0) - v3.discount_amount * 100);
      if (vat < 0 || sub < 0 || g < (mode === "inclusive" ? tot : sub) || sub + vat !== tot || com !== sub || v3.lines.some((l) => l.net < 0 || Number(l.net) > Number(l.line_total))
        || (all && (net !== sub || (mode === "inclusive" ? tot !== after : sub !== after)))) bad = { mode, rate, v3 };
      steps++;
      const open = v3.lines.filter((l) => Number(l.open_quantity) > 0), l = open[rnd(open.length)];
      const n = rnd(2) ? Number(l.open_quantity) : Math.max(0.001, Math.floor(l.open_quantity * 500) / 1000);
      if (open.length === 1 && n === Number(l.open_quantity)) break;
      await cancel(t.id, l.id, n);
    }
    await kill(t.id);
  }
  record(`X2 70 random POs, ${steps} states: gross >= after discount >= before VAT >= 0, VAT >= 0, parts add up, committed = before VAT`, !bad && steps > 120, bad ?? steps);
}
{ // P1-02: a file becomes a PO file only under the rules of the documents tab
  const p = await plain("R2");
  const E = (no, f, x2 = {}) => H(S, { origin: "external", doc_no: no, doc_date: "2026-12-01", source_total: "107", document_id: f, ...x2 });
  const line = [{ description: "ของ", quantity: "1", unit: "ใบ", unit_price: "100", outside_reason: "x" }];
  const type = async (f) => (await q(db, "select doc_type from project_documents_mf where id = $1", [f]))[0].doc_type;
  const extraction = async (f, method, status, quotation = null, age = "0") => { await as(db, "postgres"); const r = (await q(db, `insert into document_extractions_mf (document_id, method, status, quotation_id, created_at) values ($1, $2, $3, $4, now() - $5::interval) returning id`, [f, method, status, quotation, age]))[0].id; await as(db, ADMIN); return r; };
  const f = await file(p.id, "other"), sold = await rpc("save_quotation_draft", null, p.id, "จากไฟล์", { doc_no: "QT-FILE", vat_mode: "none", discount_amount: "0" }, [{ description: "งาน", quantity: "1", unit_price: "5" }]);
  await extraction(f.id, "excel", "applied", sold.id);
  await rpc("link_project_document", f.id, sold.id);
  await rpc("link_project_document", f.id, null); // unlinked, the sales quotation is still in use
  const d1 = await save(p.id, E("X2-1", f.id), line);
  await expectError("X3 issue with the file of a sales quotation in use: refused, it says which", () => issue(d1), /QT-FILE/);
  record("X4 nothing changed: type, draft, no original", (await type(f.id)) === "other" && (await po(d1.id)).status === "draft" && (await q(db, "select count(*) n from supplier_documents_mf where doc_no = 'X2-1'"))[0].n == 0);
  const o = await make(p.id, E("X2-2", null), line), ox = await po(o.id);
  await expectError("X5 the same through a revision: refused", () => revise(o.id, again(ox, { document_id: f.id }), ox.lines.map((l) => same(l))), /QT-FILE/);
  await rpc("void_quotation", sold.id, "ไม่ใช้");
  record("X6 once that quotation is void it can be issued", (await issue(d1)).doc_no === "X2-1" && (await type(f.id)) === "purchase_order");
  const f2 = await file(p.id, "other"), read = await extraction(f2.id, "ai", "extracted"), run = await extraction(f2.id, "ai", "pending");
  const d2 = await save(p.id, E("X2-3", f2.id), line);
  await expectError("X7 a read by AI is running: wait", () => issue(d2), /ด้วย AI/);
  await expectError("X8 the same in the documents tab", () => rpc("set_project_document_type", f2.id, "supplier_bill", "x"), /ด้วย AI/);
  await as(db, "postgres");
  await q(db, "update document_extractions_mf set created_at = now() - interval '16 minutes' where id = $1", [run]);
  await as(db, ADMIN);
  await issue(d2);
  const ev = (await q(db, "select detail from project_document_events_mf where document_id = $1", [f2.id]))[0]?.detail;
  record("X9 a read that never ended doesn't block; the unused result is set aside, with history", (await q(db, "select status from document_extractions_mf where id = $1", [read]))[0].status === "discarded" && ev?.discarded_reads === 1 && ev.to === "purchase_order", ev);

  // R2-02: a read that never ended is over once the file is a PO or a bill; AI never reads one
  const one = async (x3) => (await q(db, "select status, error, result, est_cost_usd cost from document_extractions_mf where id = $1", [x3]))[0];
  const finish = (x3) => rpc("ai_finish_read", x3, { items: [] }, 10, 5, 0.01);
  const reserve = (f4) => rpc("ai_reserve_read", f4, id(), "gpt-test", 0.05, 1);
  const mode = async (m) => { await as(db, "postgres"); await q(db, "update runtime_settings_mf set ai_extract_mode = $1", [m]); await as(db, ADMIN); };
  const age = async (x3) => { await as(db, "postgres"); await q(db, "update document_extractions_mf set created_at = now() - interval '16 minutes' where id = $1", [x3]); await as(db, ADMIN); };
  const dead = await one(run);
  record("X35 the read that never ended has failed, and it is in the history", dead.status === "failed" && /หมดเวลา/.test(dead.error) && ev?.expired_reads === 1, [dead, ev]);
  await mode("live");
  const pdf = async () => { const f4 = await file(p.id, "other"); await as(db, "postgres"); await q(db, "update project_documents_mf set file_kind = 'pdf', mime_type = 'application/pdf' where id = $1", [f4.id]); await as(db, ADMIN); return f4.id; };
  for (const [no, name, turn] of [["X36", "issue as the paper of a PO", async (f4) => issue(await save(p.id, E("X2-4", f4), line))], ["X37", "the documents tab, to a bill", (f4) => rpc("set_project_document_type", f4, "supplier_bill", "x")]]) {
    const f4 = await pdf(), x4 = (await reserve(f4)).extraction_id;
    await age(x4);
    await turn(f4);
    const late = await finish(x4), kept = await one(x4);
    record(`${no} ${name}: a late answer is not stored, its reserve stays counted`, late.status === "failed" && late.repeated === true && kept.status === "failed" && kept.result === null && Number(kept.cost) === 0.05, [late, kept]);
    await expectError(`${no} and it can't be read again, also not directly`, () => reserve(f4), /อ่านด้วย AI ไม่ได้/);
  }
  const f5 = await pdf(), x5 = (await reserve(f5)).extraction_id;
  await age(x5);
  await rpc("set_project_document_type", f5, "sales_quote", "x");
  record("X38 a type that AI may read: nothing changes for its read", (await finish(x5)).status === "extracted");
  await mode("off");
}
{ // P1-03 + P2-03: the file of an earlier revision is still that paper; a void PO keeps the paper it had
  const p = await plain("R3"), p2 = await plain("R3b");
  const E = (no, f, x2 = {}) => H(S, { origin: "external", doc_no: no, doc_date: "2026-12-01", source_total: "107", document_id: f, ...x2 });
  const line = [{ description: "ของ", quantity: "1", unit: "ใบ", unit_price: "100", outside_reason: "x" }];
  const A = await file(p.id), B = await file(p.id);
  const a = await make(p.id, E("X3-A", A.id), line), ax = await po(a.id);
  await revise(a.id, again(ax, { document_id: B.id }), ax.lines.map((l) => same(l)));
  const here = await save(p.id, E("X3-B", A.id), line), A2 = await file(p2.id, "purchase_order", A.sha), there = await save(p2.id, E("X3-C", A2.id), line);
  await expectError("X10 the file of Rev. 0 under another number, same project: refused", () => issue(here), /X3-A/);
  await expectError("X11 and in another project", () => issue(there), /X3-A ในโปรเจกต์/);
  await expectError("X12 the old file can't be archived while that PO is in force", () => rpc("archive_project_document", A.id, "x"), /X3-A/);
  const o = await make(p.id, E("X3-D", null), line), ox = await po(o.id);
  await expectError("X13 nor be put on another PO by a revision", () => revise(o.id, again(ox, { document_id: A.id }), ox.lines.map((l) => same(l))), /ใบอื่นแล้ว/);
  const bx = await po(a.id);
  await revise(a.id, again(bx, { document_id: A.id }), bx.lines.map((l) => same(l)));
  await revise(a.id, again(await po(a.id), { document_id: B.id }), bx.lines.map((l) => same(l)));
  record("X14 its own PO may go back to it and forth again", (await po(a.id)).document_id === B.id);
  const last = await po(a.id);
  await kill(a.id);
  const again2 = await make(p.id, E("X3-A", B.id), line), a2 = await po(again2.id); // exactly the same paper: the same original
  await as(db, "postgres");
  record("X15 after the void the same paper is the same original", (await q(db, "select count(distinct source_document_id) n from purchase_orders_mf where id = any($1)", [[a.id, again2.id]]))[0].n == 1);
  await as(db, ADMIN);
  const C = await file(p.id);
  await revise(again2.id, again(a2, { document_id: C.id, doc_date: "2026-12-24", source_total: "214" }), a2.lines.map((l) => same(l, { quantity: "2" })));
  const dead = await po(a.id), list = (await buy(p.id)).orders.find((k) => k.id === a.id);
  record("X16 the void PO still shows its own date, total and file", ["doc_no", "doc_date", "source_total", "document_id", "file_name"].every((k) => j(dead[k]) === j(last[k]) && j(list[k]) === j(last[k])) && dead.status === "void", [dead, last].map((k) => [k.doc_date, k.source_total, k.file_name]));
  record("X17 and the one in force the new ones", (({ doc_date, source_total, document_id }) => doc_date === "2026-12-24" && Number(source_total) === 214 && document_id === C.id)(await po(again2.id)));
  await expectError("X18 the old files are still taken by that original", () => issue(here), /X3-A/);
  await kill(again2.id);
  record("X19 void again: an old file is free for another paper", (await issue(here)).doc_no === "X3-B");
  await expectError("X20 and then taken by that one", () => issue(there), /X3-B/);
}
{ // P1-04, P2-01, P2-02: units
  const p = await plain("R4");
  const [k, k2, k3] = await add(p.id, [cost("ชิ้นงาน", 40, 25, { unit: "ชิ้น" }), cost("ค่าแรง", 30, 900, { unit: "คน-วัน" }), cost("อีกทาง", 40, 30, { unit: "ชิ้น" })], "value", [p.line]);
  const box = (n, plan, x2 = {}) => L(k, n, 100, { unit: "กล่อง", plan_quantity: String(plan), factor_confirmed: true, ...x2 });
  const used = async (c = k) => Number((await buy(p.id)).costs.find((z) => z.id === c)?.used);
  const a = await make(p.id, H(S), [box(2, 20)]);
  await cancel(a.id, (await po(a.id)).lines[0].id, 1);
  let ax = await po(a.id);
  const was = [await used(), ax.total];
  await expectError("X21 another unit after a part was cancelled: refused", () => revise(a.id, again(ax), [same(ax.lines[0], { unit: "ชิ้น", quantity: "20", plan_quantity: "20" })]), /เปลี่ยนหน่วย.*ยกเลิกไปแล้ว 1 กล่อง/);
  await expectError("X22 or a lump sum", () => revise(a.id, again(ax), [same(ax.lines[0], { basis: "amount", quantity: "200", unit: "งาน", route: "service", factor_confirmed: true })]), /เปลี่ยนหน่วยหรือวิธีคิดราคาไม่ได้/);
  record("X23 nothing changed: 10 still ordered", was[0] === 10 && (await used()) === 10 && (await po(a.id)).total === was[1]);
  await revise(a.id, again(ax), [same(ax.lines[0], { quantity: "3", plan_quantity: "30", factor_confirmed: true })]);
  record("X24 the quantity can change in the same unit: 2 boxes open = 20", (await used()) === 20);
  const b = await make(p.id, H(S), [box(1, 4)]), bx = await po(b.id);
  await revise(b.id, again(bx), [same(bx.lines[0], { unit: "ชิ้น", quantity: "4", plan_quantity: "4" })]);
  record("X25 with nothing cancelled the unit can change", (await po(b.id)).lines[0].unit === "ชิ้น" && (await used()) === 24);
  await expectError("X26 the same unit, other quantity, 'confirmed', on a draft: refused", () => save(p.id, H(S), [L(k, 3, 25, { unit: " ชิ้น ", plan_quantity: "12", factor_confirmed: true })]), /จำนวนไม่เท่ากัน/);
  await expectError("X27 or with no unit on a cost without one", async () => { const [n] = await add(p.id, [cost("ไม่มีหน่วย", 5, 1, { unit: "" })], "value", [p.line]); await save(p.id, H(S), [L(n, 3, 1, { unit: "", plan_quantity: "1", factor_confirmed: true })]); }, /จำนวนไม่เท่ากัน/);
  const cx = await po(b.id);
  await expectError("X28 or on a revision of an ordinary line", () => revise(b.id, again(cx), [same(cx.lines[0], { quantity: "3", plan_quantity: "12", factor_confirmed: true })]), /จำนวนไม่เท่ากัน/);
  await expectError("X29 or on a line added by a revision", () => revise(b.id, again(cx), [same(cx.lines[0]), L(k, 3, 25, { unit: "ชิ้น", plan_quantity: "12", factor_confirmed: true })]), /จำนวนไม่เท่ากัน/);
  await expectError("X30 the unit of a cost in a draft can't change under it", async () => {
    await save(p.id, H(S), [L(k3, 3, 30, { unit: "ชิ้น" })]);
    await rpc("update_project_cost", k3, (await costing(p.id)).costs.find((z) => z.id === k3).version, cost("อีกทาง", 40, 30, { unit: "กล่อง" }), "value", [{ line_id: p.line.line_id }], (await costing(p.id)).cost_revision);
  }, /ฉบับร่าง/);
  // the exception: a line that a change of the plan moved here
  const m = await make(p.id, H(S), [L(k3, 6, 30, { unit: "ชิ้น" })]), ml = (await po(m.id)).lines[0].id;
  await rpc("move_purchases_and_remove_cost", k3, "ไม่ใช้", (await costing(p.id)).cost_revision, [{ line_id: ml, to_cost_id: k, plan_quantity: "3" }], id());
  let mx = await po(m.id);
  record("X31 moved: 6 pieces now cover 3 of the other cost", Number(mx.lines[0].plan_quantity) === 3 && (await used()) === 27);
  await expectError("X32 its revision without confirming: refused", () => revise(m.id, again(mx), [same(mx.lines[0], { unit_price: "31" })]), /จำนวนไม่เท่ากัน/);
  await revise(m.id, again(mx), [same(mx.lines[0], { quantity: "8", plan_quantity: "4", factor_confirmed: true })]);
  record("X33 confirmed: the move is kept", (await used()) === 28);
  const w = await make(p.id, H(S), [L(k2, 13500, 1, { basis: "amount", plan_quantity: "15", unit: "งาน", route: "service" })]), wx = await po(w.id);
  await revise(w.id, again(wx), [same(wx.lines[0], { quantity: "15000" })]);
  record("X34 a lump sum with another value covers the same work", (await used(k2)) === 15);
}

// --------------------------------------------------------------------------- lifecycle limits
{
  const p = await plain("Z");
  const [k] = await add(p.id, [cost("ของ", 1, 100)], "value", [p.line]);
  await confirmAll(p.id);
  await rpc("confirm_project_budget", p.id, (await rpc("get_budget_preview", p.id)).token, "ทดสอบ", {}, id());
  let t = await save(p.id, H(S), [L(k, 1, 100)]);
  record("Z1 budget confirmed, price and quantity as planned: no reason needed", (await po(t.id)).issues.length === 0 && !!(await issue(t, null)));
  record("Z2 the budget and the costing don't move", (await rpc("get_budget_preview", p.id)).diff.changed === false && Number((await buy(p.id)).budget.total_cost) === 100);
  const rest = await save(p.id, H(S), [{ description: "x", quantity: "1", unit_price: "1", outside_reason: "x" }]);
  await q(db, "update projects_mf set status = 'cancelled' where id = $1", [p.id]);
  await expectError("Z3 a cancelled project: no new PO", () => issue(rest, "x"), /ยกเลิกแล้ว/);
  record("Z4 a draft can be dropped without a reason", !!(await rpc("void_purchase_order", rest.id, rest.version, null, id())));
}

// --------------------------------------------------------------------------- rights: read from the catalogue, so a forgotten one shows
await as(db, "postgres");
const TABLES = ["request_log_mf", "purchase_counters_mf", "supplier_document_files_mf", "suppliers_mf", "supplier_documents_mf", "purchase_orders_mf", "purchase_order_lines_mf", "purchase_order_versions_mf", "purchase_events_mf"];
const newTables = (await q(db, "select relname, relrowsecurity r from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace")).filter((t) => !s0.some((y) => y.k.startsWith(`c ${t.relname}.`)));
record("P1 the new tables are the expected ones, RLS on", newTables.length === TABLES.length && newTables.every((t) => t.r && TABLES.includes(t.relname)), newTables);
const grants = await q(db, "select table_name t, grantee g, privilege_type p from information_schema.table_privileges where table_name = any($1) and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')", [TABLES]);
record("P2 the only right on them: the signed-in user may SELECT (rows: admin only)", grants.every((g) => g.g === "authenticated" && g.p === "SELECT" && !["request_log_mf", "purchase_counters_mf", "supplier_document_files_mf"].includes(g.t)) && grants.length === 6, grants);
const fns = (await q(db, `select p.proname n, p.prosecdef d, p.prorettype::regtype::text t, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('service_role', p.oid, 'execute') s, p.proconfig::text c from pg_proc p where pronamespace = 'public'::regnamespace`)).filter((f) => !had.includes(f.n));
const APP = ["save_supplier", "save_purchase_order", "issue_purchase_order", "revise_purchase_order", "cancel_po_remaining", "void_purchase_order", "move_purchases_and_choose_option", "move_purchases_and_remove_cost", "move_purchases_and_save_cost_set", "get_project_purchasing", "get_purchase_order"];
record("P3 new functions: none for anon or the service role, only the app's own for a signed-in user", fns.length === 37 && fns.every((f) => !f.a && !f.s && f.u === APP.includes(f.n) && /search_path/.test(f.c)), fns.filter((f) => f.a || f.s || f.u !== APP.includes(f.n)).map((f) => f.n).concat(fns.length));
const calls = [["save_supplier", [null, null, { name: "x" }, id()]], ["save_purchase_order", [P.id, null, null, H(S), [], id()]], ["issue_purchase_order", [o1.id, 1, "x", id()]], ["revise_purchase_order", [o1.id, 1, {}, [], "x", id()]], ["cancel_po_remaining", [x2.lines[0].id, 1, "1", "x", id()]], ["void_purchase_order", [o1.id, 1, "x", id()]], ["move_purchases_and_choose_option", [id(), 1, 1, [], id()]], ["move_purchases_and_remove_cost", [K, "x", 1, [], id()]], ["move_purchases_and_save_cost_set", [P.id, null, 1, "x", [], 1, [], id()]], ["get_project_purchasing", [P.id]], ["get_purchase_order", [o1.id]]];
for (const [who, name] of [[STAFF, "staff"], [OUTSIDER, "an account outside the allowlist"], ["anon", "anon"]]) {
  await as(db, who);
  for (const [fn, args] of calls) await expectError(`P4 ${name}: ${fn} refused`, () => rpc(fn, ...args), /Admin|permission denied/);
  for (const t of TABLES) {
    let n;
    try { n = Number((await q(db, `select count(*) n from ${t}`))[0].n); } catch (e) { n = /permission denied/.test(e.message) ? 0 : e.message; }
    record(`P5 ${name}: sees nothing in ${t}`, n === 0, String(n));
  }
}
await as(db, ADMIN);
await expectError("P6 the admin can't write directly either", () => q(db, "update purchase_orders_mf set total = 1"), /permission denied/);
await db.exec("reset role; select set_config('test.uid', '', false); set role service_role;");
await expectError("P7 nor the service role", () => q(db, "update purchase_order_lines_mf set quantity = 1"), /permission denied/);
await as(db, "postgres");
await expectError("P8 history can't be changed, not even by the owner", () => q(db, "update purchase_order_versions_mf set reason = 'x'"), /แก้ไขหรือลบไม่ได้/);
await expectError("P9 nor events", () => q(db, "delete from purchase_events_mf"), /แก้ไขหรือลบไม่ได้/);
await expectError("P10 nor a PO deleted", () => q(db, "delete from purchase_orders_mf where id = $1", [o1.id]), /ลบไม่ได้/);
await expectError("P11 nor a line of an issued PO", () => q(db, "delete from purchase_order_lines_mf where po_id = $1", [o1.id]), /ลบไม่ได้/);
await expectError("P12 nor its number changed", () => q(db, "update purchase_orders_mf set doc_no = 'x' where id = $1", [o1.id]), /เปลี่ยนเลขที่/);

// --------------------------------------------------------------------------- the SQL gives the numbers of the approved formula (GPT/phase-3b-plan.md 3.1), at random
{
  await as(db, ADMIN);
  const p = await plain("Q");
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const [k] = await add(p.id, [cost("สุ่ม", 97, 33.33)], "value", [p.line]);
  const live = [];
  let bad = null;
  for (let i = 0; i < 60 && !bad; i++) {
    const act = rnd(4);
    if (act < 2 || !live.length) {
      const qn = 1 + rnd(9), t = await make(p.id, H(S, { vat_mode: "none" }), [L(k, qn, (1 + rnd(9999)) / 100), L(k, 1, 5)]);
      live.push({ id: t.id, q: qn, c: 0 });
    } else if (act === 2) {
      const t = live[rnd(live.length)];
      if (t.c < t.q) { t.c++; await cancel(t.id, (await po(t.id)).lines[0].id, 1); }
    } else await kill(live.splice(rnd(live.length), 1)[0].id);
    const g = (await buy(p.id)), used = live.reduce((n, t) => n + t.q - t.c + 1, 0), left = Math.max(0, 97 - used);
    const all = await Promise.all(live.map((t) => po(t.id)));
    const com = all.flatMap((t) => t.lines).reduce((n, l) => n + Math.round(Math.round(l.quantity * l.unit_price * 100) * (l.quantity - l.cancelled_quantity) / l.quantity + 1e-6), 0);
    if (Number(g.costs[0].left_quantity) !== left || Math.round(g.remaining_thb * 100) !== Math.round((323301 * left) / 97 + 1e-6) || Math.round(g.committed_thb * 100) !== com) bad = { i, left, g: g.costs[0], com };
  }
  record("Q1 60 random steps: left, remaining and committed as the formula", !bad, bad);
}

// --------------------------------------------------------------------------- rollback
await as(db, "postgres");
await expectError("B1 rollback refuses once anything was recorded", () => db.exec(ROLLBACK), /Rollback aborted/);
await db.exec("rollback");
{
  const n = new PGlite();
  await n.exec(read("tests/projects_phase1/baseline.sql"));
  await n.exec("alter table products_mf add column if not exists model text, add column if not exists cost_thb numeric(12,2), add column if not exists unit text");
  await n.exec(STORAGE_STUB);
  for (const m of PREVIOUS) await n.exec(m);
  const z = j(await shape(n));
  await n.exec(MIGRATION);
  await n.exec(ROLLBACK);
  record("B2 rollback leaves exactly what was there", z === j(await shape(n)));
  await n.exec(MIGRATION);
  record("B3 and the migration can be applied again", true);
}

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.ok ? "" : `\n      ${r.detail}`}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
