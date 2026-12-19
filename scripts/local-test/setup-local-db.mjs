// Builds the LOCAL test database: live schema (structure only) -> Projects migration -> fake users -> fake data.
//
//   npx supabase start                     (needs Docker Desktop)
//   node scripts/local-test/setup-local-db.mjs
//
// The only contact with MINDFORM is a read-only, structure-only dump (no rows) the first time, saved to
// supabase/local/schema.sql (git-ignored). Everything else runs against the local stack only.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { FAKE_PASSWORD, FAKE_USERS, MINDFORM_REF, localStatus, run } from "./lib.mjs";

const status = localStatus(); // throws unless the local stack is up and local
const SCHEMA = "supabase/local/schema.sql";

if (!existsSync(SCHEMA)) {
  const linked = existsSync("supabase/.temp/project-ref") ? readFileSync("supabase/.temp/project-ref", "utf8").trim() : "";
  if (linked !== MINDFORM_REF) throw new Error(`linked project is "${linked}", expected ${MINDFORM_REF} - refusing to dump`);
  console.log(`Dumping the live schema (structure only, no data) from ${MINDFORM_REF} -> ${SCHEMA}`);
  run("npx", ["supabase", "db", "dump", `--remote=${MINDFORM_REF}`, "--schema", "public", "-f", SCHEMA]);
}

// `supabase db query` runs one statement at a time, so whole files go through psql inside the LOCAL db container
// (the container only exists for the local stack started by `supabase start`).
const DB_CONTAINER = run("docker", ["ps", "--filter", "name=^supabase_db_", "--format", "{{.Names}}"], { capture: true }).trim();
if (!DB_CONTAINER || DB_CONTAINER.includes("\n")) throw new Error(`expected one local supabase_db_ container, got "${DB_CONTAINER}"`);
const local = (file) => {
  console.log(`local db (${DB_CONTAINER}) <- ${file}`);
  const r = spawnSync("docker", ["exec", "-i", DB_CONTAINER, "psql", "-q", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
    { input: readFileSync(file), stdio: ["pipe", "ignore", "inherit"] });
  if (r.status !== 0) throw new Error(`loading ${file} failed (exit ${r.status})`);
};

// fresh local public schema each time
local("supabase/local/reset-public.sql");
local(SCHEMA);
local("supabase/migrations/20261219000000_projects_phase1.sql");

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
console.log("\nLocal test DB ready. Next: node scripts/local-test/dev-local.mjs, then npm run test:e2e");
