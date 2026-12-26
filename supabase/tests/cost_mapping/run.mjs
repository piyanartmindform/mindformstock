// DB tests — Phase 3A-1 Cost Mapping. In-memory Postgres (PGlite); never connects to any Supabase project.
//
//   node supabase/tests/cost_mapping/run.mjs
//
// Pre-existing quotations -> migration -> line ids; costs from 5 sources; one-to-many / many-to-one / overhead; double
// counting; VAT + bill discount + currency; revisions; permissions; no product/stock write; preview = database; rollback.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { register } from "node:module";
register("../../../tests/helpers/alias-hooks.mjs", import.meta.url);
const { splitAmount, manualNet, supplierNet } = await import("../../../src/lib/costing.ts");
const { toScaled } = await import("../../../src/lib/quotations.ts");

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const PREVIOUS = ["20261219000000_projects_phase1", "20261220000000_quotations_phase2a", "20261221000000_documents_phase2b",
  "20261222000000_documents_phase2c", "20261223000000_smart_import", "20261224000000_ai_reading"].map((m) => read(`migrations/${m}.sql`));
// WITH_3A2=1: the same expectations with Phase 3A-2 applied on top (nothing of 3A-1 may change)
const later = (dir, file) => (process.env.WITH_3A2 ? read(`${dir}/20261229000000_cost_compare${file}.sql`) : "");
const MIGRATION = read("migrations/20261225000000_cost_mapping.sql") + later("migrations", "");
const ROLLBACK = later("rollback", "_rollback") + read("rollback/20261225000000_cost_mapping_rollback.sql");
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
const near = (a, b) => Math.abs(Number(a) - b) < 0.001;

async function fresh() {
  const db = new PGlite();
  await db.exec(read("tests/projects_phase1/baseline.sql"));
  await db.exec("alter table products_mf add column if not exists model text, add column if not exists cost_thb numeric(12,2), add column if not exists unit text");
  await db.exec(STORAGE_STUB);
  for (const m of PREVIOUS) await db.exec(m);
  return db;
}
const saveQuote = (db, id, project, series, header, items) =>
  q(db, "select save_quotation_draft($1, $2, $3, $4::jsonb, $5::jsonb) r", [id, project, series, j(header), j(items)]).then((r) => r[0].r.id);
const costing = (db, p) => q(db, "select get_project_costing($1) r", [p]).then((r) => r[0].r);
const add = (db, p, costs, method, shares, req = crypto.randomUUID()) =>
  q(db, "select save_project_costs($1, $2::jsonb, $3, $4::jsonb, $5) r", [p, j(costs), method, j(shares), req]).then((r) => r[0].r);
const update = (db, id, v, cost, method, shares) =>
  q(db, "select update_project_cost($1, $2, $3::jsonb, $4, $5::jsonb) r", [id, v, j(cost), method, j(shares)]).then((r) => r[0].r);
const remove = (db, id, why = "ทดสอบ") => q(db, "select remove_project_cost($1, $2)", [id, why]);
const check = async (db, p, l, done, why = null, rev = null) =>
  q(db, "select set_cost_line_check($1, $2, $3, $4, $5, $6)", [p, l.line_id, l.quotation_id, rev ?? (await costing(db, p)).cost_revision, done, why]);
const central = async (db, p, rev = null) => q(db, "select confirm_central_costs($1, $2)", [p, rev ?? (await costing(db, p)).cost_revision]);
const L = (...lines) => lines.map((l) => ({ line_id: l.line_id }));
const items = (db, id) => q(db, "select * from quotation_items_mf where quotation_id = $1 order by line_no", [id]);
const back = (i) => ({ item_code: i.item_code, description: i.description, unit: i.unit, quantity: i.quantity, unit_price: i.unit_price,
  discount_amount: i.discount_amount, material_unit_price: i.material_unit_price, labour_unit_price: i.labour_unit_price, line_id: i.line_id });
// a recorded supplier quote, made directly (the import path has its own tests)
async function supplier(db, project, h, lines, status = "recorded") {
  await as(db, "postgres");
  const [s] = await q(db, `insert into supplier_quotes_mf (project_id, supplier_name, doc_no, currency, vat_mode, vat_rate, discount_amount, valid_until, status, recorded_at)
    values ($1, $2, $3, $4, $5, $6, $7, $8, 'draft', now()) returning id`,
    [project, h.name, h.doc_no ?? null, h.currency ?? "THB", h.vat ?? "exclusive", h.vat === "none" ? 0 : 7, h.discount ?? 0, h.valid ?? null]);
  await q(db, "select mf_supplier_quote_put_items($1, $2::jsonb)", [s.id, j(lines)]);
  await q(db, "select mf_supplier_quote_recalc($1)", [s.id]);
  await q(db, "update supplier_quotes_mf set status = $2 where id = $1", [s.id, status]);
  const its = await q(db, "select * from supplier_quote_items_mf where supplier_quote_id = $1 order by line_no", [s.id]);
  await as(db, ADMIN);
  return { id: s.id, items: its };
}
const sup = (item, extra = {}) => ({ source_type: "supplier", supplier_quote_item_id: item.id, quantity: String(item.quantity), import_cost: "na", confirmed: true, ...extra });
const manual = (type, description, quantity, unit_cost, extra = {}) => ({ source_type: type, description, quantity, unit_cost, price_vat: "none", ...extra });

// --------------------------------------------------------------------------- migration
const db = await fresh();
await as(db, ADMIN);
const P1 = (await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งานต้นทุน') returning id", [CUST_A]))[0].id;
const P2 = (await q(db, "insert into projects_mf (customer_id, name) values ($1, 'งานอื่น') returning id", [CUST_A]))[0].id;
const H = { doc_no: "QT-1", vat_mode: "exclusive", vat_rate: "7", discount_amount: "30000" };
const BOQ = [
  { item_code: "SF4.3-3FL", description: "ชุดตู้ A", unit: "ชุด", quantity: "1", unit_price: "320000", material_unit_price: "300000", labour_unit_price: "20000" },
  { item_code: "SF4.4-3FL", description: "ชุดตู้ B", unit: "ชุด", quantity: "1", unit_price: "260000" },
  { item_code: "B-01", description: "ตู้พื้น", unit: "ชุด", quantity: "4", unit_price: "25000" },
  { item_code: "C-01", description: "โต๊ะ", unit: "ตัว", quantity: "10", unit_price: "10000" },
];
const Q0 = await saveQuote(db, null, P1, "งานหลัก", H, BOQ);
await q(db, "select confirm_quotation($1)", [Q0]);
await as(db, "postgres");
await q(db, "insert into products_mf (name, model, cost_thb, current_stock) values ('ขาโต๊ะ', 'L1', 7400, 5), ('ไม่มีทุน', 'X', null, 3)");
const products = await q(db, "select * from products_mf where model in ('L1', 'X') order by model");
const snap = async () => j((await q(db, `select (select json_agg(t order by id) from (select id, status, subtotal, vat_amount, total from quotations_mf) t) q,
  (select json_agg(t order by id) from (select id, item_code, description, quantity, unit_price, line_total, material_unit_price from quotation_items_mf) t) i,
  (select json_agg(t order by id) from products_mf t) p, (select sum(value_before_vat) from project_values_mf) v`))[0]);
const before = await snap();
await db.exec(MIGRATION);
record("M1 applies on existing data; quotations, items, products and project value unchanged", before === (await snap()));
const ids0 = (await items(db, Q0)).map((i) => i.line_id);
record("M2 every existing line got its own permanent id", ids0.every(Boolean) && new Set(ids0).size === 4);
await db.exec(MIGRATION);
record("M3 can be re-run; ids stay", j(ids0) === j((await items(db, Q0)).map((i) => i.line_id)) && before === (await snap()));
{
  const d2 = await fresh();
  await as(d2, ADMIN);
  const p = (await q(d2, "insert into projects_mf (customer_id, name) values ($1, 'x') returning id", [CUST_A]))[0].id;
  const a = await saveQuote(d2, null, p, "s", H, BOQ);
  await q(d2, "select confirm_quotation($1)", [a]);
  await q(d2, "select create_quotation_revision($1)", [a]);
  await as(d2, "postgres");
  await expectError("M4 a set that already has two revisions stops the migration (nothing is guessed)", () => d2.exec(MIGRATION), /more than one revision/);
  await d2.exec("rollback");
  const cols = await q(d2, "select 1 from information_schema.columns where table_name = 'quotation_items_mf' and column_name = 'line_id'");
  record("M5 the stopped migration left nothing behind", cols.length === 0);
}

// --------------------------------------------------------------------------- sources, mapping, money
await as(db, ADMIN);
let c = await costing(db, P1);
let [A, B, C, D] = c.lines;
record("C1 no cost yet: revenue 750,000 = project value, lines share the bill discount exactly, all 'none'",
  near(c.revenue, 750000) && near(c.lines.reduce((s, l) => s + l.revenue * 100, 0) / 100, 750000) && c.lines.every((l) => l.status === "none") && c.complete_count === 0 && !c.is_complete, c.lines.map((l) => l.revenue));

const SA = await supplier(db, P1, { name: "Supplier A", doc_no: "SQ-1", valid: "2020-01-31", discount: "1000" }, [
  { item_code: "SF4.3", description: "ตู้ W1050", quantity: "2", unit_price: "25000" }, { item_code: "SF4.3", description: "ตู้ W1300", quantity: "3", unit_price: "27000" },
  { item_code: "SP4.4", description: "ตู้ W1000", quantity: "6", unit_price: "25000.33" }]);
const SB = await supplier(db, P1, { name: "Supplier B", doc_no: "PI-9", currency: "USD", vat: "none" }, [{ description: "Base cabinet", quantity: "4", unit_price: "290" }, { description: "Delivery fee", quantity: "1", unit_price: "10" }]);
const SI = await supplier(db, P1, { name: "Supplier VAT-in", vat: "inclusive" }, [{ description: "x", quantity: "3", unit_price: "35.67" }, { description: "y", quantity: "1", unit_price: "10.01" }]);
const SD = await supplier(db, P1, { name: "Draft" }, [{ description: "ร่าง", quantity: "1", unit_price: "1" }], "draft");
const SO = await supplier(db, P2, { name: "Other project" }, [{ description: "งานอื่น", quantity: "1", unit_price: "1" }]);

const req = crypto.randomUUID();
const two = await add(db, P1, [sup(SA.items[0]), sup(SA.items[1])], "value", L(A), req);
const again = await add(db, P1, [sup(SA.items[0]), sup(SA.items[1])], "value", L(A), req);
c = await costing(db, P1);
record("C2 one sales line <- many supplier lines in one save; the same request again adds nothing",
  two.ids.length === 2 && again.repeated && j(again.ids) === j(two.ids) && c.costs.length === 2 && c.lines[0].cost_count === 2 && c.lines[0].status === "open");
await add(db, P1, [sup(SA.items[2])], "value", L(B)); // supplier code SP4.4 matched by hand to BOQ SF4.4
c = await costing(db, P1);
const [aSub] = await q(db, "select subtotal from supplier_quotes_mf where id = $1", [SA.id]);
record("C3 using every line of a supplier quote = its subtotal after the bill discount, to the satang; a different code can be matched by hand",
  near(c.total_cost, Number(aSub.subtotal)) && c.warnings.some((w) => w.code === "labour_missing" && w.line_id === A.line_id) && c.lines[1].cost_count === 1 && c.costs[2].supplier_item_code === "SP4.4", [c.total_cost, aSub]);
await expectError("D1 the same supplier line twice is refused", () => add(db, P1, [sup(SA.items[0])], "value", L(B)), /ใช้ซ้ำไม่ได้/);
await expectError("D2 also inside one request (nothing saved)", () => add(db, P1, [sup(SI.items[0]), sup(SI.items[0])], "value", L(B)), /ใช้ซ้ำไม่ได้/);
record("D3 the failed batch left no row", (await costing(db, P1)).costs.length === 3);
await expectError("D4 supplier match must be confirmed", () => add(db, P1, [sup(SI.items[0], { confirmed: false })], "value", L(B)), /ยืนยันว่าตรวจการจับคู่/);
await expectError("D5 draft supplier price refused", () => add(db, P1, [sup(SD.items[0])], "value", L(B)), /ตรวจและบันทึกแล้ว/);
await expectError("D6 supplier line of another project refused", () => add(db, P1, [sup(SO.items[0])], "value", L(B)), /ไม่ได้อยู่ในโปรเจกต์นี้/);
await expectError("D7 more than the quoted quantity refused", () => add(db, P1, [sup(SI.items[0], { quantity: "3.001" })], "value", L(B)), /มากกว่าจำนวนในใบ/);
await expectError("D8 foreign currency needs a rate", () => add(db, P1, [sup(SB.items[0])], "value", L(C)), /อัตราแลกเปลี่ยน USD/);
await expectError("D9 and a rate date", () => add(db, P1, [sup(SB.items[0], { fx_rate: "33.5" })], "value", L(C)), /วันที่ของอัตรา/);
await expectError("D10 a supplier price used by a cost can't be cancelled", () => q(db, "select void_supplier_quote($1, 'x')", [SA.id]), /มีต้นทุนของโปรเจกต์ใช้ราคานี้อยู่/);

const usd = (await add(db, P1, [sup(SB.items[0], { fx_rate: "33.5", fx_date: "2026-12-22", import_cost: "missing" })], "value", L(C))).ids[0];
c = await costing(db, P1);
const uc = () => c.costs.find((x) => x.id === usd);
record("C4 USD: 4 x 290 x 33.50 = 38,860; 'import cost missing' is flagged", near(uc().amount_thb, 38860) && c.warnings.some((w) => w.code === "import_missing" && w.cost_id === usd));
await add(db, P1, [sup(SI.items[0]), sup(SI.items[1])], "equal", L(C, D));
c = await costing(db, P1);
const [iSub] = await q(db, "select subtotal from supplier_quotes_mf where id = $1", [SI.id]);
const inc = c.costs.filter((x) => x.supplier_quote_id === SI.id);
record("C5 VAT-inclusive supplier price is counted before VAT, exact", near(inc.reduce((s, x) => s + x.amount_thb * 100, 0) / 100, Number(iSub.subtotal)), [inc.map((x) => x.amount_thb), iSub]);

const lab = (await add(db, P1, [manual("labour", "ทีมติดตั้ง", "30", "900.01", { unit: "คน-วัน" })], "value", L(A, B, C))).ids[0];
const truck = (await add(db, P1, [manual("transport", "รถ 6 ล้อ", "2", "6955", { price_vat: "included", vat_rate: "7" })], "central", [])).ids[0];
c = await costing(db, P1);
const lc = c.costs.find((x) => x.id === lab);
record("C6 one cost on many sales lines is counted ONCE; shares add up exactly", near(lc.shares.reduce((s, x) => s + x.amount_thb * 100, 0) / 100, 27000.3) && lc.shares.length === 3);
record("C7 overhead: 2 x 6,955 incl. 7% VAT = 13,000 before VAT", near(c.central_cost, 13000));
const invariant = (x) => near(x.lines.reduce((s, l) => s + Math.round(l.cost * 100), 0) / 100 + x.central_cost + x.orphan_cost, x.total_cost) &&
  near(x.costs.reduce((s, k) => s + Math.round(k.amount_thb * 100), 0) / 100, x.total_cost) && near(x.profit, Number((x.revenue - x.total_cost).toFixed(2)));
record("C8 lines + overhead + leftover = total = sum of costs; profit = revenue - total", invariant(c), [c.total_cost, c.profit]);

// stock (owner decision D2)
const stock = (p, extra = {}) => ({ source_type: "stock", product_id: p.id, description: p.name, quantity: "10", unit_cost: "7000", price_vat: "excluded", vat_rate: "7", import_cost: "included", confirmed: true, ...extra });
await expectError("S1 stock cost must be confirmed", () => add(db, P1, [stock(products[0], { confirmed: false })], "value", L(D)), /ยืนยันราคาทุน/);
await expectError("S2 VAT basis must be stated", () => add(db, P1, [stock(products[0], { price_vat: "" })], "value", L(D)), /รวม VAT หรือไม่/);
await expectError("S3 import cost must be stated", () => add(db, P1, [stock(products[0], { import_cost: "" })], "value", L(D)), /รวมค่านำเข้า/);
await expectError("S4 whole units only", () => add(db, P1, [stock(products[0], { quantity: "1.5" })], "value", L(D)), /จำนวนเต็ม/);
const st = (await add(db, P1, [stock(products[0])], "value", L(D))).ids[0];
await add(db, P1, [stock(products[1], { quantity: "1", unit_cost: "50" })], "value", L(D));
c = await costing(db, P1);
let sc = c.costs.find((x) => x.id === st);
record("S5 the confirmed cost (7,000) is used, cost_thb (7,400) kept as reference; a product without cost_thb works",
  near(sc.amount_thb, 70000) && near(sc.ref_unit_cost, 7400) && c.costs.at(-1).ref_unit_cost === null && !c.warnings.some((w) => w.code === "stock_price_changed"));
await as(db, "postgres");
record("S6 products untouched: cost and stock balance as before", j(products) === j(await q(db, "select * from products_mf where model in ('L1', 'X') order by model")));
await q(db, "update products_mf set cost_thb = 7600 where model = 'L1'");
await as(db, ADMIN);
c = await costing(db, P1);
record("S7 a later change of cost_thb only raises a warning; the saved cost stays",
  c.warnings.some((w) => w.code === "stock_price_changed" && w.cost_id === st) && near(c.costs.find((x) => x.id === st).amount_thb, 70000));

// warnings
await add(db, P1, [sup(SB.items[1], { fx_rate: "33.5", fx_date: "2026-12-22" })], "value", L(D));
c = await costing(db, P1);
const has = (code, line) => c.warnings.some((w) => w.code === code && (!line || w.line_id === line.line_id));
record("W1 possible double counting is flagged: two suppliers / stock + supplier / transport also in a supplier quote",
  has("multi_supplier", C) && has("stock_and_supplier", D) && has("transport_twice"), c.warnings);
record("W2 an expired supplier price is flagged", has("supplier_expired"));
record("W3 'labour priced but no labour cost' (seen in C3) is gone once labour is added", !has("labour_missing"));
await add(db, P1, [stock(products[0], { quantity: "1" })], "value", L(D));
c = await costing(db, P1);
record("W4 the same product from stock twice is flagged", has("same_product"));
record("W5 invariant still holds", invariant(c));

// bad input
await expectError("V1 NaN refused", () => add(db, P1, [manual("other", "x", "NaN", "1")], "central", []), /ต้องเป็นตัวเลข/);
await expectError("V2 negative refused", () => add(db, P1, [manual("other", "x", "1", "-5")], "central", []), /ต้องเป็นตัวเลข/);
await expectError("V3 zero quantity refused", () => add(db, P1, [manual("other", "x", "0", "5")], "central", []), /มากกว่า 0/);
await expectError("V4 huge value refused with a message", () => add(db, P1, [manual("other", "x", "999999999", "999999999")], "central", []), /สูงเกินไป/);
await expectError("V5 no sales line chosen", () => add(db, P1, [manual("other", "x", "1", "5")], "value", []), /ยังไม่ได้เลือกรายการขาย/);
await expectError("V6 custom weight 0", () => add(db, P1, [manual("other", "x", "1", "5")], "custom", [{ line_id: A.line_id, weight: "0" }, { line_id: B.line_id, weight: "1" }]), /มากกว่า 0/);
await expectError("V7 the same sales line twice", () => add(db, P1, [manual("other", "x", "1", "5")], "equal", L(A, A)), /ซ้ำ/);
await expectError("V8 a sales line of another project", () => add(db, P2, [manual("other", "x", "1", "5")], "equal", L(A)), /ไม่อยู่ในใบเสนอราคา/);
await expectError("V9 the table refuses a second active use of a supplier line even without the function", async () => {
  await as(db, "postgres");
  await q(db, `insert into project_costs_mf (project_id, source_type, supplier_quote_item_id, description, quantity, unit_cost, price_vat, import_cost, amount, amount_thb, confirmed_at)
               select project_id, source_type, supplier_quote_item_id, description, quantity, unit_cost, price_vat, import_cost, amount, amount_thb, now() from project_costs_mf where id = $1`, [two.ids[0]]);
}, /project_costs_mf_supplier_item_once/);
await as(db, ADMIN);

// edit / remove
let r = await update(db, lab, 1, manual("labour", "ทีมติดตั้ง", "20", "900"), "custom", [{ line_id: A.line_id, weight: "70" }, { line_id: B.line_id, weight: "30" }]);
c = await costing(db, P1);
const byLine = Object.fromEntries(c.costs.find((x) => x.id === lab).shares.map((s) => [s.line_id, s.amount_thb]));
record("E1 edit: new amount split 70/30", r.version === 2 && near(byLine[A.line_id], 12600) && near(byLine[B.line_id], 5400), byLine);
await expectError("E2 an edit from a stale screen is refused", () => update(db, lab, 1, manual("labour", "x", "1", "1"), "central", []), /ถูกแก้ไขไปแล้ว/);
await expectError("E3 removing needs a reason", () => remove(db, lab, " "), /เหตุผล/);
const totalBefore = c.total_cost;
await remove(db, two.ids[1]);
c = await costing(db, P1);
record("E4 a removed cost is no longer counted but its row and reason stay", c.total_cost < totalBefore &&
  (await q(db, "select removed_reason from project_costs_mf where id = $1", [two.ids[1]]))[0].removed_reason === "ทดสอบ");
await expectError("E5 removing twice refused", () => remove(db, two.ids[1]), /ถูกนำออกแล้ว/);
await add(db, P1, [sup(SA.items[1], { quantity: "1" })], "value", L(A));
c = await costing(db, P1);
const a1 = (await q(db, "select get_cost_supplier_items($1) r", [P1]))[0].r.find((i) => i.id === SA.items[1].id);
record("E6 after removal the supplier line can be used again (1 of 3 = a third of its value)", near(c.costs.at(-1).amount_thb, Math.round((a1.net * 100) / 3) / 100) && a1.used_by === c.costs.at(-1).id, [a1.net, c.costs.at(-1).amount_thb]);
const ev = await q(db, "select action, count(*)::int n from project_cost_events_mf group by 1 order by 1");
record("E7 history of add / edit / remove", ev.some((e) => e.action === "edited" && e.n === 1) && ev.some((e) => e.action === "removed" && e.n === 1), ev);

// completeness
c = await costing(db, P1); [A, B, C, D] = c.lines;
for (const l of [A, B, C, D]) await check(db, P1, l, true);
c = await costing(db, P1);
record("K1 all lines complete, but 'import cost missing' keeps the project incomplete", c.complete_count === 4 && !c.is_complete);
await update(db, usd, 1, sup(SB.items[0], { fx_rate: "33.5", fx_date: "2026-12-22", import_cost: "separate" }), "value", L(C));
c = await costing(db, P1);
record("K2a that edit asks for the line again", !c.is_complete && c.complete_count === 3 && c.lines[2].status === "stale");
await check(db, P1, C, true);
record("K2b overhead added since the start still has to be confirmed", !(await costing(db, P1)).is_complete && (await costing(db, P1)).central_pending);
await central(db, P1);
c = await costing(db, P1);
record("K2 after stating it, the project is complete", c.is_complete && !c.central_pending);
const Px = await saveQuote(db, null, P2, "ชุดเปล่า", { doc_no: "QT-2", vat_mode: "none" }, [{ description: "งานฟรี", quantity: "1", unit_price: "0" }, { description: "งาน", quantity: "1", unit_price: "100" }]);
let c2 = await costing(db, P2);
record("K3 only a draft: no revenue, no profit number, no lines", c2.revenue === null && c2.profit === null && c2.lines.length === 0);
await q(db, "select confirm_quotation($1)", [Px]);
c2 = await costing(db, P2);
await expectError("K4 a line without cost needs a reason to be complete", () => check(db, P2, c2.lines[0], true), /ระบุเหตุผล/);
await check(db, P2, c2.lines[0], true, "ของแถม");
await expectError("K5 splitting by value with a zero-value line asks for another method", () => add(db, P2, [manual("other", "x", "1", "5")], "value", L(...c2.lines)), /เลือกวิธีอื่น/);
await add(db, P2, [manual("other", "x", "1", "5")], "value", L(c2.lines[0]));
record("K6 a single line always takes the whole cost, even with value 0", near((await costing(db, P2)).lines[0].cost, 5));
await expectError("K7 a line can't be checked through another project", () => check(db, P2, A, true), /โหลดหน้าใหม่/);

// --------------------------------------------------------------------------- revisions
const keepA = A.line_id;
const rev = (await q(db, "select create_quotation_revision($1) r", [Q0]))[0].r.id;
let ri = await items(db, rev);
record("R1 a revision keeps every permanent id", j(ri.map((i) => i.line_id)) === j(ids0));
await expectError("R2 an old client (no line_id) can't wipe the ids once costs exist",
  () => saveQuote(db, rev, null, null, H, ri.map(back).map(({ line_id, ...x }) => x)), /เวอร์ชันเก่า/);
await expectError("R3 one old line can't be matched to two new ones", () => saveQuote(db, rev, null, null, H, [back(ri[0]), back(ri[0])]), /หลายบรรทัด/);
await expectError("R4 a line of another set is refused", () => saveQuote(db, rev, null, null, H, [{ ...back(ri[0]), line_id: c2.lines[0].line_id }]), /ไม่ได้อยู่ในชุด/);
// Rev.1: A reordered + unchanged, B quantity changed, C description changed, D dropped, one new line
await saveQuote(db, rev, null, null, H, [{ ...back(ri[1]), quantity: "2" }, back(ri[0]), { ...back(ri[2]), description: "ตู้พื้น ใหม่" }, { description: "ชั้นวางของ", quantity: "1", unit_price: "5000", line_id: null }]);
await saveQuote(db, rev, null, null, H, (await items(db, rev)).map(back)); // saving again keeps them
ri = await items(db, rev);
record("R5 saving the draft again keeps ids; the new line has its own", ri[0].line_id === ids0[1] && ri[1].line_id === keepA && !ids0.includes(ri[3].line_id));
const c0 = await costing(db, P1);
record("R6 a draft changes nothing yet", c0.is_complete && near(c0.revenue, 750000));
await q(db, "select confirm_quotation($1)", [rev]);
c = await costing(db, P1);
const line = (id) => c.lines.find((l) => l.line_id === id);
record("R7 after confirming: unchanged = complete, changed quantity / text = stale, new = no cost",
  line(ids0[0]).status === "complete" && line(ids0[1]).status === "stale" && line(ids0[2]).status === "stale" && line(ri[3].line_id).status === "none", c.lines.map((l) => [l.item_code, l.status]));
const droppedCost = c0.lines.find((l) => l.line_id === ids0[3]).cost;
record("R8 the dropped line's cost still counts, flagged as leftover; total cost unchanged",
  near(c.orphan_cost, droppedCost) && near(c.total_cost, c0.total_cost) && has("orphan") && invariant(c) && !c.is_complete, [c.orphan_cost, droppedCost]);
const orphan = c.costs.find((x) => x.id === st);
record("R9 the leftover share still names the old line", orphan.shares[0].orphan && orphan.shares[0].item_code === "C-01");
r = await update(db, st, orphan.version, stock(products[0]), "equal", [{ line_id: ids0[3] }]);
record("R10 its price can be edited while still leftover", r.version === orphan.version + 1);
await expectError("R11 a dropped line can't be newly chosen", () => add(db, P1, [manual("other", "x", "1", "5")], "equal", [{ line_id: ids0[3] }]), /ไม่อยู่ในใบเสนอราคา/);
await update(db, st, r.version, stock(products[0]), "equal", [{ line_id: ri[3].line_id }]);
c = await costing(db, P1);
record("R12 moving it to the new line clears that leftover", near(line(ri[3].line_id).cost, 70000) && invariant(c));
await expectError("R13 checking with the old revision on screen is refused", () => check(db, P1, A, true), /โหลดหน้าใหม่/);
await q(db, "select confirm_quotation($1)", [Q0]);
c = await costing(db, P1);
record("R14 going back to the old revision restores its lines and value", near(c.revenue, 750000) && line(ids0[1]).status === "complete" && invariant(c));
await q(db, "select void_quotation($1, 'ทดสอบ')", [Q0]);
c = await costing(db, P1);
record("R15 no confirmed quotation: costs remain, profit is empty (never a loss of the whole cost)", c.revenue === null && c.profit === null && c.total_cost > 0 && c.lines.length === 0);

// import a file as the next revision of a set, with matches the admin confirmed
await as(db, ADMIN);
{
  const h = "a".repeat(64);
  await q(db, "insert into storage.objects (bucket_id, name, metadata) values ('project-docs', $1, '{\"size\": 100}')", [`${P2}/${h}.csv`]);
  const doc = (await q(db, "select register_project_document($1, 'r.csv', 'text/csv', 100, $2, 'sales_quote') r", [P2, h]))[0].r.id;
  const old = c2.lines;
  const res = (await q(db, "select import_quotation_from_document($1, $2, null, '{\"vat_mode\":\"none\"}'::jsonb, $3::jsonb) r",
    [doc, Px, j([{ description: "งาน (แก้ไข)", quantity: "1", unit_price: "120", line_id: old[1].line_id }, { description: "ใหม่", quantity: "1", unit_price: "1", line_id: null }])]))[0].r;
  const got = await items(db, res.quotation_id);
  record("R16 an imported revision keeps the confirmed match; the other line is new", got[0].line_id === old[1].line_id && !old.some((o) => o.line_id === got[1].line_id));
}

// --------------------------------------------------------------------------- any cost change asks for a new confirmation (Codex review)
{
  const g = await fresh();
  await g.exec(MIGRATION);
  await as(g, ADMIN);
  const pg = (await q(g, "insert into projects_mf (customer_id, name) values ($1, 'งานทวน') returning id", [CUST_A]))[0].id;
  const qg = await saveQuote(g, null, pg, "ชุดทวน", { doc_no: "QT-G", vat_mode: "none" },
    ["A", "B", "C"].map((d) => ({ description: d, quantity: "1", unit_price: "10000" })));
  await q(g, "select confirm_quotation($1)", [qg]);
  const state = async () => (await costing(g, pg)).lines.map((l) => l.status).join(" ");
  const lines = async () => (await costing(g, pg)).lines;
  const confirmAll = async () => { for (const l of await lines()) await check(g, pg, l, true, l.cost_count ? null : "ของแถม"); };
  const [ga, gb, gc] = await lines();
  const cost = (n, price = "100") => manual("labour", n, "1", price);
  const g1 = (await add(g, pg, [cost("แรง 1"), cost("แรง 2")], "equal", L(ga))).ids;
  const gShared = (await add(g, pg, [cost("แรงร่วม")], "equal", L(ga, gb))).ids[0];
  await confirmAll();
  record("G0 all three confirmed", (await state()) === "complete complete complete" && (await costing(g, pg)).is_complete, await state());
  await remove(g, g1[0]);
  record("G1 removing PART of a line's labour: that line must be confirmed again, the others stay", (await state()) === "stale complete complete" && !(await costing(g, pg)).is_complete, await state());
  await confirmAll();
  record("G2 confirming again makes it complete", (await state()) === "complete complete complete", await state());
  await update(g, g1[1], 1, cost("แรง 2", "50"), "equal", L(ga));
  record("G3 editing an amount", (await state()) === "stale complete complete", await state());
  await confirmAll();
  await add(g, pg, [cost("แรง 3")], "equal", L(gb));
  record("G4 adding a cost", (await state()) === "complete stale complete", await state());
  await confirmAll();
  await add(g, pg, [cost("แรง C")], "equal", L(gc));
  record("G5 adding a cost to a line confirmed as 'no cost'", (await state()) === "complete complete stale", await state());
  await confirmAll();
  await update(g, g1[1], 2, cost("แรง 2", "50"), "equal", L(gc));
  record("G6 moving a cost: both the old and the new line", (await state()) === "stale complete stale", await state());
  await confirmAll();
  await remove(g, gShared);
  record("G7 removing a shared cost: every line that shared it (A has no cost left)", (await state()) === "none stale complete", await state());
  // overhead belongs to no line: it has its own confirmation
  await confirmAll();
  record("G8 no overhead yet: nothing extra to confirm", (await costing(g, pg)).is_complete);
  const ov = (await add(g, pg, [cost("แรงส่วนกลาง 1"), cost("แรงส่วนกลาง 2")], "central", [])).ids;
  const okNow = async () => { const x = await costing(g, pg); return `${x.is_complete} ${x.central_pending} ${x.complete_count}`; };
  record("G9 adding overhead: project not complete, lines untouched", (await okNow()) === "false true 3", await okNow());
  await central(g, pg);
  record("G10 confirmed once", (await okNow()) === "true false 3", await okNow());
  await remove(g, ov[0]);
  record("G11 removing PART of the overhead labour", (await okNow()) === "false true 3", await okNow());
  await central(g, pg);
  await update(g, ov[1], 1, cost("แรงส่วนกลาง 2"), "equal", L(gb));
  record("G12 moving overhead to a line: both must be confirmed", (await okNow()) === "false true 2" && (await state()) === "complete stale complete", await okNow());
  await confirmAll();
  await central(g, pg);
  // a confirmation from a screen that shows older costs
  const seen = (await costing(g, pg)).cost_revision;
  const last = (await add(g, pg, [cost("เพิ่มโดยอีกคน")], "equal", L(gb))).ids[0];
  await expectError("G13 'complete' from an outdated screen is refused", () => check(g, pg, gb, true, null, seen), /เปลี่ยนไประหว่าง/);
  await expectError("G14 so is the overhead confirmation", () => central(g, pg, seen), /เปลี่ยนไประหว่าง/);
  record("G15 and the line stays unconfirmed", (await state()) === "complete stale complete", await state());
  await confirmAll();
  await expectError("G16 a refused edit reopens nothing (all or nothing)", () => update(g, last, 1, cost("x", "-1"), "equal", L(gb)), /ต้องเป็นตัวเลข/);
  record("G17 still complete", (await costing(g, pg)).is_complete);
  const reopened = await q(g, "select count(*)::int n from project_cost_events_mf where action = 'line_reopened' and detail ? 'cost_id'");
  record("G18 every reopening is in the history with its cost", reopened[0].n >= 8, reopened);
  await g.close();
}

// --------------------------------------------------------------------------- live preview = database
{
  let bad = 0, n = 0;
  const rnd = (m) => Math.floor(Math.random() * m);
  await as(db, ADMIN);
  const cur = (await costing(db, P2)).lines;
  for (let k = 0; k < 60; k++) {
    const qty = (rnd(90000) + 1) / 1000, unit = rnd(9000000) / 100, vat = ["excluded", "included", "none"][k % 3], w = [String((rnd(9999) + 1) / 100), String((rnd(9999) + 1) / 1000)];
    const id = (await add(db, P2, [manual("other", "สุ่ม", String(qty), String(unit), { price_vat: vat, vat_rate: "7" })], "custom", cur.map((l, i) => ({ line_id: l.line_id, weight: w[i] })))).ids[0];
    const x = (await costing(db, P2)).costs.find((y) => y.id === id);
    const net = manualNet(String(qty), String(unit), vat, "7");
    const parts = splitAmount(net, cur.map((l, i) => ({ line_id: l.line_id, weight: toScaled(w[i], 6) })));
    n++;
    if (Number(net) !== Math.round(x.amount_thb * 100) || x.shares.some((s) => Number(parts.get(s.line_id)) !== Math.round(s.amount_thb * 100))) bad++;
    await remove(db, id);
  }
  record(`T1 ${n} random costs: the form's preview equals the database to the satang`, bad === 0, `${bad} differ`);
  const [{ r: src }] = await q(db, "select get_cost_supplier_items($1) r", [P1]);
  c = await costing(db, P1);
  const wrong = c.costs.filter((x) => x.source_type === "supplier").filter((x) => {
    const i = src.find((y) => y.id === x.supplier_quote_item_id);
    return !i.used_by || Number(supplierNet(i.net, String(x.quantity), i.quantity, String(x.fx_rate), x.currency)) !== Math.round(x.amount_thb * 100);
  });
  record("T2 supplier preview (discount, VAT, part quantity, USD) equals the database; drafts are not offered", wrong.length === 0 && !src.some((i) => i.supplier_name === "Draft"), wrong);
}

// --------------------------------------------------------------------------- permissions
const TABLES = ["quotation_lines_mf", "project_costs_mf", "project_cost_shares_mf", "project_cost_checks_mf", "project_cost_events_mf"];
for (const [who, id] of [["staff", STAFF], ["outsider", OUTSIDER], ["anon", "anon"]]) {
  await as(db, id);
  let seen = 0;
  for (const t of TABLES) try { seen += (await q(db, `select * from ${t}`)).length; } catch { /* no grant: fine */ }
  record(`P1 ${who}: reads no cost row`, seen === 0);
  const calls = [["get_project_costing($1)", [P1]], ["get_cost_supplier_items($1)", [P1]], ["remove_project_cost($1, 'x')", [lab]],
    ["save_project_costs($1, '[]'::jsonb, 'central', '[]'::jsonb, gen_random_uuid())", [P1]],
    ["update_project_cost($1, 2, '{}'::jsonb, 'central', '[]'::jsonb)", [lab]], ["set_cost_line_check($1, $1, $1, 0, true, 'x')", [P1]], ["confirm_central_costs($1, 0)", [P1]]];
  let refused = 0;
  for (const [f, p] of calls) try { await q(db, `select ${f}`, p); } catch (e) { if (/Admin|permission denied/.test(e.message)) refused++; }
  record(`P2 ${who}: every function refused`, refused === calls.length, `${refused}/${calls.length}`);
}
await as(db, ADMIN);
let direct = 0;
for (const t of TABLES) for (const sql of [`delete from ${t}`, `update ${t} set ${t === "project_cost_shares_mf" ? "weight = 1" : t === "project_cost_checks_mf" ? "unit = 'x'" : t === "project_cost_events_mf" ? "detail = '{}'" : t === "quotation_lines_mf" ? "created_at = now()" : "amount_thb = 0"}`])
  try { await q(db, sql); } catch (e) { if (/permission denied/.test(e.message)) direct++; }
record("P3 admin can't write the tables directly", direct === TABLES.length * 2, direct);
let internal = 0;
for (const f of ["mf_project_sales_lines($1)", "mf_supplier_item_net($1)", "mf_project_cost_split($1)", "mf_project_cost_snapshot($1)", "mf_put_project_cost($1, null, '{}', null, null)", "mf_put_cost_shares($1, $1, 'central', '[]')", "mf_cost_touched($1, $1)", "mf_central_pending($1)", "mf_cost_revision($1)"])
  try { await q(db, `select ${f}`, [P1]); } catch (e) { if (/permission denied/.test(e.message)) internal++; }
record("P4 internal helpers can't be called by a client", internal === 9, internal);
await as(db, "postgres");
const rls = await q(db, "select relname from pg_class where relname = any($1) and not relrowsecurity", [TABLES]);
record("P5 RLS is on for every new table", rls.length === 0);

// --------------------------------------------------------------------------- rollback
await expectError("B1 rollback refuses while costs exist", () => db.exec(ROLLBACK), /Rollback aborted/);
await db.exec("rollback");
{
  const d3 = await fresh();
  await as(d3, ADMIN);
  const p = (await q(d3, "insert into projects_mf (customer_id, name) values ($1, 'x') returning id", [CUST_A]))[0].id;
  const a = await saveQuote(d3, null, p, "s", H, BOQ);
  await as(d3, "postgres");
  const defs = () => q(d3, "select proname, prosrc from pg_proc where proname in ('mf_quotation_put_items', 'create_quotation_revision', 'void_supplier_quote') order by 1").then(j);
  const d0 = await defs();
  await d3.exec(MIGRATION);
  await as(d3, ADMIN);
  await saveQuote(d3, a, null, null, H, BOQ);
  record("B2 between migration and app deploy the current app (no line_id) can still save drafts", (await items(d3, a)).every((i) => i.line_id));
  await as(d3, "postgres");
  await d3.exec(ROLLBACK);
  record("B3 unused: rollback restores the previous functions exactly", d0 === (await defs()));
  await as(d3, ADMIN);
  await saveQuote(d3, a, null, null, H, BOQ);
  record("B4 and quotations still work", (await items(d3, a)).length === 4);
  await as(d3, "postgres");
  await d3.exec(MIGRATION);
  record("B5 the migration applies again after a rollback", (await items(d3, a)).every((i) => i.line_id));
}

for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.ok ? "" : `\n      ${x.detail}`}`);
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
