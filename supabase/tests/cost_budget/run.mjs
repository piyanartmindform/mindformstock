// DB tests — Phase 3A-3 (confirming the cost budget). In-memory Postgres (PGlite); never connects to any Supabase project.
//
//   node supabase/tests/cost_budget/run.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const PREVIOUS = ["20261219000000_projects_phase1", "20261220000000_quotations_phase2a", "20261221000000_documents_phase2b", "20261222000000_documents_phase2c",
  "20261223000000_smart_import", "20261224000000_ai_reading", "20261225000000_cost_mapping", "20261229000000_cost_compare"].map((m) => read(`migrations/${m}.sql`));
const MIGRATION = read("migrations/20261230000000_cost_budget.sql");
const ROLLBACK = read("rollback/20261230000000_cost_budget_rollback.sql");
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
const sat = (xs) => xs.reduce((s, x) => s + Math.round(Number(x ?? 0) * 100), 0) / 100;
const preview = (p) => rpc("get_budget_preview", p);
const confirm = async (p, { token, note = null, keep = {}, req = crypto.randomUUID() } = {}) => rpc("confirm_project_budget", p, token ?? (await preview(p)).token, note, keep, req);
const budget = (id) => rpc("get_project_budget", id);
const count = async (p) => Number((await q(db, "select count(*) n from project_cost_budgets_mf where project_id = $1", [p]))[0].n);
// the parts of a difference add up to the difference of the totals, to the satang
const adds = (d) => near(sat(d.costs.map((x) => (x.new_amount ?? 0) - (x.old_amount ?? 0))), sat([d.new_total_cost, -d.old_total_cost]))
  && near(sat(d.lines.map((x) => (x.new_amount ?? 0) - (x.old_amount ?? 0))), sat([d.new_revenue, -d.old_revenue]));
const kinds = (xs) => xs.map((x) => x.kind).join(" ");

// --------------------------------------------------------------------------- the migration changes nothing that exists
const LINES = [{ item_code: "A-01", description: "ตู้ A", quantity: "1", unit_price: "100000" }, { item_code: "B-01", description: "ตู้ B", quantity: "4", unit_price: "20000" }, { item_code: "C-01", description: "โต๊ะ", quantity: "2", unit_price: "10000" }];
const P = await project("M", LINES);
const [A, B, C] = (await costing(P.id)).lines;
const sq1 = await supplier(P.id, { name: "Supplier A", doc_no: "SQ-1" }, [{ description: "ตู้ W1", quantity: "2", unit_price: "10000" }, { description: "ตู้ W2", quantity: "4", unit_price: "9000" }]);
const [w1] = await add(P.id, [sup(sq1.items[0])], "value", [A]);
const [w2] = await add(P.id, [sup(sq1.items[1])], "value", [B]);
const shape = (d) => q(d, `select 'f ' || p.proname || pg_get_function_identity_arguments(p.oid) k, md5(p.prosrc) || coalesce(p.proacl::text, '') v from pg_proc p where p.pronamespace = 'public'::regnamespace
  union all select 'c ' || table_name || '.' || column_name, data_type || is_nullable from information_schema.columns where table_schema = 'public'
  union all select 'k ' || conrelid::regclass || conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace
  union all select 'i ' || indexname, indexdef from pg_indexes where schemaname = 'public'
  union all select 'p ' || tablename || policyname, coalesce(qual, '') from pg_policies where schemaname = 'public'
  union all select 't ' || tgrelid::regclass || tgname, pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
  union all select 'g ' || table_name || grantee || privilege_type, '' from information_schema.table_privileges where table_schema = 'public' order by 1, 2`);
const c0 = await costing(P.id);
await as(db, "postgres");
const s0 = await shape(db);
await db.exec(MIGRATION);
const s1 = await shape(db);
record("M1 only adds: every existing function, right, column, constraint, index, policy and trigger is the same", s0.every((x) => s1.some((y) => y.k === x.k && y.v === x.v)) && s1.length > s0.length);
await db.exec(MIGRATION);
record("M2 can be re-run", j(s1) === j(await shape(db)));
await as(db, ADMIN);
record("M3 costs and totals are the same", j(c0) === j(await costing(P.id)));

// --------------------------------------------------------------------------- what stops a confirmation
let v = await preview(P.id);
record("N1 no budget yet", v.latest === null && v.diff === null && v.is_complete === false && /^[0-9a-f]{32}$/.test(v.token));
await expectError("N2 lines not checked: refused", () => confirm(P.id, { note: "x" }), /ยังไม่ครบ/);
await confirmAll(P.id);
const imported = await supplier(P.id, { name: "Supplier I", doc_no: "IM-1" }, [{ description: "ของนำเข้า", quantity: "1", unit_price: "100" }]);
const [missing] = await add(P.id, [sup(imported.items[0], { import_cost: "missing" })], "value", [A]);
await confirmAll(P.id);
await expectError("N3 import cost still missing: refused", () => confirm(P.id, { note: "x" }), /ยังไม่ครบ/);
await removeCost(P.id, missing);
await confirmAll(P.id);
const [central] = await add(P.id, [labour("ค่าขนส่งรวม", 1000)], "central", []);
await expectError("N4 overhead not confirmed: refused", () => confirm(P.id, { note: "x" }), /ยังไม่ครบ/);
await confirmAll(P.id);
const rival = await supplier(P.id, { name: "Supplier B", doc_no: "RV-1" }, [{ description: "ตู้ W2 อีกเจ้า", quantity: "4", unit_price: "8000" }]);
const SET = await saveSet(P.id, null, "ตู้ B", [[w2, 1]], 1);
const [alt] = await add(P.id, [sup(rival.items[0], { compare_set_id: SET, option_no: "2" })], "value", [B]);
await saveSet(P.id, SET, "ตู้ B", [[w2, 1], [alt, 2]], null);
await expectError("N5 a comparison without a choice: refused", () => confirm(P.id, { note: "x" }), /ยังไม่ครบ/);
await choose(P.id, SET, 1);
await confirmAll(P.id);
v = await preview(P.id);
record("N6 everything done: complete, no warnings", v.is_complete && v.snapshot.warnings.length === 0, v.snapshot.warnings);
{
  const e = (await q(db, "insert into projects_mf (customer_id, name) values ($1, 'ว่าง') returning id", [CUST_A]))[0].id;
  await expectError("N7 no confirmed quotation: refused", () => confirm(e, { note: "x" }), /ยังไม่ครบ/);
  await expectError("N8 unknown project: refused", () => rpc("confirm_project_budget", crypto.randomUUID(), v.token, "x", {}, crypto.randomUUID()), /ไม่พบโปรเจกต์/);
  await expectError("N9 no token: refused", () => rpc("confirm_project_budget", P.id, null, "x", {}, crypto.randomUUID()), /ข้อมูลไม่ครบ/);
}

// --------------------------------------------------------------------------- the token covers the whole snapshot
{
  const full = await costing(P.id);
  await as(db, "postgres");
  await db.exec(`select set_config('test.uid', '${ADMIN}', false)`); // the owner's rights, the admin's identity
  record("T1 the token is the md5 of exactly what gets stored", (await q(db, "select md5(mf_budget_snapshot(get_project_costing($1))::text) t", [P.id]))[0].t === v.token);
  // change every single value of the snapshot, one at a time: the token must change each time
  const snap = v.snapshot;
  const paths = [];
  const walk = (o, path) => (o !== null && typeof o === "object" ? Object.keys(o).forEach((k) => walk(o[k], [...path, k])) : paths.push(path));
  walk(snap, []);
  const alter = (path) => { const x = structuredClone(snap); let o = x; for (const k of path.slice(0, -1)) o = o[k]; o[path.at(-1)] = "เปลี่ยน"; return x; };
  const { rows } = await db.query("select md5(x::text) t from jsonb_array_elements($1::jsonb) x", [j(paths.map(alter))]);
  record(`T2 changing any one of its ${paths.length} values changes the token`, paths.length > 100 && rows.every((r) => r.t !== v.token) && new Set(rows.map((r) => r.t)).size > 1);
  // and nothing the admin is shown is outside it
  const left = (o, x) => Object.keys(o).filter((k) => !(k in x)).sort().join(" ");
  record("T3 left out: the completeness counters (checked again on their own) and values that change by themselves",
    left(full, snap) === "central_pending complete_count cost_revision is_complete line_count orphan_cost" && left(full.costs[0], snap.costs[0]) === "product_cost_now"
      && left(full.lines[0], snap.lines[0]) === "cost_changed old_line_total old_quantity undecided", [left(full, snap), left(full.lines[0], snap.lines[0])]);
  await as(db, ADMIN);
}
const staleAfter = async (name, change) => {
  const { token } = await preview(P.id);
  await as(db, "postgres"); await db.exec("begin"); await as(db, ADMIN);
  await change();
  try { await confirm(P.id, { token, note: "x" }); record(name, false, "accepted"); } catch (e) { record(name, /เปลี่ยนไประหว่าง/.test(e.message), e.message); }
  await db.exec("rollback");
  await as(db, ADMIN);
};
await staleAfter("T4 outdated screen: a cost added", () => add(P.id, [labour("x", 1)], "value", [A]));
await staleAfter("T5 outdated screen: another option chosen", () => choose(P.id, SET, 2));
await staleAfter("T6 outdated screen: a sales revision confirmed", async () => {
  const r = await rpc("create_quotation_revision", P.quote);
  await rpc("confirm_quotation", r.id);
});
await staleAfter("T7 outdated screen: only a note of a cost edited (no amount changed)", async () => { await as(db, "postgres"); await q(db, "update project_costs_mf set note = 'ใหม่' where id = $1", [w1]); await as(db, ADMIN); });
await staleAfter("T8 outdated screen: only a new warning (the supplier price expired)", async () => { await as(db, "postgres"); await q(db, "update supplier_quotes_mf set valid_until = '2020-01-01' where id = $1", [sq1.id]); await as(db, ADMIN); });
await staleAfter("T9 outdated screen: the name of a comparison", async () => { await as(db, "postgres"); await q(db, "update project_cost_sets_mf set name = 'ชื่อใหม่' where id = $1", [SET]); await as(db, ADMIN); });
record("T10 none of them was stored", (await count(P.id)) === 0);

// --------------------------------------------------------------------------- version 1
v = await preview(P.id);
const req = crypto.randomUUID();
const b1 = await confirm(P.id, { token: v.token, req });
record("C1 complete without warnings: confirmed without a note", b1.version === 1 && !b1.repeated);
let g = await budget(b1.id);
record("C2 the stored copy is what was shown", j(g.budget.snapshot) === j(v.snapshot) && g.budget.confirmed_by === ADMIN && near(g.budget.total_cost, v.snapshot.total_cost) && near(g.budget.revenue, 200000) && near(g.budget.profit, v.snapshot.profit));
record("C3 only counted costs are in it, with their ids for later phases", j(g.budget.snapshot.costs.map((x) => x.id).sort()) === j([w1, w2, central].sort()));
const again = await confirm(P.id, { token: v.token, req });
record("C4 the same click again: same budget, no second one", again.id === b1.id && again.repeated && (await count(P.id)) === 1);
{
  const o = await project("other", LINES.slice(0, 1));
  await expectError("C5 a request id of another project is refused", () => rpc("confirm_project_budget", o.id, "x", "x", {}, req), /ไม่ถูกต้อง/);
}
record("C6 no difference right after", g.diff.changed === false && g.diff.costs.length === 0 && g.diff.lines.length === 0 && adds(g.diff));
await expectError("C7 nothing changed: no second version", () => confirm(P.id, { note: "x" }), /ยังตรงกับงบฉบับ 1/);

// --------------------------------------------------------------------------- frozen
await as(db, "postgres");
await expectError("F1 update refused, even for the owner of the table", () => q(db, "update project_cost_budgets_mf set note = 'x'"), /แก้ไขหรือลบไม่ได้/);
await expectError("F2 delete refused", () => q(db, "delete from project_cost_budgets_mf"), /แก้ไขหรือลบไม่ได้/);
await expectError("F3 truncate refused", () => db.exec("truncate project_cost_budgets_mf"), /แก้ไขหรือลบไม่ได้/);
await as(db, ADMIN);

// --------------------------------------------------------------------------- differences and version 2
const [paint] = await add(P.id, [labour("งานสีเพิ่ม", 700.55)], "equal", [A, B, C]);
v = await preview(P.id);
record("D1 confirming locks nothing: a cost can still be added, and shows as added", kinds(v.diff.costs) === "added" && adds(v.diff) && v.diff.changed && !v.is_complete, v.diff);
g = await budget(b1.id);
record("D2 the budget itself is unchanged", j(g.budget.snapshot.costs.map((x) => x.id).sort()) === j([w1, w2, central].sort()) && g.is_complete === false && j(g.diff) === j(v.diff));
await choose(P.id, SET, 2);
v = await preview(P.id);
record("D3 another option chosen: one cost out, one in", v.diff.costs.find((x) => x.cost_id === w2)?.kind === "removed" && v.diff.costs.find((x) => x.cost_id === alt)?.kind === "added" && adds(v.diff), v.diff.costs);
await removeCost(P.id, central);
v = await preview(P.id);
record("D4 a removed cost", v.diff.costs.find((x) => x.cost_id === central)?.kind === "removed" && adds(v.diff));
await confirmAll(P.id);
await expectError("D5 a second version needs a reason", () => confirm(P.id), /เหตุผลที่ยืนยันงบฉบับใหม่/);
await expectError("D6 blanks are no reason", () => confirm(P.id, { note: "   " }), /เหตุผลที่ยืนยันงบฉบับใหม่/);
const b2 = await confirm(P.id, { note: " เปลี่ยน Supplier ตู้ B " });
g = await budget(b2.id);
record("D7 version 2 with its reason; version 1 stays", b2.version === 2 && g.budget.note === "เปลี่ยน Supplier ตู้ B" && (await count(P.id)) === 2 && (await budget(b1.id)).budget.version === 1);
record("D8 version 1 still shows its own difference to today", kinds((await budget(b1.id)).diff.costs).split(" ").length === 4 && adds((await budget(b1.id)).diff));
{ // moved to another line: same amount, another place
  const x = (await costing(P.id)).costs.find((y) => y.id === paint);
  await rpc("update_project_cost", paint, x.version, { description: x.description, quantity: "1", unit_cost: "700.55", price_vat: "none" }, "equal", [{ line_id: A.line_id }], (await costing(P.id)).cost_revision);
  v = await preview(P.id);
  record("D9 moved to other lines only: shown as moved, the total stays", v.diff.changed && v.diff.costs.length === 1 && v.diff.costs[0].moved && near(v.diff.new_total_cost, v.diff.old_total_cost) && adds(v.diff), v.diff);
}
{ // a sales revision: one line changed, one removed, one added
  const r = await rpc("create_quotation_revision", P.quote);
  const items = await q(db, "select * from quotation_items_mf where quotation_id = $1 order by line_no", [r.id]);
  await rpc("save_quotation_draft", r.id, P.id, "งานหลัก", { doc_no: "QT-M", vat_mode: "none", discount_amount: "333.33" }, [
    { line_id: items[0].line_id, item_code: "A-01", description: "ตู้ A", quantity: "2", unit_price: "100000" },
    { line_id: items[1].line_id, item_code: "B-01", description: "ตู้ B", quantity: "4", unit_price: "20000" },
    { item_code: "D-01", description: "ชั้น", quantity: "3", unit_price: "1111.11" }]);
  await rpc("confirm_quotation", r.id);
  v = await preview(P.id);
  const k = Object.fromEntries(v.diff.lines.map((l) => [l.item_code, l.kind]));
  record("D10 a sales revision: changed, added and removed lines, adding up to the satang with a bill discount", k["A-01"] === "changed" && k["C-01"] === "removed" && k["D-01"] === "added" && adds(v.diff), v.diff.lines);
  record("D11 and the budget keeps the old revision", near((await budget(b2.id)).budget.revenue, 200000));
}

// --------------------------------------------------------------------------- changes without a change of amount (review of 986d4f3)
{
  await as(db, "postgres");
  const snap = v.snapshot;
  const diff = async (a, b) => (await q(db, "select mf_budget_diff($1::jsonb, $2::jsonb) d", [j(a), j(b)]))[0].d;
  record("S1 the same copy: not changed, nothing listed", !(await diff(snap, snap)).changed);
  // alter every value of every line, cost and comparison, one at a time: what is NOT seen as a change must be on this list
  const unseen = { lines: new Set(), costs: new Set(), sets: new Set() };
  for (const part of Object.keys(unseen)) for (const [n, o] of snap[part].entries()) for (const k of Object.keys(o)) {
    if (k === "shares") continue;
    const x = structuredClone(snap);
    x[part][n][k] = "เปลี่ยน";
    const d = await diff(snap, x);
    if (!d.changed) unseen[part].add(k);
    else if (![d.quotes, d.lines, d.costs, d.sets].some((y) => y?.length)) record(`S2 ${part}.${k}: changed, but nothing says what`, false);
  }
  const list = (x) => [...x].sort().join(" ");
  record("S2 lines: only derived values, the order and what only a new revision can change", list(unseen.lines) === "checked_at cost cost_count labour_unit_price line_no line_total profit quotation_id series_id series_name status unit_price", list(unseen.lines));
  record("S3 costs: only traces of who and when, names from the product list and what the warnings or the comparisons tell",
    list(unseen.costs) === "compare_set_id confirmed_at confirmed_by counted created_at created_by option_no product_model product_name supplier_quantity supplier_quote_id supplier_status updated_at updated_by version", list(unseen.costs));
  record("S4 comparisons: everything", list(unseen.sets) === "", list(unseen.sets));
  await as(db, ADMIN);
}
{
  const p = await project("S", LINES.slice(0, 2));
  const [a, b] = (await costing(p.id)).lines;
  const s = await supplier(p.id, { name: "Supplier S", doc_no: "S-1" }, [{ description: "ของ", quantity: "1", unit_price: "5000" }]);
  const [k] = await add(p.id, [sup(s.items[0])], "value", [a, b]);
  await confirmAll(p.id);
  await confirm(p.id);
  const same = (d) => near(d.new_total_cost, d.old_total_cost) && near(d.new_revenue, d.old_revenue) && adds(d);
  // the same revision again, number by number: only the document is new
  const r = await rpc("create_quotation_revision", p.quote);
  await rpc("confirm_quotation", r.id);
  let x = await preview(p.id);
  record("S5 a new sales revision with the same amounts is a change", x.is_complete && x.diff.changed && same(x.diff) && x.diff.lines.length === 0
    && x.diff.quotes?.length === 1 && x.diff.quotes[0].old_revision_no === 0 && x.diff.quotes[0].new_revision_no === 1, [x.is_complete, x.diff]);
  const two = await confirm(p.id, { note: "ใบเสนอราคาฉบับใหม่" });
  record("S6 and can be confirmed as version 2, on the new revision", two.version === 2 && (await budget(two.id)).budget.snapshot.lines.every((l) => l.revision_no === 1));
  // the terms of a cost
  await as(db, "postgres"); await q(db, "update project_costs_mf set import_cost = 'included', note = 'รวมภาษีนำเข้า' where id = $1", [k]); await as(db, ADMIN);
  x = await preview(p.id);
  record("S7 other terms of a cost with the same amount are a change, with the old and the new value", x.diff.changed && same(x.diff) && x.diff.costs.length === 1 && !x.diff.costs[0].moved
    && j(x.diff.costs[0].fields?.map((f) => [f.field, f.old, f.new])) === j([["import_cost", "na", "included"], ["note", null, "รวมภาษีนำเข้า"]]), x.diff.costs);
  record("S8 and can be confirmed as version 3", (await confirm(p.id, { note: "ตกลงเงื่อนไขนำเข้าใหม่" })).version === 3);
  // only a warning
  await as(db, "postgres"); await q(db, "update supplier_quotes_mf set status = 'superseded' where id = $1", [s.id]); await as(db, ADMIN);
  x = await preview(p.id);
  record("S9 only a new warning is a change, with the names needed to show it", x.diff.changed && same(x.diff) && x.diff.costs.length === 0 && x.diff.warnings?.length === 1
    && x.diff.warnings[0].kind === "added" && x.diff.warnings[0].code === "superseded_price" && x.diff.warnings[0].cost_description === "ของ", x.diff);
  await expectError("S10 the kept supplier price still needs its own reason", () => confirm(p.id, { note: "x" }), /ยังใช้ราคาเดิม/);
  const four = await confirm(p.id, { note: "รับทราบ", keep: { [k]: "ยืนราคาเดิม" } });
  record("S11 and can be confirmed as version 4", four.version === 4);
  await as(db, "postgres"); await q(db, "update supplier_quotes_mf set status = 'recorded' where id = $1", [s.id]); await as(db, ADMIN);
  x = await preview(p.id);
  record("S12 a warning that is gone is a change too", x.diff.changed && x.diff.warnings?.length === 1 && x.diff.warnings[0].kind === "removed", x.diff.warnings);
  const five = await confirm(p.id, { note: "ราคากลับมาใช้ได้" });
  // incomplete without any difference: the screens need both facts
  await rpc("set_cost_line_check", p.id, a.line_id, r.id, (await costing(p.id)).cost_revision, false, null);
  x = await preview(p.id);
  const g5 = await budget(five.id);
  record("S13 a line opened again: no difference, but not complete, in both answers", !x.diff.changed && x.is_complete === false && !g5.diff.changed && g5.is_complete === false, [x.diff, x.is_complete]);
  await expectError("S14 and it can't be confirmed", () => confirm(p.id, { note: "x" }), /ยังไม่ครบ/);
  await rpc("void_quotation", r.id, "ทดสอบ");
  x = await preview(p.id);
  record("S15 no confirmed quotation any more: revenue and profit are unknown (null), the cost stays, not complete", x.diff.changed && x.is_complete === false && x.diff.new_revenue === null
    && x.diff.new_profit === null && near(x.diff.new_total_cost, 5000) && near(x.diff.old_revenue, 180000), x.diff);
}

// --------------------------------------------------------------------------- supplier price replaced: moved, and kept with a reason
{
  const p = await project("K", LINES.slice(0, 2));
  const [a, b] = (await costing(p.id)).lines;
  const old = await supplier(p.id, { name: "Supplier C", doc_no: "C-1" }, [{ description: "หนึ่ง", quantity: "1", unit_price: "5000" }, { description: "สอง", quantity: "1", unit_price: "6000" }]);
  const [k1] = await add(p.id, [sup(old.items[0])], "value", [a]);
  const [k2] = await add(p.id, [sup(old.items[1])], "value", [b]);
  await confirmAll(p.id);
  const one = await confirm(p.id);
  const fresh = await supplier(p.id, { name: "Supplier C", doc_no: "C-1/2", status: "draft", supersedes: old.id }, [{ description: "หนึ่ง", quantity: "1", unit_price: "5500" }]);
  await replace(p.id, fresh.id, [pair(k1, fresh.items[0]), pair(k2, null, "1")]);
  await confirmAll(p.id);
  let x = await preview(p.id);
  record("K1 replaced price: the same cost with the old and the new amount", x.diff.costs.length === 1 && x.diff.costs[0].cost_id === k1 && x.diff.costs[0].old_doc_no === "C-1" && x.diff.costs[0].new_doc_no === "C-1/2" && adds(x.diff), x.diff.costs);
  const kept = x.snapshot.warnings.filter((w) => w.code === "superseded_price");
  record("K2 the cost that keeps the old price is flagged", kept.length === 1 && kept[0].cost_id === k2 && x.is_complete);
  await expectError("K3 a general note is not enough", () => confirm(p.id, { note: "ปรับราคา" }), /ยังใช้ราคาเดิมของ Supplier C/);
  await expectError("K4 nor a blank reason", () => confirm(p.id, { note: "ปรับราคา", keep: { [k2]: "  " } }), /ยังใช้ราคาเดิม/);
  await expectError("K5 nor a reason for another cost", () => confirm(p.id, { note: "ปรับราคา", keep: { [k1]: "x" } }), /ยังใช้ราคาเดิม/);
  await expectError("K6 nor no reasons at all (null)", () => confirm(p.id, { note: "ปรับราคา", keep: null }), /ยังใช้ราคาเดิม/);
  const two = await confirm(p.id, { note: "ปรับราคา", keep: { [k2]: " Supplier ยืนราคาเดิมให้ ", [k1]: "ไม่เกี่ยว" } });
  const s = (await budget(two.id)).budget;
  record("K7 with its reason: stored for that cost only", j(s.keep_reasons) === j({ [k2]: "Supplier ยืนราคาเดิมให้" }) && s.version === 2 && (await budget(one.id)).budget.version === 1);
}
{ // warnings and a loss need a note, on version 1 too
  const p = await project("W", [{ description: "ตู้", quantity: "1", unit_price: "10000", labour_unit_price: "500", material_unit_price: "9500" }]).catch(() => project("W", LINES.slice(0, 1)));
  const [l] = (await costing(p.id)).lines;
  await as(db, "postgres"); await q(db, "update quotation_items_mf set labour_unit_price = 500 where line_id = $1", [l.line_id]); await as(db, ADMIN);
  const e = await supplier(p.id, { name: "Supplier D" }, [{ description: "ของ", quantity: "1", unit_price: "10" }]);
  await add(p.id, [sup(e.items[0])], "value", [l]);
  await confirmAll(p.id);
  const x = await preview(p.id);
  record("W1 no labour cost: a warning, still complete", x.is_complete && x.snapshot.warnings.some((w) => w.code === "labour_missing"));
  await expectError("W2 a warning needs a note", () => confirm(p.id), /หมายเหตุ/);
  record("W3 with a note: confirmed, the warning is kept", (await budget((await confirm(p.id, { note: "ช่างประจำ" })).id)).budget.snapshot.warnings.some((w) => w.code === "labour_missing"));
  const m = await project("L", [{ description: "ตู้", quantity: "1", unit_price: "100" }]);
  await add(m.id, [labour("แพง", 250)], "value", (await costing(m.id)).lines);
  await confirmAll(m.id);
  await expectError("W4 a loss needs a note", () => confirm(m.id), /หมายเหตุ/);
  record("W5 a loss can be confirmed with one", near((await budget((await confirm(m.id, { note: "งานแก้" })).id)).budget.profit, -150));
  const x2 = await project("X", [{ description: "ตู้", quantity: "1", unit_price: "100" }]);
  await confirmAll(x2.id);
  await q(db, "update projects_mf set status = 'cancelled' where id = $1", [x2.id]);
  await expectError("W6 a cancelled project: refused", () => confirm(x2.id, { note: "x" }), /ยกเลิกแล้ว/);
}

// --------------------------------------------------------------------------- rights
for (const [who, name] of [[STAFF, "staff"], [OUTSIDER, "an account outside the allowlist"], ["anon", "anon"]]) {
  await as(db, who);
  for (const [fn, args] of [["get_budget_preview", [P.id]], ["get_project_budget", [b1.id]], ["confirm_project_budget", [P.id, "x", "x", {}, crypto.randomUUID()]]])
    await expectError(`P1 ${name}: ${fn} refused`, () => rpc(fn, ...args), /Admin|permission denied/);
  let n;
  try { n = await count(P.id); } catch (e) { n = /permission denied/.test(e.message) ? 0 : e.message; }
  record(`P2 ${name}: sees no budget`, n === 0, String(n));
}
for (const who of [ADMIN, STAFF]) {
  await as(db, who);
  await expectError(`P3 no direct insert (${who === ADMIN ? "admin" : "staff"})`, () => q(db, "insert into project_cost_budgets_mf (project_id, version, revenue, total_cost, profit, snapshot, request_id, confirmed_by) values ($1, 9, 1, 1, 0, '{}', gen_random_uuid(), $2)", [P.id, who]), /permission denied/);
  await expectError(`P4 no direct update`, () => q(db, "update project_cost_budgets_mf set note = 'x'"), /permission denied/);
  await expectError(`P5 internal helpers not callable`, () => q(db, "select mf_budget_diff('{}', '{}')"), /permission denied/);
}
await as(db, "postgres");
record("P6 RLS on", (await q(db, "select relrowsecurity r from pg_class where relname = 'project_cost_budgets_mf'"))[0].r);

// --------------------------------------------------------------------------- rollback
await expectError("B1 rollback refuses once a budget exists", () => db.exec(ROLLBACK), /Rollback aborted/);
await db.exec("rollback");
{
  const d = new PGlite();
  await d.exec(read("tests/projects_phase1/baseline.sql"));
  await d.exec("alter table products_mf add column if not exists model text, add column if not exists cost_thb numeric(12,2), add column if not exists unit text");
  await d.exec(STORAGE_STUB);
  for (const m of PREVIOUS) await d.exec(m);
  const z = j(await shape(d));
  await d.exec(MIGRATION);
  await d.exec(ROLLBACK);
  record("B2 rollback leaves exactly what was there", z === j(await shape(d)));
  await d.exec(MIGRATION);
  record("B3 and the migration can be applied again", true);
}

for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.ok ? "" : `\n      ${x.detail}`}`);
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
