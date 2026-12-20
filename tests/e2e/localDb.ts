// Owner-level SQL for e2e tests, on the LOCAL test database only. Some test setups can't go through an API role by
// design (the AI switch, temporarily removing a privilege), so they run psql inside the local Supabase container.
//
// Safety, checked every time:
//  1. the tests point at a local API (127.0.0.1 / localhost);
//  2. Docker itself is local (context endpoint npipe:// or unix://, never tcp:// or ssh://);
//  3. the container is this repo's local DB (supabase_db_<project_id from supabase/config.jsonc>), running, with its
//     Postgres port published only on the loopback / local interfaces;
//  4. every statement that changes data or privileges runs in ONE transaction that first checks
//     runtime_settings_mf.environment = 'test' (and that no non-test customers exist) and aborts otherwise;
//  5. helpers restore exactly the state they found (not a hard-coded value).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const LOCAL_HOSTS = ["127.0.0.1", "localhost"];

function run(cmd: string, args: string[], input?: string) {
  return spawnSync(cmd, args, { input, encoding: "utf8" });
}

let checked: string | null = null;
function container(): string {
  if (checked) return checked;
  const api = process.env.E2E_API_URL ?? "";
  if (!api || !LOCAL_HOSTS.includes(new URL(api).hostname)) throw new Error(`localDb: E2E_API_URL is not local (${api || "unset"})`);

  const endpoint = run("docker", ["context", "inspect", "-f", "{{.Endpoints.docker.Host}}"]).stdout.trim();
  if (!/^(npipe|unix):\/\//.test(endpoint)) throw new Error(`localDb: Docker endpoint is not local (${endpoint || "unknown"})`);

  const projectId = readFileSync("supabase/config.jsonc", "utf8").match(/^\s*"project_id":\s*"([^"]+)"/m)?.[1];
  if (projectId !== "mindform_stock") throw new Error(`localDb: unexpected project_id ${projectId}`);
  const name = `supabase_db_${projectId}`;
  if (run("docker", ["inspect", "-f", "{{.State.Running}}", name]).stdout.trim() !== "true") throw new Error(`localDb: ${name} is not running`);
  const ports = run("docker", ["port", name, "5432/tcp"]).stdout.trim().split(/\r?\n/).filter(Boolean);
  if (!ports.length || !ports.every((p) => /^(127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d+$/.test(p))) {
    throw new Error(`localDb: ${name} publishes [${ports.join(", ")}] - not a local-only database`);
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

export function dockerAvailable(): boolean {
  try {
    container();
    return true;
  } catch {
    return false;
  }
}

/** Run fn with the AI reading switch at `mode`, then put back whatever it was. */
export async function withAiMode(mode: "off" | "mock", fn: () => Promise<void>) {
  const before = localRead("select ai_extract_mode from public.runtime_settings_mf");
  if (before !== "off" && before !== "mock") throw new Error(`localDb: unexpected AI mode ${before}`);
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
