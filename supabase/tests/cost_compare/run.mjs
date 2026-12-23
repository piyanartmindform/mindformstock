// DB tests — Phase 3A-2 (price comparison, supplier price replacement, effect of a sales revision).
// In-memory Postgres (PGlite); never connects to any Supabase project.
//
//   node supabase/tests/cost_compare/run.mjs
//   WITH_3A2=1 node supabase/tests/cost_mapping/run.mjs     (Phase 3A-1 expectations with this migration on top)
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const PREVIOUS = ["20261219000000_projects_phase1", "20261220000000_quotations_phase2a", "20261221000000_documents_phase2b", "20261222000000_documents_phase2c",
  "20261223000000_smart_import", "20261224000000_ai_reading", "20261225000000_cost_mapping"].map((m) => read(`migrations/${m}.sql`));
const MIGRATION = read("migrations/20261226000000_cost_compare.sql");
const ROLLBACK = read("rollback/20261226000000_cost_compare_rollback.sql");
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

let migrated = false;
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
// as the app sends it: with the revision of its screen. PREVIOUS app: none (rev = null leaves the argument out)
const add = async (p, costs, method, lines, rev, req = crypto.randomUUID()) => rpc("save_project_costs", p, costs, method, lines.map((l) => ({ line_id: l.line_id })), req, ...(rev === null || !migrated ? [] : [rev ?? (await costing(p)).cost_revision])).then((r) => r.ids);
const removeCost = async (p, id, rev) => rpc("remove_project_cost", id, "ทดสอบ", ...(rev === null ? [] : [rev ?? (await costing(p)).cost_revision]));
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
const status = async (id) => (await q(db, "select status from supplier_quotes_mf where id = $1", [id]))[0].status;
const states = (c) => c.lines.map((l) => l.status).join(" ");
// lines + overhead + leftover = total = the counted costs, always
const sat = (xs) => xs.reduce((s, x) => s + Math.round(Number(x) * 100), 0) / 100;
const invariant = (c) => near(sat([...c.lines.map((l) => l.cost), c.central_cost, c.orphan_cost]), c.total_cost) && near(sat(c.costs.filter((x) => x.counted).map((x) => x.amount_thb)), c.total_cost);

// --------------------------------------------------------------------------- migration on data made by 3A-1
const LINES = [{ item_code: "A-01", description: "ตู้ A", quantity: "1", unit_price: "100000" }, { item_code: "B-01", description: "ตู้ B", quantity: "4", unit_price: "20000" }, { item_code: "C-01", description: "โต๊ะ", quantity: "2", unit_price: "10000" }];
const P = await project("M", LINES);
let [A, B, C] = (await costing(P.id)).lines;
const old1 = await supplier(P.id, { name: "Supplier A", doc_no: "SQ-1", discount: "1000", vat: "exclusive" }, [{ item_code: "S1", description: "ตู้ W1", quantity: "2", unit_price: "10000" }, { item_code: "S2", description: "ตู้ W2", quantity: "4", unit_price: "9000" }]);
const [w1, w2] = await add(P.id, [sup(old1.items[0])], "value", [A]).then(async (x) => [...x, ...(await add(P.id, [sup(old1.items[1])], "value", [B]))]);
const lab = (await add(P.id, [labour("ติดตั้ง", 5000)], "value", [A, B, C]))[0];
await confirmAll(P.id);
const strip = ({ sets, ...c }) => j({ ...c, costs: c.costs.map(({ counted, supplier_status, compare_set_id, option_no, ...x }) => x), lines: c.lines.map(({ undecided, ...l }) => l) });
const before = await costing(P.id);
await as(db, "postgres");
await db.exec(MIGRATION);
migrated = true;
await as(db, ADMIN);
let c = await costing(P.id);
record("M1 costs, shares, profit and completeness made by 3A-1 are identical after the migration", strip(before) === strip(c) && c.is_complete && c.sets.length === 0 && invariant(c));
await as(db, "postgres");
await db.exec(MIGRATION);
await as(db, ADMIN);
record("M2 can be re-run", strip(before) === strip(await costing(P.id)));

// --------------------------------------------------------------------------- comparison sets
const other = await supplier(P.id, { name: "Supplier B", doc_no: "QB-7" }, [{ description: "Cabinet W2", quantity: "4", unit_price: "8000" }, { description: "ค่าขนส่ง", quantity: "1", unit_price: "1500" }]);
const total0 = c.total_cost;
const amountOf = async (id) => (await costing(P.id)).costs.find((x) => x.id === id).amount_thb;
const S = await saveSet(P.id, null, "ตู้ B", [[w2, 1]], 1);
c = await costing(P.id);
record("S1 a set around a cost in use changes no number and asks for nothing", near(c.total_cost, total0) && c.is_complete && c.sets[0].chosen_option === 1 && invariant(c));
const alt = await add(P.id, other.items.map((i) => sup(i, { compare_set_id: S, option_no: "2" })), "value", [B]);
c = await costing(P.id);
record("S2 a second supplier added as option 2 is NOT counted: total, profit and completeness stay", near(c.total_cost, total0) && c.is_complete && c.costs.length === 5 && c.costs.filter((x) => x.counted).length === 3 && invariant(c));
record("S3 and is no 'several suppliers on one line' warning", !c.warnings.some((w) => w.code === "multi_supplier"));
const revision = c.cost_revision;
await choose(P.id, S, 2);
c = await costing(P.id);
record("S4 choosing option 2 swaps the cost (33,500 for the old one) and asks only that line again", near(c.total_cost, Number((total0 - (await amountOf(w2)) + 33500).toFixed(2))) && states(c) === "complete stale complete" && !c.is_complete && invariant(c), [c.total_cost, states(c)]);
await expectError("S5 a choice from an outdated screen is refused", () => choose(P.id, S, 1, revision), /เปลี่ยนไประหว่าง/);
await expectError("S6 an option without costs is refused", () => choose(P.id, S, 3), /ไม่มีต้นทุน/);
await expectError("S7 a cost in one set can't join another", () => saveSet(P.id, null, "x", [[w2, 1]], 1), /ชุดเทียบราคาอื่น/);
await expectError("S8 the same cost twice", () => saveSet(P.id, S, "x", [[w2, 1], [w2, 2]], 1), /ซ้ำ/);
await expectError("S9 option number must be 1-9", () => saveSet(P.id, S, "x", [[w2, 12]], null), /1–9/);
await expectError("S10 a name is needed", () => saveSet(P.id, null, " ", [[lab, 1]], 1), /ตั้งชื่อ/);
await expectError("S11 costs can't be added to an unknown set", () => add(P.id, [labour("x", 1, { compare_set_id: crypto.randomUUID(), option_no: "1" })], "value", [A]), /ไม่พบชุด/);
await confirmAll(P.id);
await rpc("update_project_cost", w2, 1, { quantity: "3", import_cost: "na", confirmed: true }, "value", [{ line_id: B.line_id }], (await costing(P.id)).cost_revision);
c = await costing(P.id);
record("S12 editing an option that isn't chosen changes nothing confirmed; it stays in the set", c.is_complete && c.costs.find((x) => x.id === w2).option_no === 1 && invariant(c));
await removeCost(P.id, alt[1]);
record("S13 removing PART of the chosen option asks for the line again", states(await costing(P.id)) === "complete stale complete");
await removeCost(P.id, alt[0]);
c = await costing(P.id);
record("S14 the chosen option ran empty: the choice is open again and flagged, never a silent zero cost", c.sets[0].chosen_option === null && c.lines[1].undecided && !c.is_complete && c.warnings[0].code === "undecided" && c.warnings[0].set_id === S && invariant(c), c.warnings);
await expectError("S15 a line whose price isn't chosen can't be confirmed", () => check(P.id, c.lines[1], "x"), /ยังไม่ได้เลือก/);
await saveSet(P.id, S, "ตู้ B", [], null);
c = await costing(P.id);
record("S16 ending the set: its cost counts on its own again", c.sets.length === 0 && c.costs.find((x) => x.id === w2).counted && !c.costs.find((x) => x.id === w2).compare_set_id && invariant(c));
const two = await add(P.id, [labour("เจ้า 1", 700), labour("เจ้า 2", 600)], "central", []);
await confirmAll(P.id);
const S2 = await saveSet(P.id, null, "ขนส่ง", [[two[0], 1], [two[1], 2]], null);
c = await costing(P.id);
record("S17 an overhead set without a choice: nothing of it counted, overhead not confirmed", near(c.central_cost, 0) && c.central_pending && !c.is_complete && c.complete_count === 3 && invariant(c));
await expectError("S18 overhead can't be confirmed before the choice", () => rpc("confirm_central_costs", P.id, c.cost_revision), /ยังไม่ได้เลือก/);
await choose(P.id, S2, 2);
await confirmAll(P.id);
c = await costing(P.id);
record("S19 after choosing and confirming: 600 counted, complete", near(c.central_cost, 600) && c.is_complete);
await removeCost(P.id, two[0]);
await removeCost(P.id, two[1]);
record("S20 a set with no costs left is closed", (await costing(P.id)).sets.length === 0);
await expectError("S21 and can't be used any more", () => choose(P.id, S2, 2), /ไม่มีต้นทุน/);
const P2 = await project("N", LINES);
await expectError("S22 a cost of another project is refused", () => saveSet(P2.id, null, "x", [[lab, 1]], 1), /นำออกแล้ว/);

// --------------------------------------------------------------------------- supplier price replacement
await confirmAll(P.id);
await rpc("update_project_cost", w2, 2, { quantity: "3", import_cost: "separate", confirmed: true, note: "หมายเหตุเดิม" }, "value", [{ line_id: B.line_id }]);
await confirmAll(P.id);
const h = { supplier_name: "supplier a ", doc_no: "SQ-1", currency: "THB", vat_mode: "exclusive", vat_rate: "7", discount_amount: "500", supersedes_id: old1.id };
let docNo = 0;
async function importQuote(p, header, lines) {
  const sha = String(++docNo).padStart(64, "0");
  await q(db, "insert into storage.objects (bucket_id, name, metadata) values ('project-docs', $1, '{\"size\": 100}')", [`${p}/${sha}.csv`]);
  const doc = (await rpc("register_project_document", p, "r.csv", "text/csv", 100, sha, "supplier_quote")).id;
  const r = await rpc("import_supplier_quote_from_document", doc, header, lines);
  return { id: r.supplier_quote_id, items: await q(db, "select * from supplier_quote_items_mf where supplier_quote_id = $1 order by line_no", [r.supplier_quote_id]) };
}
const NEW = [{ item_code: "S2", description: "ตู้ W2", quantity: "6", unit_price: "9500" }, { item_code: "S1", description: "ตู้ W1", quantity: "2", unit_price: "12000" }, { description: "ของใหม่", quantity: "1", unit_price: "10" }];
await expectError("R1 the same number without 'replaces' is still a duplicate", () => importQuote(P.id, { ...h, supersedes_id: "" }, NEW), /แทนที่ฉบับเดิม|แล้ว/);
await expectError("R2 another supplier can't replace it", () => importQuote(P.id, { ...h, supplier_name: "คนอื่น" }, NEW), /รายเดียวกัน/);
await expectError("R3 a quote of another project can't be replaced", () => importQuote(P2.id, h, NEW), /โปรเจกต์นี้/);
c = await costing(P.id);
const n1 = await importQuote(P.id, h, NEW);
record("R4 the new price comes in as a draft with the same number; nothing changes yet", (await status(n1.id)) === "draft" && (await status(old1.id)) === "recorded" && strip(c) === strip(await costing(P.id)));
await expectError("R5 a second replacement of the same quote is refused", () => importQuote(P.id, h, NEW), /อยู่แล้ว/);
await expectError("R6 the plain 'record' button (older app) can't skip the matching", () => rpc("record_supplier_quote", n1.id), /ตรวจการจับคู่/);
await expectError("R7 every cost on the old price must be answered", () => replace(P.id, n1.id, [pair(w1, n1.items[1])]), /ครบทุกต้นทุน/);
await expectError("R8 no foreign cost", () => replace(P.id, n1.id, [pair(w1, n1.items[1]), pair(w2, n1.items[0]), pair(lab, null)]), /ครบทุกต้นทุน/);
await expectError("R9 one new line for two costs refused", () => replace(P.id, n1.id, [pair(w1, n1.items[0]), pair(w2, n1.items[0])]), /รายการเดียว/);
await expectError("R10 a line of another quote refused", () => replace(P.id, n1.id, [pair(w1, other.items[0]), pair(w2, n1.items[0])]), /ไม่ได้อยู่ในฉบับใหม่/);
await expectError("R11 more than the new quote has is refused", () => replace(P.id, n1.id, [pair(w1, n1.items[1], 3), pair(w2, n1.items[0], 3)]), /มากกว่าจำนวน/);
await expectError("R12 from an outdated screen refused", () => replace(P.id, n1.id, [pair(w1, n1.items[1]), pair(w2, n1.items[0], 3)], undefined, 1), /เปลี่ยนไประหว่าง/);
record("R13 every refused attempt left the old price in charge", (await status(n1.id)) === "draft" && (await status(old1.id)) === "recorded" && strip(c) === strip(await costing(P.id)));
const net = await rpc("get_supplier_quote_net", n1.id);
let r = await replace(P.id, n1.id, [pair(w1, n1.items[1]), pair(w2, n1.items[0], 3)]);
c = await costing(P.id);
const x1 = c.costs.find((x) => x.id === w1), x2 = c.costs.find((x) => x.id === w2);
record("R14 both costs moved to the new price at once (same cost, same lines, note and import state)", r.moved === 2 && r.kept === 0 && x1.supplier_quote_id === n1.id && x2.supplier_quote_id === n1.id && near(x1.unit_cost, 12000) &&
  x2.note === "หมายเหตุเดิม" && x2.import_cost === "separate" && near(x2.quantity, 3) && x2.shares[0].line_id === B.line_id && invariant(c));
record("R15 amounts = the new quote after its own discount; 3 of 6 = half", near(x1.amount_thb, net[1].net) && near(x2.amount_thb, Math.round(net[0].net * 50) / 100), [net, x1.amount_thb, x2.amount_thb]);
record("R16 old kept as history, new recorded; the lines ask to be confirmed again, the others don't", (await status(old1.id)) === "superseded" && (await status(n1.id)) === "recorded" && states(c) === "stale stale complete", states(c));
await expectError("R17 pressing again does nothing twice", () => replace(P.id, n1.id, []), /ฉบับร่าง/);
await expectError("R18 a replaced price can't be cancelled", () => rpc("void_supplier_quote", old1.id, "x"), /ถูกแทนที่/);
await expectError("R19 or newly used", () => add(P.id, [sup(old1.items[0])], "value", [A]), /ตรวจและบันทึกแล้ว/);
const offered = await rpc("get_cost_supplier_items", P.id);
record("R20 replaced lines are not offered any more", !offered.some((i) => i.supplier_quote_id === old1.id) && offered.filter((i) => i.supplier_quote_id === n1.id).length === 3);
await expectError("R21 the number is unique again", () => importQuote(P.id, { ...h, supersedes_id: "" }, NEW), /แล้ว/);
// second replacement: one line gone
const n2 = await importQuote(P.id, { ...h, doc_no: "SQ-2", supersedes_id: n1.id }, [NEW[0]]);
await confirmAll(P.id);
r = await replace(P.id, n2.id, [pair(w1, null), pair(w2, n2.items[0], 3)]);
c = await costing(P.id);
record("R22 a cost without a new line keeps the old price and is flagged", r.kept === 1 && near(c.costs.find((x) => x.id === w1).unit_cost, 12000) && c.warnings.some((w) => w.code === "superseded_price" && w.cost_id === w1) && states(c) === "stale stale complete" && invariant(c), c.warnings);
const v = c.costs.find((x) => x.id === w1).version;
await rpc("update_project_cost", w1, v, { quantity: "1", import_cost: "na", confirmed: true }, "value", [{ line_id: A.line_id }]);
const locked = (await rpc("get_cost_supplier_items", P.id)).find((i) => i.supplier_quote_id === n1.id);
record("R23 it can still be edited, and its old line is known to the edit screen", near((await costing(P.id)).costs.find((x) => x.id === w1).quantity, 1) && locked.superseded && locked.used_by === w1);
const hist = await q(db, "select detail from project_cost_events_mf where cost_id = $1 and detail ? 'replaced_by_quote' order by id", [w2]);
record("R24 the history has the price before and after", hist.length === 2 && near(hist[0].detail.before.unit_cost, 9000) && near(hist[0].detail.after.unit_cost, 9500));
// currencies
const usd = await supplier(P2.id, { name: "Overseas", currency: "USD" }, [{ description: "top", quantity: "2", unit_price: "100" }]);
let [N1] = (await costing(P2.id)).lines;
const [top] = await add(P2.id, [sup(usd.items[0], { fx_rate: "33.5", fx_date: "2026-12-01" })], "value", [N1]);
const usd2 = await supplier(P2.id, { name: "Overseas", currency: "USD", status: "draft", supersedes: usd.id }, [{ description: "top", quantity: "2", unit_price: "110" }]);
await replace(P2.id, usd2.id, [pair(top, usd2.items[0])]);
let t = (await costing(P2.id)).costs[0];
record("R25 same currency: the rate stays 33.50 (220 USD = 7,370)", near(t.amount_thb, 7370) && t.fx_date === "2026-12-01");
const cny = await supplier(P2.id, { name: "Overseas", currency: "CNY", status: "draft", supersedes: usd2.id }, [{ description: "top", quantity: "2", unit_price: "700" }]);
await expectError("R26 another currency needs its own rate", () => replace(P2.id, cny.id, [pair(top, cny.items[0])]), /อัตราแลกเปลี่ยน CNY/);
await replace(P2.id, cny.id, [pair(top, cny.items[0])], ["4.8", "2026-12-20"]);
t = (await costing(P2.id)).costs[0];
record("R27 1,400 CNY x 4.80 = 6,720", near(t.amount_thb, 6720) && t.currency === "CNY");
// an option that isn't chosen follows its supplier's new price too
const alt2 = await supplier(P2.id, { name: "Rival" }, [{ description: "top", quantity: "2", unit_price: "3000" }]);
const S3 = await saveSet(P2.id, null, "หน้าโต๊ะ", [[top, 1]], 1);
const [rival] = await add(P2.id, [sup(alt2.items[0], { compare_set_id: S3, option_no: "2" })], "value", [N1]);
await confirmAll(P2.id);
const alt3 = await supplier(P2.id, { name: "Rival", status: "draft", supersedes: alt2.id }, [{ description: "top", quantity: "2", unit_price: "2500" }]);
await replace(P2.id, alt3.id, [pair(rival, alt3.items[0])]);
c = await costing(P2.id);
record("R28 a new price for the option not chosen: shown there, total and confirmations unchanged", near(c.costs.find((x) => x.id === rival).amount_thb, 5000) && near(c.total_cost, 6720) && c.is_complete && invariant(c));
const draftOnly = await supplier(P2.id, { name: "Rival", status: "draft", supersedes: alt3.id }, [{ description: "top", quantity: "2", unit_price: "1" }]);
await rpc("void_supplier_quote", draftOnly.id, "นำเข้าผิดไฟล์");
record("R29 cancelling the draft leaves the current price in use", (await status(alt3.id)) === "recorded" && near((await costing(P2.id)).costs.find((x) => x.id === rival).amount_thb, 5000));

// --------------------------------------------------------------------------- outdated screens (Codex review of PR 12)
{
  const P3 = await project("O", LINES);
  const [L1, L2] = (await costing(P3.id)).lines;
  const [a, b] = await add(P3.id, [labour("เจ้า A", 1000), labour("เจ้า B", 900)], "value", [L1]);
  const old = (await costing(P3.id)).costs; // the previous app's screen, from before the comparison
  const oldEdit = (id) => rpc("update_project_cost", id, old.find((x) => x.id === id).version, { description: "แก้จากแอปเดิม", quantity: "3", unit_cost: "1", price_vat: "none" }, "value", [{ line_id: L1.line_id }]);
  const set = await saveSet(P3.id, null, "ติดตั้ง", [[a, 1], [b, 2]], 1);
  let seen = (await costing(P3.id)).cost_revision; // screen 1: option 2 isn't counted
  await choose(P3.id, set, 2); // screen 2
  const now = await costing(P3.id);
  const extra = labour("เพิ่มในทาง 2", 50, { compare_set_id: set, option_no: "2" });
  await expectError("O1 (finding 1) adding to option 2 from a screen where option 1 was in use is refused", () => add(P3.id, [extra], "value", [L1], seen), /เปลี่ยนไประหว่าง/);
  await expectError("O2 and so is a plain cost", () => add(P3.id, [labour("x", 1)], "value", [L1], seen), /เปลี่ยนไประหว่าง/);
  await expectError("O3 editing", () => rpc("update_project_cost", a, now.costs.find((x) => x.id === a).version, { description: "x", quantity: "1", unit_cost: "1", price_vat: "none" }, "value", [{ line_id: L1.line_id }], seen), /เปลี่ยนไประหว่าง/);
  await expectError("O4 removing", () => removeCost(P3.id, a, seen), /เปลี่ยนไประหว่าง/);
  await expectError("O5 the previous app (no revision) can't add into a comparison", () => add(P3.id, [extra], "value", [L1], null), /รุ่นเก่า/);
  await expectError("O6 or remove a cost that is in one", () => removeCost(P3.id, a, null), /รุ่นเก่า/);
  record("O14 (round 2) joining a comparison doesn't change a cost's version, so the version alone can't tell", [a, b].every((id) => now.costs.find((x) => x.id === id).version === old.find((x) => x.id === id).version));
  await expectError("O15 the previous app can't edit the cost now in use", () => oldEdit(b), /รุ่นเก่า/);
  await expectError("O16 or the one not in use", () => oldEdit(a), /รุ่นเก่า/);
  record("O7 every refused attempt changed nothing", j(now) === j(await costing(P3.id)));
  const req = crypto.randomUUID();
  seen = now.cost_revision;
  const first = await add(P3.id, [extra], "value", [L1], seen, req);
  const again = await add(P3.id, [extra], "value", [L1], seen, req);
  c = await costing(P3.id);
  record("O8 from a current screen it is saved; the same request sent twice still answers with the first save", first[0] === again[0] && c.costs.length === 3 && near(c.total_cost, 950));

  const oldQ = await supplier(P3.id, { name: "Sup O" }, [{ description: "ตู้", quantity: "1", unit_price: "5000" }]);
  const [k] = await add(P3.id, [sup(oldQ.items[0])], "value", [L2]);
  seen = (await costing(P3.id)).cost_revision; // screen 1 shows 5,000
  const newQ = await supplier(P3.id, { name: "Sup O", status: "draft", supersedes: oldQ.id }, [{ description: "ตู้", quantity: "1", unit_price: "6000" }]);
  await replace(P3.id, newQ.id, [pair(k, newQ.items[0])]); // screen 2
  const moved = await costing(P3.id);
  await expectError("O9 (finding 2) removing a cost from a screen that still shows the replaced price is refused", () => removeCost(P3.id, k, seen), /เปลี่ยนไประหว่าง/);
  await expectError("O10 also from the previous app, which sends no revision", () => removeCost(P3.id, k, null), /รุ่นเก่า/);
  record("O11 the cost and its new price are still there", j(moved) === j(await costing(P3.id)) && near(moved.costs.find((x) => x.id === k).amount_thb, 6000));
  await removeCost(P3.id, k);
  await expectError("O12 from a current screen it is removed, once", () => removeCost(P3.id, k), /นำออกแล้ว/);

  const [plain] = await add(P3.id, [labour("ทั่วไป", 10)], "value", [L2], null);
  const pv = (await costing(P3.id)).costs.find((x) => x.id === plain).version;
  await rpc("update_project_cost", plain, pv, { description: "ทั่วไป", quantity: "2", unit_cost: "10", price_vat: "none" }, "value", [{ line_id: L2.line_id }]);
  const ok = near((await costing(P3.id)).costs.find((x) => x.id === plain).amount_thb, 20);
  await removeCost(P3.id, plain, null);
  record("O13 the previous app still adds, edits and removes ordinary costs", ok && !(await costing(P3.id)).costs.some((x) => x.id === plain));

  c = await costing(P3.id);
  await rpc("update_project_cost", b, c.costs.find((x) => x.id === b).version, { description: "เจ้า B", quantity: "1", unit_cost: "910", price_vat: "none" }, "value", [{ line_id: L1.line_id }], c.cost_revision);
  record("O17 the current app still edits a cost in a comparison", near((await costing(P3.id)).costs.find((x) => x.id === b).amount_thb, 910));
  await saveSet(P3.id, set, "ติดตั้ง", [], null);
  await oldEdit(a);
  record("O18 once the comparison is ended it is an ordinary cost again, also for the previous app", near((await costing(P3.id)).costs.find((x) => x.id === a).amount_thb, 3));
}

// --------------------------------------------------------------------------- effect of a sales revision
record("I1 nothing to compare for a first quotation", (await rpc("get_revision_impact", P.quote)) === null);
await confirmAll(P.id);
c = await costing(P.id);
[A, B, C] = c.lines;
const rev = (await rpc("create_quotation_revision", P.quote)).id;
const its = await q(db, "select * from quotation_items_mf where quotation_id = $1 order by line_no", [rev]);
const keep = (i, extra = {}) => ({ item_code: i.item_code, description: i.description, unit: i.unit, quantity: i.quantity, unit_price: i.unit_price, discount_amount: "0", material_unit_price: null, labour_unit_price: null, line_id: i.line_id, ...extra });
await rpc("save_quotation_draft", rev, null, null, { doc_no: "QT-M", vat_mode: "none", discount_amount: "0" }, [keep(its[0]), keep(its[1], { quantity: "6" }), { description: "ชั้นวาง", quantity: "2", unit_price: "9000", line_id: null }]);
const imp = await rpc("get_revision_impact", rev);
const kinds = imp.lines.map((l) => l.kind).join(" ");
record("I2 preview of a draft: 1 same, 1 changed, 1 added, 1 removed, with today's cost per line", imp.preview && [...kinds.split(" ")].sort().join(" ") === "added changed removed same" &&
  near(imp.lines.find((l) => l.kind === "removed").cost, C.cost) && near(imp.lines.find((l) => l.kind === "changed").cost, B.cost), imp);
record("I3 value 200,000 -> 238,000; cost as the cost tab", near(imp.revenue_before, 200000) && near(imp.revenue_after, 238000) && near(imp.total_cost, c.total_cost));
record("I4 looking changed nothing", strip(c) === strip(await costing(P.id)));
await rpc("confirm_quotation", rev);
const after = await rpc("get_revision_impact", rev);
c = await costing(P.id);
record("I5 after confirming: the same comparison, and it agrees with the cost tab", !after.preview && near(after.revenue_before, 200000) && near(after.revenue_after, c.revenue) && near(after.total_cost, c.total_cost) &&
  after.lines.map((l) => l.kind).join(" ") === kinds && near(c.orphan_cost, after.lines.find((l) => l.kind === "removed").cost));

// --------------------------------------------------------------------------- permissions
const calls = [["save_cost_set($1, null, 0, 'x', '[]'::jsonb, null)", P.id], ["choose_cost_option($1, 0, 1)", S3], ["get_supplier_quote_net($1)", n2.id], ["replace_supplier_quote($1, 0, '[]'::jsonb)", n2.id], ["get_revision_impact($1)", rev]];
for (const [who, id] of [["staff", STAFF], ["outsider", OUTSIDER], ["anon", "anon"]]) {
  await as(db, id);
  let seen = 0, refused = 0;
  try { seen = (await q(db, "select * from project_cost_sets_mf")).length; } catch { /* no grant: fine */ }
  for (const [f, p] of calls) try { await q(db, `select ${f}`, [p]); } catch (e) { if (/Admin|permission denied/.test(e.message)) refused++; }
  record(`P1 ${who}: reads no comparison, every new function refused`, seen === 0 && refused === calls.length, `${seen} ${refused}`);
}
await as(db, ADMIN);
let denied = 0;
const internal = ["mf_counted_costs($1)", "mf_cost_matters($1)", "mf_cost_changed($1, $1)", "mf_cost_touched($1, $1)", "mf_cost_set_settle($1)", "mf_put_project_cost($1, null, '{}', null, null)", "mf_cost_revision($1)"];
for (const f of internal) try { await q(db, `select ${f}`, [P.id]); } catch (e) { if (/permission denied/.test(e.message)) denied++; }
for (const sql of ["update project_cost_sets_mf set name = 'x'", "delete from project_cost_sets_mf", "update supplier_quotes_mf set status = 'draft'"]) try { await q(db, sql); } catch (e) { if (/permission denied/.test(e.message)) denied++; }
record("P2 admin: internal helpers and direct writes refused", denied === internal.length + 3, denied);
await as(db, "postgres");
const open = await q(db, `select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '(cost|supplier_quote|revision_impact)' and has_function_privilege('anon', p.oid, 'execute')`);
record("P3 anon can execute none of the cost / supplier functions", open.length === 0, open);
record("P4 RLS on", (await q(db, "select relrowsecurity r from pg_class where relname = 'project_cost_sets_mf'"))[0].r);

// --------------------------------------------------------------------------- rollback
await expectError("B1 rollback refuses once sets or replacements exist", () => db.exec(ROLLBACK), /Rollback aborted/);
await db.exec("rollback");
{
  const d = new PGlite();
  await d.exec(read("tests/projects_phase1/baseline.sql"));
  await d.exec("alter table products_mf add column if not exists model text, add column if not exists cost_thb numeric(12,2), add column if not exists unit text");
  await d.exec(STORAGE_STUB);
  for (const m of PREVIOUS) await d.exec(m);
  const shape = async () => j([
    await q(d, "select p.proname, pg_get_function_identity_arguments(p.oid) a, md5(p.prosrc) h, p.proacl::text acl from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1, 2"),
    await q(d, "select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' order by 1, 2"),
    await q(d, "select conrelid::regclass::text t, conname, pg_get_constraintdef(oid) c from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2"),
    await q(d, "select indexname, indexdef from pg_indexes where schemaname = 'public' order by 1"),
    await q(d, "select tablename, policyname from pg_policies where schemaname = 'public' order by 1, 2")]);
  const s0 = await shape();
  await d.exec(MIGRATION);
  const changed = s0 !== (await shape());
  await d.exec(ROLLBACK);
  record("B2 rollback restores functions, rights, columns, constraints, indexes and policies exactly", changed && s0 === (await shape()));
  await d.exec(MIGRATION);
  record("B3 and the migration can be applied again", true);
}

for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.ok ? "" : `\n      ${x.detail}`}`);
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
