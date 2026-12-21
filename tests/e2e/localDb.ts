// Owner-level SQL for e2e tests, on the LOCAL test database only. Some test setups can't go through an API role by
// design (the AI switch, temporarily removing a privilege), so they run psql inside the local Supabase container.
//
// Safety, checked every time:
//  1. the tests point at a local API (127.0.0.1 / localhost);
//  2. Docker itself is local: DOCKER_HOST (if set) and the active context endpoint must be npipe://, unix://, or
//     tcp:// to 127.0.0.1 / [::1] / localhost. ssh://, any other host and the wildcards 0.0.0.0 / [::] are refused;
//  3. the container is this repo's local DB (supabase_db_<project_id from supabase/config.jsonc>), running, with its
//     Postgres port published on loopback (127.0.0.1 / [::1]) or on all interfaces (0.0.0.0 / [::]) - the owner
//     accepted the wildcard because Docker Desktop 29 + Supabase CLI 3.7 cannot publish on loopback only; the SQL
//     itself never uses that port (it runs through `docker exec` on the local Docker). A specific other address
//     (e.g. a LAN IP) is refused
//     because it exposes the database to the network.
// Any failed check throws: the test FAILS, it is never skipped.
//  4. every statement that changes data or privileges runs in ONE transaction that first checks
//     runtime_settings_mf.environment = 'test' (and that no non-test customers exist) and aborts otherwise;
//  5. helpers restore exactly the state they found (not a hard-coded value).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const LOCAL_HOSTS = ["127.0.0.1", "localhost"];
/** npipe:// or unix:// (same machine), or tcp:// to loopback. ssh://, other hosts and 0.0.0.0 / [::] are refused. */
export const isLocalDockerEndpoint = (e: string) => /^(npipe:\/\/|unix:\/\/|tcp:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d+\/?$)/.test(e);
/** A published port as `docker port` prints it: loopback (127.0.0.1 / [::1]) or the all-interfaces wildcard
 *  (0.0.0.0 / [::], owner decision - see the header). Any specific other address is refused. */
export const isLocalBinding = (p: string) => /^(127\.0\.0\.1|\[::1\]|0\.0\.0\.0|\[::\]):\d+$/.test(p);

function run(cmd: string, args: string[], input?: string) {
  return spawnSync(cmd, args, { input, encoding: "utf8" });
}

let checked: string | null = null;
function container(): string {
  if (checked) return checked;
  const api = process.env.E2E_API_URL ?? "";
  if (!api || !LOCAL_HOSTS.includes(new URL(api).hostname)) throw new Error(`localDb: E2E_API_URL is not local (${api || "unset"})`);

  const endpoints = [process.env.DOCKER_HOST || null, run("docker", ["context", "inspect", "-f", "{{.Endpoints.docker.Host}}"]).stdout.trim()];
  for (const e of endpoints) {
    if (e !== null && !isLocalDockerEndpoint(e)) throw new Error(`localDb: Docker endpoint is not loopback/local (${e || "unknown"})`);
  }

  const projectId = readFileSync("supabase/config.jsonc", "utf8").match(/^\s*"project_id":\s*"([^"]+)"/m)?.[1];
  if (projectId !== "mindform_stock") throw new Error(`localDb: unexpected project_id ${projectId}`);
  const name = `supabase_db_${projectId}`;
  if (run("docker", ["inspect", "-f", "{{.State.Running}}", name]).stdout.trim() !== "true") throw new Error(`localDb: ${name} is not running`);
  const ports = run("docker", ["port", name, "5432/tcp"]).stdout.trim().split(/\r?\n/).filter(Boolean);
  if (!ports.length || !ports.every(isLocalBinding)) {
    throw new Error(
      `localDb: ${name} publishes [${ports.join(", ")}] - not a local binding (expected 127.0.0.1, [::1], 0.0.0.0 or [::]) - refusing`,
    );
  }
  checked = name;
  return name;
}

function psql(sql: string): string {
  const r = run("docker", ["exec", "-i", container(), "psql", "-q", "-At", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"], sql);
  if (r.status !== 0) throw new Error(`localDb failed: ${r.stderr || r.error}`);
  return r.stdout.trim();
}

/** Read-only query (no guard needed beyond the target checks). */
export function localRead(sql: string): string {
  return psql(`begin read only;\n${sql};\ncommit;`);
}

/** A change to data or privileges: refused unless this database says it is a test database. */
const GUARD = `do $$ begin
  if not exists (select 1 from public.runtime_settings_mf where environment = 'test') then
    raise exception 'localDb: refusing - runtime_settings_mf.environment is not ''test''';
  end if;
  if exists (select 1 from public.customers_mf where name not like 'ลูกค้าทดสอบ%') then
    raise exception 'localDb: refusing - this database has non-test customers';
  end if;
end $$;`;

export function localChange(sql: string): void {
  psql(`begin;\n${GUARD}\n${sql};\ncommit;`);
}

/** Proves the guard: inside a transaction that is always rolled back, mark the DB 'production' and run the guard.
 *  Returns the error text (expected), or "" if the guard let it through. Changes nothing. */
export function guardSelfTest(): string {
  const r = run(
    "docker",
    ["exec", "-i", container(), "psql", "-q", "-At", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
    `begin;\nupdate public.runtime_settings_mf set ai_extract_mode = 'off', environment = 'production';\n${GUARD}\nrollback;`,
  );
  return r.status === 0 ? "" : r.stderr;
}

/** Runs every target check now and throws if one fails (call at the start of a test: a failure FAILS the test). */
export function assertLocalTestDb(): void {
  container();
}

/** Run fn with the AI reading switch at `mode`, then put back whatever it was. */
export async function withAiMode(mode: "off" | "mock" | "live", fn: () => Promise<void>) {
  const before = localRead("select ai_extract_mode from public.runtime_settings_mf");
  if (before !== "off" && before !== "mock" && before !== "live") throw new Error(`localDb: unexpected AI mode ${before}`);
  localChange(`update public.runtime_settings_mf set ai_extract_mode = '${mode}', updated_at = now()`);
  try {
    await fn();
  } finally {
    localChange(`update public.runtime_settings_mf set ai_extract_mode = '${before}', updated_at = now()`);
  }
}

/** Run fn with SELECT on public.<table> taken from <role>, then grant it back only if it was granted directly. */
export async function withoutSelect(table: string, role: "authenticated" | "anon", fn: () => Promise<void>) {
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) throw new Error(`localDb: bad table name ${table}`);
  const granted =
    localRead(`select count(*) from information_schema.role_table_grants
               where table_schema = 'public' and table_name = '${table}' and grantee = '${role}' and privilege_type = 'SELECT'`) === "1";
  if (!granted) throw new Error(`localDb: ${role} has no direct SELECT on ${table} - nothing to take away`);
  localChange(`revoke select on public.${table} from ${role}`);
  try {
    await fn();
  } finally {
    localChange(`grant select on public.${table} to ${role}`);
  }
}
