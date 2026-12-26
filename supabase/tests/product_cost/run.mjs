// DB tests - product cost access and the anon lockdown. LOCAL Supabase test database only (real structure, invented data).
//
//   node scripts/local-test/setup-local-db.mjs     (applies both migrations)
//   node supabase/tests/product_cost/run.mjs
//
// Everything runs in one transaction that is rolled back.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { LOCAL_PROJECT_ID, localStatus } from "../../../scripts/local-test/lib.mjs";

localStatus(); // throws unless the local stack is up and local
const file = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replace(/^(begin|commit);\s*$/gm, "");
const ADMIN = "e2e00000-0000-4000-8000-00000000000a";
const OUT = "e2e00000-0000-4000-8000-0000000000ff";
const P1 = "c0570000-0000-4000-8000-000000000001", P2 = "c0570000-0000-4000-8000-000000000002";
const TABLES = "warranty_items_mf,qr_codes_mf,delivery_customer_links_mf,stock_in_mf,stock_in_expected_mf,products_mf,categories_mf,customers_mf,profiles_mf,conversions_mf,stock_out_mf,stock_out_expected_mf,customer_branches_mf,delivery_customer_items_mf,delivery_items_mf,deliveries_mf,delivery_counters_mf,conversion_items_mf";
const lit = (s) => `$q$${s}$q$`;
// ok: runs without error and (optional) the scalar equals `want`; no: fails with this error code
const ok = (who, name, sql, want = null) => `select pg_temp.t(${lit(name)}, '${who}', ${lit(sql)}, ${want === null ? "null" : lit(String(want))}, null);`;
const no = (who, name, sql, code = "42501") => `select pg_temp.t(${lit(name)}, '${who}', ${lit(sql)}, null, '${code}');`;
const product = (extra) => `jsonb_build_object('name','สินค้าใหม่','unit','ชิ้น','min_stock_level',2,'default_warranty_months',12,'image_urls',jsonb_build_array('a','b')${extra})`;

const sql = `
\\set ON_ERROR_STOP 1
set client_min_messages = warning;
begin;
do $$ begin
  if (select environment from runtime_settings_mf) <> 'test' or exists (select 1 from customers_mf where name not like 'ลูกค้าทดสอบ%') then
    raise exception 'not the local test database';
  end if;
end $$;
create temp table ids as select '${ADMIN}'::uuid as admin, (select user_id from mf_authorized_users u join profiles_mf p on p.id = u.user_id where p.role = 'staff' limit 1) as staff;
insert into products_mf (id, name, unit, current_stock, cost_thb) values ('${P1}', 'ต้นทุน 1', 'ชิ้น', 50, 123.45), ('${P2}', 'ต้นทุน 2', 'ชิ้น', 10, null);
create function pg_temp.t(p_name text, p_who text, p_sql text, p_want text, p_code text) returns text language plpgsql as $f$
declare got text; code text; uid text; msg text; n int;
begin
  uid := case p_who when 'admin' then (select admin::text from ids) when 'staff' then (select staff::text from ids) when 'outsider' then '${OUT}' end;
  perform set_config('request.jwt.claims', case when uid is null then '{}' else json_build_object('sub', uid, 'role', 'authenticated')::text end, true);
  begin
    execute 'set local role ' || case p_who when 'anon' then 'anon' when 'service' then 'service_role' when 'owner' then 'postgres' else 'authenticated' end;
    if p_sql ~* '^select' then execute p_sql into got;
    else execute p_sql; get diagnostics n = row_count; got := 'rows ' || n; end if; -- an update that hits nothing is not a pass
    reset role;
  exception when others then get stacked diagnostics code = returned_sqlstate, msg = message_text; reset role;
  end;
  return case when (p_code is null and code is null and (p_want is null or got = p_want)) or code = p_code then 'PASS ' || p_name
    else 'FAIL ' || p_name || ' -> ' || coalesce(code || ' ' || msg, 'got ' || coalesce(got, 'null')) end;
end $f$;
grant execute on function pg_temp.t(text, text, text, text, text) to public;

${["staff", "admin"].map((w) => [
  no(w, `${w}: cannot read cost_thb directly`, `select cost_thb from products_mf limit 1`),
  no(w, `${w}: cannot select *`, `select * from products_mf limit 1`),
  no(w, `${w}: cannot filter by cost_thb`, `select count(*) from products_mf where cost_thb > 100`),
  no(w, `${w}: cannot write cost_thb`, `update products_mf set cost_thb = 1 where id = '${P1}'`),
  no(w, `${w}: cannot insert cost_thb`, `insert into products_mf (name, cost_thb) values ('x', 1)`),
  no(w, `${w}: cannot get it back from an update`, `update products_mf set name = name where id = '${P1}' returning cost_thb`),
  ok(w, `${w}: reads the other columns`, `select name || current_stock from products_mf where id = '${P1}'`, "ต้นทุน 150"),
].join("\n")).join("\n")}
${no("staff", "staff: get_product_costs refused", `select count(*) from get_product_costs(array['${P1}'::uuid])`)}
${no("staff", "staff: save_product (edit) refused", `select save_product('${P1}', ${product(",'cost_thb',1")})`)}
${no("staff", "staff: save_product (new) refused", `select save_product(null, ${product(",'cost_thb',1")})`)}
${ok("owner", "cost unchanged after the refused calls", `select cost_thb from products_mf where id = '${P1}'`, "123.45")}

${ok("admin", "admin: reads one cost", `select cost_thb from get_product_costs(array['${P1}'::uuid])`, "123.45")}
${ok("admin", "admin: a missing cost stays null, not 0", `select cost_thb is null from get_product_costs(array['${P2}'::uuid])`, "true")}
${ok("admin", "admin: every id asked for is answered", `select (select count(*) from get_product_costs((select array_agg(id) from products_mf))) = (select count(id) from products_mf)`, "true")}
${no("admin", "admin: save without cost_thb is refused", `select save_product('${P1}', ${product("")})`, "P0001")}
${no("admin", "admin: unknown product is refused", `select save_product(gen_random_uuid(), ${product(",'cost_thb',1")})`, "P0001")}
${ok("admin", "admin: edits a product with its cost", `select save_product('${P1}', ${product(",'cost_thb',200.5,'current_stock',999,'is_active',false")})`)}
${ok("owner", "edit: fields saved, stock and is_active untouched", `select concat_ws('|', name, unit, min_stock_level, default_warranty_months, cost_thb, image_urls::text, current_stock, is_active, model is null) from products_mf where id = '${P1}'`, "สินค้าใหม่|ชิ้น|2|12|200.50|{a,b}|50|t|t")}
${ok("admin", "admin: clears a cost", `select save_product('${P1}', ${product(",'cost_thb',null")})`)}
${ok("owner", "cleared cost is null", `select cost_thb is null from products_mf where id = '${P1}'`, "true")}
${ok("admin", "admin: adds a product", `select save_product(null, ${product(",'cost_thb',7,'current_stock',5")})`)}
${ok("owner", "new product: stock starts at 0, active", `select concat_ws('|', current_stock, is_active, cost_thb) from products_mf where name = 'สินค้าใหม่' and id <> '${P1}'`, "0|t|7.00")}
${ok("admin", "admin: retires a product as the delete button does", `update products_mf set is_active = false where id = '${P1}'`, "rows 1")}
${ok("admin", "admin: project costing still reads product costs", `select count(*) >= 0 from (select get_project_costing((select id from projects_mf limit 1))) x`, "true")}

${ok("staff", "staff: stock in", `insert into stock_in_mf (product_id, quantity, received_date) values ('${P2}', 5, current_date)`)}
${ok("staff", "staff: increment_stock", `select increment_stock('${P2}', 5)`)}
${ok("staff", "staff: decrement_stock", `select decrement_stock('${P2}', 2)`)}
${ok("owner", "stock is 10 + 5 - 2", `select current_stock from products_mf where id = '${P2}'`, "13")}
${ok("staff", "staff: stock out", `insert into stock_out_mf (id, product_id, quantity, sold_date, customer_name) values ('${P2}', '${P2}', 2, current_date, 'ลูกค้าทดสอบ A')`)}
${ok("staff", "staff: update_stock_out moves stock", `select update_stock_out(p_id => '${P2}', p_quantity => 5, p_sold_date => current_date, p_customer_name => 'ลูกค้าทดสอบ A', p_project_name => null, p_project_id => null, p_price => null, p_notes => null)`)}
${ok("owner", "stock is 13 - 3 more", `select current_stock from products_mf where id = '${P2}'`, "10")}
${ok("staff", "staff: create_conversion", `select create_conversion(current_date, 'n', '[{"direction":"out","product_id":"${P2}","quantity":2},{"direction":"in","product_id":"${P1}","quantity":1}]'::jsonb)`)}
${ok("owner", "conversion moved both products", `select string_agg(current_stock::text, '|' order by id) from products_mf where id in ('${P1}', '${P2}')`, "51|8")}
${ok("staff", "staff: update_conversion", `select update_conversion((select conversion_id from conversion_items_mf where product_id = '${P2}'), current_date, 'n', '[{"direction":"out","product_id":"${P2}","quantity":3},{"direction":"in","product_id":"${P1}","quantity":1}]'::jsonb)`)}
${ok("owner", "conversion edit corrected the stock", `select string_agg(current_stock::text, '|' order by id) from products_mf where id in ('${P1}', '${P2}')`, "51|7")}
${ok("staff", "staff: creates a QR code", `insert into qr_codes_mf (id, code, qr_number, batch_id, status) values ('${P1}', 'TEST-COST-1', 990001, '${P1}', 'unused')`)}
${ok("staff", "staff: registers it", `update qr_codes_mf set status = 'registered', product_id = '${P2}', customer_name = 'ลูกค้าทดสอบ A' where id = '${P1}'`, "rows 1")}
${ok("staff", "staff: reads it with its product", `select q.status || p.name from qr_codes_mf q join products_mf p on p.id = q.product_id where q.id = '${P1}'`, "registeredต้นทุน 2")}
insert into warranty_items_mf (stock_out_id, product_id, customer_name, purchase_date) values ('${P2}', '${P2}', 'ลูกค้าทดสอบ A', current_date);
${ok("staff", "staff: still reads warranty_items_mf", `select count(*) > 0 from warranty_items_mf`, "true")}

${ok("outsider", "outsider: no product", `select count(id) from products_mf`, "0")}
${ok("outsider", "outsider: no QR code", `select count(*) from qr_codes_mf`, "0")}
${ok("outsider", "outsider: no warranty", `select count(*) from warranty_items_mf`, "0")}
${no("outsider", "outsider: get_product_costs refused", `select count(*) from get_product_costs(array['${P1}'::uuid])`)}
${no("outsider", "outsider: save_product refused", `select save_product(null, ${product(",'cost_thb',1")})`)}

${TABLES.split(",").map((t) => no("anon", `anon: ${t} refused`, `select count(*) from ${t}`)).join("\n")}
${[`is_admin_mf('${ADMIN}')`, "next_delivery_doc_no()", "update_own_full_name('x')", `decrement_stock('${P2}', 1)`, `increment_stock('${P2}', 1)`, "create_conversion(current_date, 'n', '[]'::jsonb)", `increment_expected_received('${P2}', 1)`, `increment_expected_sold('${P2}', 1)`, "count(*) from get_product_costs(null)", "save_product(null, '{}')", "get_public_warranty('TEST-COST-1')"]
    .map((f) => no("anon", `anon: ${f.replace(/\(.*/, "")} refused`, `select ${f}`)).join("\n")}
${ok("service", "public warranty page (service role) still finds the code", `select get_public_warranty('TEST-COST-1')::text like '%TEST-COST-1%'`, "true")}
${ok("service", "public warranty has no customer name or cost", `select get_public_warranty('TEST-COST-1')::text ~ 'ลูกค้าทดสอบ|cost'`, "false")}
${ok("owner", "no policy lets anon read QR or warranty", `select count(*) from pg_policies where tablename in ('qr_codes_mf','warranty_items_mf') and permissive = 'PERMISSIVE' and roles && '{anon,public}' and qual = 'true'`, "0")}
${ok("owner", "anon has no right on any table in public", `select count(*) from pg_class c where relnamespace = 'public'::regnamespace and relkind in ('r','v','m','p') and has_table_privilege('anon', c.oid, 'select,insert,update,delete')`, "0")}
${ok("owner", "anon can execute no function in public", `select coalesce(string_agg(proname, ','), 'none') from pg_proc p where pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')`, "none")}
set role postgres;
create function zz_later() returns int language sql as 'select 1'; create table zz_later_t (id int);
reset role;
${ok("owner", "later objects: signed-in users yes, anon no", `select concat_ws('|', has_function_privilege('anon','zz_later()','execute'), has_table_privilege('anon','zz_later_t','select'), has_function_privilege('authenticated','zz_later()','execute'), has_table_privilege('authenticated','zz_later_t','select'))`, "f|f|t|t")}

${file("rollback/20261228000000_product_cost_lockdown_rollback.sql")}
${ok("staff", "rollback: the older app can select * again", `select count(*) > 0 from (select * from products_mf) x`, "true")}
${ok("anon", "rollback: anon still sees no QR row", `select count(*) from qr_codes_mf`, "0")}
${file("rollback/20261227000000_product_cost_access_rollback.sql")}
${ok("owner", "rollback: functions gone, cost data kept", `select concat_ws('|', to_regprocedure('get_product_costs(uuid[])') is null, (select cost_thb from products_mf where name = 'สินค้าใหม่' and id <> '${P1}'))`, "t|7.00")}
rollback;
`;
const r = spawnSync("docker", ["exec", "-i", `supabase_db_${LOCAL_PROJECT_ID}`, "psql", "-qAt", "-U", "postgres", "-d", "postgres"], { input: sql, encoding: "utf8" });
const lines = r.stdout.split(/\r?\n/).filter((l) => /^(PASS|FAIL) /.test(l));
const failed = lines.filter((l) => l.startsWith("FAIL"));
console.log(lines.join("\n"));
if (r.status !== 0) console.error(r.stderr);
console.log(`\n${lines.length - failed.length} passed, ${failed.length} failed`);
process.exit(r.status !== 0 || failed.length || !lines.length ? 1 : 0);
