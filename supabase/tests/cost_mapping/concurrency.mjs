// Concurrency tests for Phase 3A-1 costs, on the LOCAL Supabase stack (real Postgres, two admin sessions at once).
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
const { id: project } = await one(sup, "insert into projects_mf (customer_id, name) values ($1, 'ทดสอบต้นทุนพร้อมกัน') returning id", [CUSTOMER]);
const quote = async (n) => {
  const { id } = await one(sup, "insert into supplier_quotes_mf (project_id, supplier_name, status) values ($1, $2, 'draft') returning id", [project, `S${n}`]);
  await sup.query("select mf_supplier_quote_put_items($1, '[{\"description\":\"x\",\"quantity\":\"1\",\"unit_price\":\"100\"}]')", [id]);
  await sup.query("select mf_supplier_quote_recalc($1)", [id]);
  await sup.query("update supplier_quotes_mf set status = 'recorded' where id = $1", [id]);
  return { id, item: (await one(sup, "select id from supplier_quote_items_mf where supplier_quote_id = $1", [id])).id };
};
const save = (c, item, req = crypto.randomUUID()) =>
  one(c, "select save_project_costs($1, $2::jsonb, 'central', '[]'::jsonb, $3) r", [project, JSON.stringify([{ source_type: "supplier", supplier_quote_item_id: item, quantity: "1", import_cost: "na", confirmed: true }]), req]).then((r) => r.r);
const active = async (item) => (await one(sup, "select count(*)::int n from project_costs_mf where supplier_quote_item_id = $1 and removed_at is null", [item])).n;

try {
  const [q1, q2, q3, q4] = [await quote(1), await quote(2), await quote(3), await quote(4)];
  let r = await race("X1 two admins use the same supplier line", () => save(A, q1.item), () => save(B, q1.item));
  record("X1 second refused, counted once", !r.ok && /ใช้ซ้ำไม่ได้/.test(r.msg) && (await active(q1.item)) === 1, r.msg);
  const req = crypto.randomUUID();
  r = await race("X2 the same request sent twice", () => save(A, q2.item, req), () => save(B, q2.item, req));
  record("X2 second returns the first result, one row", r.ok && r.value.repeated === true && (await active(q2.item)) === 1, r.msg);
  r = await race("X3 use a supplier price while it is being cancelled", () => one(A, "select void_supplier_quote($1, 'x')", [q3.id]), () => save(B, q3.item));
  record("X3 refused, no cost on a cancelled price", !r.ok && (await active(q3.item)) === 0, r.msg);
  r = await race("X4 cancel a supplier price while it is being used", () => save(A, q4.item), () => one(B, "select void_supplier_quote($1, 'x')", [q4.id]));
  record("X4 cancel refused", !r.ok && /ใช้ราคานี้อยู่/.test(r.msg) && (await one(sup, "select status from supplier_quotes_mf where id = $1", [q4.id])).status === "recorded", r.msg);
  const { id } = await one(sup, "select id from project_costs_mf where supplier_quote_item_id = $1", [q1.item]);
  const edit = (c, note) => one(c, "select update_project_cost($1, 1, $2::jsonb, 'central', '[]'::jsonb)", [id, JSON.stringify({ quantity: "1", import_cost: "na", confirmed: true, note })]);
  r = await race("X5 two admins edit the same cost", () => edit(A, "A"), () => edit(B, "B"));
  record("X5 second refused, first edit kept", !r.ok && /ถูกแก้ไขไปแล้ว/.test(r.msg) && (await one(sup, "select note from project_costs_mf where id = $1", [id])).note === "A", r.msg);
  const rev = (await one(sup, "select mf_cost_revision($1) n", [project])).n;
  r = await race("X6 confirm 'complete' while a cost is being removed", () => one(A, "select remove_project_cost($1, 'x')", [id]), () => one(B, "select confirm_central_costs($1, $2)", [project, rev]));
  record("X6 confirmation refused, still to be confirmed", !r.ok && /เปลี่ยนไประหว่าง/.test(r.msg) && (await one(sup, "select mf_central_pending($1) p", [project])).p === true, r.msg);
} finally {
  await sup.query("delete from project_cost_events_mf where project_id = $1", [project]);
  await sup.query("delete from project_costs_mf where project_id = $1", [project]);
  await sup.query("delete from supplier_quote_events_mf where supplier_quote_id in (select id from supplier_quotes_mf where project_id = $1)", [project]);
  await sup.query("delete from supplier_quote_items_mf where supplier_quote_id in (select id from supplier_quotes_mf where project_id = $1)", [project]);
  await sup.query("delete from supplier_quotes_mf where project_id = $1", [project]);
  await sup.query("delete from projects_mf where id = $1", [project]);
  for (const c of [A, B, sup]) await c.end();
}
for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.ok ? "" : `\n      ${x.detail}`}`);
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
