// Concurrency tests for Projects Phase 1 — needs a REAL Postgres (two sessions at once), never Supabase prod.
//
//   PG_URL=postgres://postgres:postgres@localhost:5432/postgres node concurrency.mjs <migration.sql>
//
// The database at PG_URL is wiped (public/auth schemas recreated) and loaded with baseline.sql + fake data.
// Use a separate throwaway local server only (e.g. embedded Postgres) - NOT the local Supabase stack's DB. The script refuses
// any host other than localhost/127.0.0.1.
//
// Each case opens two sessions A and B, lets A change something inside an open transaction, starts B's
// conflicting write, checks that B WAITS for A (row lock) instead of reading the old value, then commits A and
// checks that B is rejected and the data is consistent.
import pg from "pg";
import { readFileSync } from "node:fs";

const [, , migrationPath] = process.argv;
const url = process.env.PG_URL;
if (!url || !migrationPath) {
  console.error("usage: PG_URL=postgres://... node concurrency.mjs <migration.sql>");
  process.exit(2);
}
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
  console.error(`refusing to run against non-local host ${host}`);
  process.exit(2);
}

const STAFF = "00000000-0000-0000-0000-00000000000b";
const ADMIN = "00000000-0000-0000-0000-00000000000a";
const CUST_A = "11111111-0000-0000-0000-000000000001";
const CUST_B = "11111111-0000-0000-0000-000000000002";
const PRODUCT = "22222222-0000-0000-0000-000000000001";
const WAIT_MS = 500;

const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok, detail });

async function connect(uid) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  if (uid) {
    await c.query(`select set_config('test.uid', $1, false)`, [uid]);
    await c.query(`set role authenticated`);
  }
  return c;
}
const one = async (c, sql, params) => (await c.query(sql, params)).rows[0];

// resolves to "blocked" if the promise hasn't settled after WAIT_MS
function settleOrBlocked(p) {
  return Promise.race([
    p.then(() => "done", () => "error"),
    new Promise((r) => setTimeout(() => r("blocked"), WAIT_MS)),
  ]);
}
async function outcome(p) {
  try {
    await p;
    return { ok: true };
  } catch (e) {
    return { ok: false, msg: e.message };
  }
}

// ---------- setup ----------
const admin = await connect(null);
await admin.query(`drop schema if exists public cascade; drop schema if exists auth cascade; create schema public;
  grant usage on schema public to public;`);
for (const r of ["anon", "authenticated", "service_role"]) {
  await admin.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${r}') then create role ${r} nologin; end if; end $$;`);
}
const baseline = readFileSync(new URL("./baseline.sql", import.meta.url), "utf8").replace(
  /^create role .*$/gm,
  "-- (roles created by concurrency.mjs)"
);
await admin.query(baseline);
await admin.query(readFileSync(migrationPath, "utf8"));
await admin.query(`select set_config('test.uid', '${ADMIN}', false)`);
const p1 = (await one(admin, `insert into projects_mf (customer_id, name) values ($1, 'งาน 1') returning id`, [CUST_A])).id;
const p2 = (await one(admin, `insert into projects_mf (customer_id, name) values ($1, 'งาน 2') returning id`, [CUST_A])).id;
const pFree = (await one(admin, `insert into projects_mf (customer_id, name) values ($1, 'ยังไม่มีรายการ') returning id`, [CUST_A])).id;
const newExpected = async (projectId) =>
  (await one(admin, `insert into stock_out_expected_mf (product_id, expected_quantity, customer_name, project_id) values ($1, 10, 'ลูกค้า ก', $2) returning id`, [PRODUCT, projectId])).id;
const newRound = async (projectId) =>
  (await one(admin, `insert into deliveries_mf (customer_name, project_id) values ('ลูกค้า ก', $1) returning id`, [projectId])).id;

const A = await connect(ADMIN);
const B = await connect(STAFF);

async function race(name, { aSql, aParams, bSql, bParams, expectB, check, b = B }) {
  await A.query("begin");
  await b.query("begin");
  await A.query(aSql, aParams);
  const bPromise = b.query(bSql, bParams);
  bPromise.catch(() => {});
  const state = await settleOrBlocked(bPromise);
  await A.query("commit");
  const res = await outcome(bPromise);
  await b.query(res.ok ? "commit" : "rollback");
  const consistent = check ? await check() : true;
  const ok = state === "blocked" && (expectB ? expectB.test(res.msg ?? "") : res.ok) && consistent;
  record(name, ok, `B ${state} while A open; B ${res.ok ? "succeeded" : "failed: " + res.msg}; consistent=${consistent}`);
}

const chainConsistent = async () =>
  (await one(admin, `select
    (select count(*)::int from stock_out_mf s join stock_out_expected_mf e on e.id = s.stock_out_expected_id
      where s.project_id is distinct from e.project_id)
  + (select count(*)::int from delivery_items_mf i join stock_out_expected_mf e on e.id = i.expected_id
      join deliveries_mf d on d.id = i.delivery_id where e.project_id is distinct from d.project_id)
  + (select count(*)::int from stock_out_expected_mf x join projects_mf p on p.id = x.project_id
      join customers_mf c on c.id = p.customer_id where c.name <> x.customer_name) bad`)).bad === 0;

// K1: expected item's project changes while a stock-out is being made from it with the old project
{
  const e = await newExpected(p1);
  await race("K1 project change on expected item vs stock-out from it: stock-out waits, then is rejected", {
    aSql: `update stock_out_expected_mf set project_id = $1 where id = $2`, aParams: [p2, e],
    bSql: `insert into stock_out_mf (product_id, quantity, customer_name, project_id, stock_out_expected_id) values ($1, 1, 'ลูกค้า ก', $2, $3)`,
    bParams: [PRODUCT, p1, e], expectB: /ต้องตรงกับรายการรอส่ง/, check: chainConsistent,
  });
}
// K2: reverse order — stock-out first (uncommitted), then the project change must wait and be refused
{
  const e = await newExpected(p1);
  await race("K2 stock-out first, then project change on its expected item: change waits, then is refused", {
    aSql: `insert into stock_out_mf (product_id, quantity, customer_name, project_id, stock_out_expected_id) values ($1, 1, 'ลูกค้า ก', $2, $3)`,
    aParams: [PRODUCT, p1, e],
    bSql: `update stock_out_expected_mf set project_id = $1 where id = $2`, bParams: [p2, e],
    expectB: /เปลี่ยนโปรเจกต์ของรายการรอส่งนี้ไม่ได้/, check: chainConsistent,
  });
}
// K3: expected item's project changes while it is being added to a round of the old project
{
  const e = await newExpected(p1);
  const d = await newRound(p1);
  await race("K3 project change on expected item vs adding it to a round: line waits, then is rejected", {
    aSql: `update stock_out_expected_mf set project_id = $1 where id = $2`, aParams: [p2, e],
    bSql: `insert into delivery_items_mf (delivery_id, expected_id, product_id, quantity) values ($1, $2, $3, 1)`,
    bParams: [d, e, PRODUCT], expectB: /คนละโปรเจกต์กับรอบส่ง/, check: chainConsistent,
  });
}
// K4: round's project changes while a line of the old project is being added
{
  const e = await newExpected(p1);
  const d = await newRound(p1);
  await race("K4 project change on a round vs adding a line of the old project: line waits, then is rejected", {
    aSql: `update deliveries_mf set project_id = $1 where id = $2`, aParams: [p2, d],
    bSql: `insert into delivery_items_mf (delivery_id, expected_id, product_id, quantity) values ($1, $2, $3, 1)`,
    bParams: [d, e, PRODUCT], expectB: /คนละโปรเจกต์กับรอบส่ง/, check: chainConsistent,
  });
}
// K5: line first (uncommitted), then the round's project change must wait and be refused
{
  const e = await newExpected(p1);
  const d = await newRound(p1);
  await race("K5 line first, then project change on its round: change waits, then is refused", {
    aSql: `insert into delivery_items_mf (delivery_id, expected_id, product_id, quantity) values ($1, $2, $3, 1)`,
    aParams: [d, e, PRODUCT],
    bSql: `update deliveries_mf set project_id = $1 where id = $2`, bParams: [p2, d],
    expectB: /เปลี่ยนโปรเจกต์ของรอบส่ง/, check: chainConsistent,
  });
}
// K6: project moves to another customer while a record of the old customer is being linked to it
await race("K6 customer change on a project vs linking a record: link waits, then is rejected", {
  aSql: `update projects_mf set customer_id = $1 where id = $2`, aParams: [CUST_B, pFree],
  bSql: `insert into stock_out_expected_mf (product_id, expected_quantity, customer_name, project_id) values ($1, 1, 'ลูกค้า ก', $2)`,
  bParams: [PRODUCT, pFree], expectB: /เชื่อมกับโปรเจกต์/, check: chainConsistent,
});
// K7: two people edit the same stock-out at once — the second waits and adjusts stock from the saved quantity
if (!(await one(admin, `select to_regprocedure('update_stock_out(uuid,int,date,text,text,uuid,numeric,text,boolean)') f`)).f) {
  console.log("SKIP  K7 (update_stock_out not in this migration)");
} else {
  const so = (await one(admin, `insert into stock_out_mf (product_id, quantity, customer_name) values ($1, 2, 'ลูกค้า ก') returning id`, [PRODUCT])).id;
  const before = (await one(admin, `select current_stock from products_mf where id = $1`, [PRODUCT])).current_stock;
  await race("K7 two edits of the same stock-out: second waits; stock matches the final quantity", {
    aSql: `select update_stock_out($1, 5, current_date, 'ลูกค้า ก', null, null, null, null, false)`, aParams: [so],
    bSql: `select update_stock_out($1, 3, current_date, 'ลูกค้า ก', null, null, null, null, false)`, bParams: [so],
    check: async () => {
      const r = await one(admin, `select (select quantity from stock_out_mf where id = $1) q, (select current_stock from products_mf where id = $2) s`, [so, PRODUCT]);
      return r.q === 3 && r.s === before - (3 - 2);
    },
  });
}

// K8/K9: concurrent customer renames (rename_customer locks the customer row FOR UPDATE)
if (!(await one(admin, `select to_regprocedure('rename_customer(uuid,text)') f`)).f) {
  console.log("SKIP  K8-K9 (rename_customer not in this migration)");
} else {
  const B2 = await connect(ADMIN); // second admin session
  const custRefs = async (name) => (await one(admin, `select
      (select count(*)::int from stock_out_expected_mf where customer_name = $1)
    + (select count(*)::int from stock_out_mf where customer_name = $1)
    + (select count(*)::int from deliveries_mf where customer_name = $1) n`, [name])).n;
  // legacy references to ลูกค้า ข (no project link)
  await admin.query(`insert into stock_out_expected_mf (product_id, expected_quantity, customer_name) values ($1, 1, 'ลูกค้า ข')`, [PRODUCT]);
  await admin.query(`insert into stock_out_mf (product_id, quantity, customer_name) values ($1, 1, 'ลูกค้า ข')`, [PRODUCT]);
  await admin.query(`insert into deliveries_mf (customer_name) values ('ลูกค้า ข')`);
  const refsBefore = await custRefs("ลูกค้า ข");
  // K8: two people rename the same customer at once -> second waits, then renames from the NEW name; nothing is left behind
  await race("K8 two renames of the same customer: second waits, then renames from the first's result; no record left on an old name", {
    b: B2,
    aSql: `select rename_customer($1, 'ลูกค้า ข (A)')`, aParams: [CUST_B],
    bSql: `select rename_customer($1, 'ลูกค้า ข (B)')`, bParams: [CUST_B],
    check: async () => {
      const name = (await one(admin, `select name from customers_mf where id = $1`, [CUST_B])).name;
      return name === "ลูกค้า ข (B)" && (await custRefs("ลูกค้า ข (B)")) === refsBefore
        && (await custRefs("ลูกค้า ข")) === 0 && (await custRefs("ลูกค้า ข (A)")) === 0;
    },
  });
  // K9: customer renamed while someone links a record to that customer's project under the OLD name -> link waits, then is rejected
  await race("K9 customer rename vs linking a record with the old customer name: link waits, then is rejected", {
    aSql: `select rename_customer($1, 'ลูกค้า ก ใหม่')`, aParams: [CUST_A],
    bSql: `insert into stock_out_expected_mf (product_id, expected_quantity, customer_name, project_id) values ($1, 1, 'ลูกค้า ก', $2)`,
    bParams: [PRODUCT, p1], expectB: /เชื่อมกับโปรเจกต์/,
    check: async () => (await chainConsistent()) && (await one(admin,
      `select count(*)::int n from stock_out_expected_mf where project_id is not null and customer_name = 'ลูกค้า ก'`)).n === 0,
  });
  await B2.end();
}

await A.end();
await B.end();
await admin.end();

let fail = 0;
for (const r of results) {
  if (!r.ok) fail++;
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}\n      ${r.detail}`);
}
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
