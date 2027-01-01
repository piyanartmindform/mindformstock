// Builds the LOCAL test database: live schema (structure only) -> Projects + Quotations migrations -> fake users -> fake data.
//
//   npx supabase start                     (needs Docker Desktop)
//   node scripts/local-test/setup-local-db.mjs
//
// The only contact with MINDFORM is a read-only, structure-only dump (no rows) the first time, saved to
// supabase/local/schema.sql (git-ignored). Everything else runs against the local stack only.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { FAKE_PASSWORD, FAKE_USERS, LOCAL_PROJECT_ID, MINDFORM_REF, localStatus, run } from "./lib.mjs";

const status = localStatus(); // throws unless the local stack is up and local
const SCHEMA = "supabase/local/schema.sql";

if (!existsSync(SCHEMA)) {
  const linked = existsSync("supabase/.temp/project-ref") ? readFileSync("supabase/.temp/project-ref", "utf8").trim() : "";
  if (linked !== MINDFORM_REF) throw new Error(`linked project is "${linked}", expected ${MINDFORM_REF} - refusing to dump`);
  console.log(`Dumping the live schema (structure only, no data) from ${MINDFORM_REF} -> ${SCHEMA}`);
  run("npx", ["supabase", "db", "dump", `--remote=${MINDFORM_REF}`, "--schema", "public", "-f", SCHEMA]);
}

// `supabase db query` runs one statement at a time, so whole files go through psql inside the LOCAL db container.
// The container is pinned by name: supabase_db_<project_id from supabase/config.jsonc>, and must be the one
// publishing the DB port that `supabase status` reports, on 127.0.0.1. Anything else -> refuse.
const projectId = readFileSync("supabase/config.jsonc", "utf8").match(/^\s*"project_id":\s*"([^"]+)"/m)?.[1];
if (projectId !== LOCAL_PROJECT_ID) throw new Error(`supabase/config.jsonc project_id is "${projectId}", expected "${LOCAL_PROJECT_ID}"`);
const DB_CONTAINER = `supabase_db_${LOCAL_PROJECT_ID}`;
const dbPort = new URL(status.DB_URL.replace(/^postgres(ql)?:/, "http:")).port;
const docker = (args) => spawnSync("docker", args, { encoding: "utf8" });
const running = docker(["inspect", "-f", "{{.State.Running}}", DB_CONTAINER]).stdout.trim();
if (running !== "true") throw new Error(`local test DB container ${DB_CONTAINER} is not running (npx supabase start)`);
const published = docker(["port", DB_CONTAINER, "5432/tcp"]).stdout.trim().split(/\r?\n/);
if (!published.includes(`127.0.0.1:${dbPort}`) && !published.includes(`0.0.0.0:${dbPort}`)) {
  throw new Error(`${DB_CONTAINER} publishes [${published.join(", ")}], not the local DB port ${dbPort} - refusing`);
}
const local = (file, input = readFileSync(file)) => {
  console.log(`local db (${DB_CONTAINER}) <- ${file}`);
  const r = spawnSync("docker", ["exec", "-i", DB_CONTAINER, "psql", "-q", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
    { input, stdio: ["pipe", "ignore", "inherit"] });
  if (r.status !== 0) throw new Error(`loading ${file} failed (exit ${r.status})`);
};

// Before dropping anything: refuse if this database holds customers that are not our fake ones.
local("(guard)", `do $$ begin
  if to_regclass('public.customers_mf') is not null
     and exists (select 1 from public.customers_mf where name not like 'ลูกค้าทดสอบ%') then
    raise exception 'this database has non-test customers - refusing to reset it';
  end if;
end $$;`);

// fresh local public schema each time
local("supabase/local/reset-public.sql");
local(SCHEMA);
local("supabase/migrations/20261219000000_projects_phase1.sql");
local("supabase/migrations/20261220000000_quotations_phase2a.sql");
local("supabase/migrations/20261221000000_documents_phase2b.sql");
local("supabase/migrations/20261222000000_documents_phase2c.sql");
local("supabase/migrations/20261223000000_smart_import.sql");
local("supabase/migrations/20261224000000_ai_reading.sql");
local("supabase/migrations/20261225000000_cost_mapping.sql");
local("supabase/migrations/20261227000000_product_cost_access.sql");
local("supabase/migrations/20261228000000_product_cost_lockdown.sql");
local("supabase/migrations/20261229000000_cost_compare.sql");
local("supabase/migrations/20261230000000_cost_budget.sql");
local("supabase/migrations/20261231000000_purchase_orders.sql");
// This is the LOCAL test database: mark it so (the migration's default is 'production' + AI off). Only here may
// the mock reader store results; Production stays 'production' + 'off' and no API role can change it.
local("(mark as test database)", "update public.runtime_settings_mf set environment = 'test', ai_extract_mode = 'mock', updated_at = now();");

// fake auth users via the LOCAL auth admin API (service key of the local stack only)
for (const [role, u] of Object.entries(FAKE_USERS)) {
  const res = await fetch(`${status.API_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: status.SERVICE_ROLE_KEY, Authorization: `Bearer ${status.SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ id: u.id, email: u.email, password: FAKE_PASSWORD, email_confirm: true }),
  });
  if (!res.ok && res.status !== 422) throw new Error(`creating fake ${role} user failed: ${res.status} ${await res.text()}`);
  console.log(`fake ${role} user ${u.email}: ${res.ok ? "created" : "already exists"}`);
}

local("supabase/local/seed.sql");
// Production has this trigger (every new account gets a staff profile). It sits on auth.users, so the dump of the
// public schema above does not bring it. Last, because the fake accounts get their profiles from the seed.
local("(sign-up trigger)", "drop trigger if exists on_auth_user_created_mf on auth.users; create trigger on_auth_user_created_mf after insert on auth.users for each row execute function public.handle_new_user();");
console.log("\nLocal test DB ready. Next: node scripts/local-test/dev-local.mjs, then npm run test:e2e");
