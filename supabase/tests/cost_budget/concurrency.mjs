// Concurrency tests for Phase 3A-3, on the LOCAL Supabase stack (real Postgres, two admin sessions at once).
//
//   PG_URL=postgres://postgres:postgres@127.0.0.1:54322/postgres node concurrency.mjs
//
// Needs the `pg` package (not a repo dependency): copy this file to a temporary folder where `npm i pg` was done.
// Refuses any non-local host. Works in its own project and deletes its costs and budgets at the end.
import pg from "pg";

const url = process.env.PG_URL ?? "";
if (!url || !["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname)) {
  console.error("PG_URL must be set and local");
  process.exit(2);
}
const ADMIN = "e2e00000-0000-4000-8000-00000000000a";
const CUSTOMER = "e2e20000-0000-4000-8000-000000000001";
const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail });
async function connect(uid) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  if (uid) {
    await c.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role: "authenticated" })]);
    await c.query("set role authenticated");
  }
  return c;
}
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
const outcome = (p) => p.then((value) => ({ ok: true, value }), (e) => ({ ok: false, msg: e.message }));
// A acts in an open transaction, B starts; then A commits. Says whether B had to wait, and what came out of it
async function race(name, waits, a, b) {
  await A.query("begin");
  const ra = await outcome(a());
  if (!ra.ok) { await A.query("rollback"); record(`${name}: A`, false, ra.msg); return { ok: false, msg: "" }; }
  const pb = outcome(b());
  const state = await Promise.race([pb.then(() => "done"), new Promise((r) => setTimeout(() => r("blocked"), 600))]);
  record(`${name}: B ${waits ? "waits for A" : "doesn't wait"}`, state === (waits ? "blocked" : "done"), state);
  await A.query("commit");
  return pb;
}
const sup = await connect(null);
const A = await connect(ADMIN);
const B = await connect(ADMIN);
const { id: project } = await one(sup, "insert into projects_mf (customer_id, name) values ($1, 'ทดสอบงบพร้อมกัน') returning id", [CUSTOMER]);
const item = (price, line_id) => ({ ...(line_id ? { line_id } : {}), description: "ตู้", quantity: "1", unit_price: String(price) });
const draft = (c, id, items) => one(c, "select save_quotation_draft($1, $2, 'งานหลัก', $3::jsonb, $4::jsonb) r", [id, project, JSON.stringify({ doc_no: `QT-${project.slice(0, 8)}`, vat_mode: "none", discount_amount: "0" }), JSON.stringify(items)]).then((r) => r.r.id);
const preview = async (c) => (await one(c, "select get_budget_preview($1) r", [project])).r;
const confirm = (c, token, note = "x", req = crypto.randomUUID()) => one(c, "select confirm_project_budget($1, $2, $3, '{}'::jsonb, $4) r", [project, token, note, req]).then((r) => r.r);
const addCost = (c, name) => one(c, "select save_project_costs($1, $2::jsonb, 'value', $3::jsonb, gen_random_uuid()) r", [project, JSON.stringify([{ source_type: "labour", description: name, quantity: "1", unit_cost: "10", price_vat: "none" }]), JSON.stringify([{ line_id: line }])]);
const checkAll = async () => {
  const c = (await one(A, "select get_project_costing($1) r", [project])).r;
  for (const l of c.lines) await A.query("select set_cost_line_check($1, $2, $3, $4, true, 'x')", [project, l.line_id, l.quotation_id, c.cost_revision]);
};
const count = async () => Number((await one(sup, "select count(*) n from project_cost_budgets_mf where project_id = $1", [project])).n);
let line;
try {
  let quote = await draft(A, null, [item(1000), item(2000)]);
  await A.query("select confirm_quotation($1)", [quote]);
  const lines = (await sup.query("select line_id from quotation_items_mf where quotation_id = $1 order by line_no", [quote])).rows.map((r) => r.line_id);
  line = lines[0];
  await addCost(A, "แรก");
  await checkAll();

  let v = await preview(A);
  let r = await race("Y1 two admins confirm the same budget", true, () => confirm(A, v.token), () => confirm(B, v.token));
  record("Y1 the second is refused, one budget", !r.ok && /ยังตรงกับงบฉบับ 1/.test(r.msg) && (await count()) === 1, r.msg);

  await addCost(A, "สอง");
  await checkAll();
  v = await preview(A);
  const req = crypto.randomUUID();
  r = await race("Y2 the same click twice at once", true, () => confirm(A, v.token, "x", req), () => confirm(B, v.token, "x", req));
  record("Y2 both get the same budget", r.ok && r.value.repeated && r.value.version === 2 && (await count()) === 2, r.msg);

  await addCost(A, "สาม");
  await checkAll();
  v = await preview(B);
  r = await race("Y3 confirm while a cost is being added", true, () => addCost(A, "สี่"), () => confirm(B, v.token));
  record("Y3 refused: the screen is outdated", !r.ok && /เปลี่ยนไประหว่าง/.test(r.msg) && (await count()) === 2, r.msg);

  await checkAll();
  v = await preview(A);
  r = await race("Y4 add a cost while the budget is being confirmed", true, () => confirm(A, v.token), () => addCost(B, "ห้า"));
  v = await preview(A);
  record("Y4 the budget is without it, the difference shows it", r.ok && v.latest.version === 3 && v.diff.costs.length === 1 && v.diff.costs[0].description === "ห้า", r.msg);

  await checkAll();
  v = await preview(B);
  const next = (await one(A, "select create_quotation_revision($1) r", [quote])).r.id;
  await draft(A, next, [item(1500, lines[0]), item(2500, lines[1])]);
  r = await race("Y5 confirm while a sales revision is being confirmed", false, () => A.query("select confirm_quotation($1)", [next]), () => confirm(B, v.token));
  const y = (await one(sup, "select revenue, snapshot from project_cost_budgets_mf where project_id = $1 and version = 4", [project]));
  v = await preview(A);
  record("Y5 the budget is wholly on the old revision, the difference shows the new one", r.ok && Number(y?.revenue) === 3000 && y.snapshot.lines.every((l) => l.revision_no === 0) && v.diff.lines.length === 2 && Number(v.diff.new_revenue) === 4000, r.msg || JSON.stringify([y?.revenue, y?.snapshot.lines.map((l) => l.revision_no), v.diff.lines, v.diff.new_revenue]));
  quote = next;

  // Y6: revisions confirmed again and again while the other admin previews and confirms: never half of one and half of another
  let going = true;
  let revisions = 0;
  let bad = 0;
  let previews = 0;
  let stored = 0;
  const other = {};
  const writer = (async () => {
    for (let k = 0; k < 60; k++) {
      const id = (await one(A, "select create_quotation_revision($1) r", [quote])).r.id;
      await draft(A, id, [item(1000 + k * 7, lines[0]), item(2000 + k * 13, lines[1])]);
      await A.query("select confirm_quotation($1)", [id]);
      quote = id;
      revisions++;
      if (k % 5 === 0) { await checkAll(); await new Promise((r) => setTimeout(r, 80)); } // complete for a moment: the other admin can confirm
    }
  })().finally(() => { going = false; });
  const whole = (s) => new Set(s.lines.map((l) => l.revision_no)).size === 1 && s.lines.length === 2 && s.lines.reduce((n, l) => n + Math.round(l.revenue * 100), 0) === Math.round(s.revenue * 100);
  while (going) {
    const p = await preview(B);
    previews++;
    if (!whole(p.snapshot)) bad++;
    const o = await outcome(confirm(B, p.token));
    if (o.ok) stored++;
    else { const m = o.msg.replace(/\d+/g, "n"); other[m] = (other[m] ?? 0) + 1; }
  }
  await writer;
  const all = (await sup.query("select snapshot, revenue from project_cost_budgets_mf where project_id = $1", [project])).rows;
  record(`Y6 ${revisions} revisions against ${previews} previews and ${stored} budgets stored: every copy is of one moment`, bad === 0 && revisions === 60 && previews > 20 && stored > 0 && all.every((x) => whole(x.snapshot) && Number(x.revenue) === Number(x.snapshot.revenue)), JSON.stringify({ bad, previews, stored, other }));
  record("Y6 and refusals were only the expected ones (no deadlock)", Object.keys(other).every((m) => /เปลี่ยนไประหว่าง|ยังไม่ครบ|ยังตรงกับงบ/.test(m)), JSON.stringify(other));
} catch (e) {
  record("no unexpected error", false, e.message);
} finally {
  await A.query("rollback");
  await sup.query("begin");
  await sup.query("alter table project_cost_budgets_mf disable trigger project_cost_budgets_mf_frozen"); // only here: budgets of this test's own project
  await sup.query("delete from project_cost_budgets_mf where project_id = $1", [project]);
  await sup.query("alter table project_cost_budgets_mf enable trigger project_cost_budgets_mf_frozen");
  await sup.query("commit");
  await sup.query("delete from project_cost_events_mf where project_id = $1", [project]);
  await sup.query("delete from project_cost_shares_mf where cost_id in (select id from project_costs_mf where project_id = $1)", [project]);
  await sup.query("delete from project_costs_mf where project_id = $1", [project]);
  for (const c of [A, B, sup]) await c.end(); // the project and its quotations stay: revisions can't be deleted. Reset with setup-local-db.mjs
}
for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.ok ? "" : `\n      ${x.detail}`}`);
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
