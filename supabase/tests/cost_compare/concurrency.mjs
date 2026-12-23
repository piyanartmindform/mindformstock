// Concurrency tests for Phase 3A-2, on the LOCAL Supabase stack (real Postgres, two admin sessions at once).
//
//   PG_URL=postgres://postgres:postgres@127.0.0.1:54322/postgres node concurrency.mjs
//
// Needs the `pg` package (not a repo dependency): copy this file to a temporary folder where `npm i pg` was done.
// Refuses any non-local host. Works in its own project and deletes it at the end.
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
// A acts in an open transaction, B starts, must WAIT; then A commits and B's outcome is returned
async function race(name, a, b) {
  await A.query("begin");
  const ra = await outcome(a());
  if (!ra.ok) { await A.query("rollback"); record(`${name}: A`, false, ra.msg); return { ok: false, msg: "" }; }
  const pb = outcome(b());
  const state = await Promise.race([pb.then(() => "done"), new Promise((r) => setTimeout(() => r("blocked"), 600))]);
  record(`${name}: B waits for A`, state === "blocked", state);
  await A.query("commit");
  return pb;
}

const sup = await connect(null);
const A = await connect(ADMIN);
const B = await connect(ADMIN);
const { id: project } = await one(sup, "insert into projects_mf (customer_id, name) values ($1, 'ทดสอบเทียบราคาพร้อมกัน') returning id", [CUSTOMER]);
let n = 0;
const quote = async (supersedes = null, price = 100) => { // a draft when it replaces another
  const name = supersedes ? (await one(sup, "select supplier_name from supplier_quotes_mf where id = $1", [supersedes])).supplier_name : `S${++n}`;
  const { id } = await one(sup, "insert into supplier_quotes_mf (project_id, supplier_name, status, supersedes_id) values ($1, $2, 'draft', $3) returning id", [project, name, supersedes]);
  await sup.query("select mf_supplier_quote_put_items($1, $2::jsonb)", [id, JSON.stringify([1, 2].map((k) => ({ description: `x${k}`, quantity: "1", unit_price: String(price) })))]);
  await sup.query("select mf_supplier_quote_recalc($1)", [id]);
  if (!supersedes) await sup.query("update supplier_quotes_mf set status = 'recorded' where id = $1", [id]);
  return { id, items: (await sup.query("select id from supplier_quote_items_mf where supplier_quote_id = $1 order by line_no", [id])).rows.map((r) => r.id) };
};
const save = (c, item) => one(c, "select save_project_costs($1, $2::jsonb, 'central', '[]'::jsonb, gen_random_uuid()) r", [project, JSON.stringify([{ source_type: "supplier", supplier_quote_item_id: item, quantity: "1", import_cost: "na", confirmed: true }])]).then((r) => r.r.ids[0]);
const rev = async () => (await one(sup, "select mf_cost_revision($1) n", [project])).n;
const replace = (c, id, r, pairs) => one(c, "select replace_supplier_quote($1, $2, $3::jsonb)", [id, r, JSON.stringify(pairs)]);
const status = async (id) => (await one(sup, "select status from supplier_quotes_mf where id = $1", [id])).status;

try {
  const [q1, q2, q3, q4] = [await quote(), await quote(), await quote(), await quote()];
  const c1 = await save(A, q1.items[0]);
  const d1 = await quote(q1.id, 120);
  let v = await rev();
  const p1 = [{ cost_id: c1, item_id: d1.items[0], quantity: "1" }];
  let r = await race("X1 two admins replace with the same new price", () => replace(A, d1.id, v, p1), () => replace(B, d1.id, v, p1));
  record("X1 second refused, moved once", !r.ok && /ฉบับร่าง|เปลี่ยนไประหว่าง/.test(r.msg) && (await status(q1.id)) === "superseded" && (await status(d1.id)) === "recorded", r.msg);

  const d2 = await quote(q2.id, 120);
  v = await rev();
  r = await race("X2 use an old price while it is being replaced", () => replace(A, d2.id, v, []), () => save(B, q2.items[0]));
  record("X2 refused: no new cost on a replaced price", !r.ok && /ตรวจและบันทึกแล้ว/.test(r.msg), r.msg);

  const d3 = await quote(q3.id, 120);
  v = await rev();
  r = await race("X3 replace while the old price is being used", () => save(A, q3.items[0]), () => replace(B, d3.id, v, []));
  record("X3 refused: the new cost would have been left behind", !r.ok && /เปลี่ยนไประหว่าง/.test(r.msg) && (await status(q3.id)) === "recorded", r.msg);

  const d4 = await quote(q4.id, 120);
  v = await rev();
  r = await race("X4 replace while the old price is being cancelled", () => one(A, "select void_supplier_quote($1, 'x')", [q4.id]), () => replace(B, d4.id, v, []));
  record("X4 refused, the draft stays a draft", !r.ok && /ฉบับเดิมถูกยกเลิก/.test(r.msg) && (await status(d4.id)) === "draft", r.msg);

  const q5 = await quote();
  const [k1, k2] = [await save(A, q5.items[0]), await save(A, q5.items[1])];
  const members = JSON.stringify([{ cost_id: k1, option_no: 1 }, { cost_id: k2, option_no: 2 }]);
  v = await rev();
  const make = (c) => one(c, "select save_cost_set($1, null, $2, 'ชุด', $3::jsonb, null) r", [project, v, members]);
  r = await race("X5 the same comparison made twice", () => make(A), () => make(B));
  const sets = (await sup.query("select id from project_cost_sets_mf where project_id = $1", [project])).rows;
  record("X5 second refused, one set", !r.ok && /เปลี่ยนไประหว่าง/.test(r.msg) && sets.length === 1, r.msg);
  v = await rev();
  const choose = (c, o) => one(c, "select choose_cost_option($1, $2, $3)", [sets[0].id, v, o]);
  r = await race("X6 two admins choose different options", () => choose(A, 1), () => choose(B, 2));
  record("X6 second refused, first choice kept", !r.ok && /เปลี่ยนไประหว่าง/.test(r.msg) && (await one(sup, "select chosen_option o from project_cost_sets_mf where id = $1", [sets[0].id])).o === 1, r.msg);
  v = await rev();
  r = await race("X7 choose an option while its cost is being removed", () => one(A, "select remove_project_cost($1, 'x', $2)", [k2, v]), () => choose(B, 2));
  record("X7 refused", !r.ok && /เปลี่ยนไประหว่าง/.test(r.msg), r.msg);

  const k3 = await save(A, (await quote()).items[0]);
  const withRev = (c, r, extra = {}) => one(c, "select save_project_costs($1, $2::jsonb, 'central', '[]'::jsonb, gen_random_uuid(), $3)", [project, JSON.stringify([{ source_type: "labour", description: "x", quantity: "1", unit_cost: "1", price_vat: "none", ...extra }]), r]);
  // k2 may be gone (X7): give the comparison a second option again
  v = await rev();
  await one(A, "select save_cost_set($1, $2, $3, 'ชุด', $4::jsonb, 1)", [project, sets[0].id, v, JSON.stringify([{ cost_id: k1, option_no: 1 }, { cost_id: k3, option_no: 2 }])]);
  v = await rev();
  r = await race("X8 add to an option while the choice is being changed", () => choose(A, 2), () => withRev(B, v, { compare_set_id: sets[0].id, option_no: "2" }));
  record("X8 refused", !r.ok && /เปลี่ยนไประหว่าง/.test(r.msg), r.msg);
  const q6 = await quote();
  const k6 = await save(A, q6.items[0]);
  const d6 = await quote(q6.id, 150);
  v = await rev();
  r = await race("X9 remove a cost while its supplier price is being replaced", () => replace(A, d6.id, v, [{ cost_id: k6, item_id: d6.items[0], quantity: "1" }]), () => one(B, "select remove_project_cost($1, 'x', $2)", [k6, v]));
  record("X9 refused, the cost has the new price", !r.ok && /เปลี่ยนไประหว่าง/.test(r.msg) && Number((await one(sup, "select unit_cost u from project_costs_mf where id = $1 and removed_at is null", [k6]))?.u) === 150, r.msg);
} finally {
  await sup.query("delete from project_cost_events_mf where project_id = $1", [project]);
  await sup.query("delete from project_costs_mf where project_id = $1", [project]);
  await sup.query("delete from project_cost_sets_mf where project_id = $1", [project]);
  await sup.query("delete from supplier_quote_events_mf where supplier_quote_id in (select id from supplier_quotes_mf where project_id = $1)", [project]);
  await sup.query("delete from supplier_quote_items_mf where supplier_quote_id in (select id from supplier_quotes_mf where project_id = $1)", [project]);
  await sup.query("update supplier_quotes_mf set status = 'void', void_reason = 'x', supersedes_id = null where project_id = $1", [project]);
  await sup.query("delete from supplier_quotes_mf where project_id = $1", [project]);
  await sup.query("delete from projects_mf where id = $1", [project]);
  for (const c of [A, B, sup]) await c.end();
}
for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.ok ? "" : `\n      ${x.detail}`}`);
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
