// Shared helpers for the LOCAL test stack. Everything here refuses to touch anything that is not localhost.
import { spawnSync } from "node:child_process";

export const MINDFORM_REF = "bttgvxzbggexjazgyuhy";
export const APP_PORT = 3100;
export const FAKE_OPENAI_PORT = 3199; // tests/e2e/fakeOpenAI.ts (no real AI call in local tests)
// project_id in supabase/config.jsonc; names the local Docker containers (supabase_db_<id>, ...)
export const LOCAL_PROJECT_ID = "mindform_stock";

// Fake local-only accounts (they exist only in the local Supabase started by `supabase start`).
// Override the password with LOCAL_TEST_PASSWORD if you like; it is never used against a hosted project.
export const FAKE_USERS = {
  admin: { id: "e2e00000-0000-4000-8000-00000000000a", email: "admin@mindform.test" },
  staff: { id: "e2e00000-0000-4000-8000-00000000000b", email: "staff@mindform.test" },
};
export const FAKE_PASSWORD = process.env.LOCAL_TEST_PASSWORD || "local-only-fake-Passw0rd";

export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: opts.capture ? ["ignore", "pipe", "inherit"] : "inherit", shell: process.platform === "win32", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (exit ${r.status})`);
  return r.stdout ?? "";
}

export function assertLocalUrl(url, what) {
  const host = new URL(url).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error(`${what} is ${host}, not a local address - refusing to continue`);
  }
}

// Reads the local stack's URLs and keys from `supabase status -o env` (local demo keys, never printed).
export function localStatus() {
  const out = run("npx", ["supabase", "status", "-o", "env"], { capture: true });
  const env = Object.fromEntries(
    out.split(/\r?\n/).map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map((m) => [m[1], m[2]])
  );
  for (const k of ["API_URL", "ANON_KEY", "SERVICE_ROLE_KEY", "DB_URL"]) {
    if (!env[k]) throw new Error(`supabase status did not report ${k} - is the local stack running? (npx supabase start)`);
  }
  assertLocalUrl(env.API_URL, "API_URL");
  assertLocalUrl(env.DB_URL.replace(/^postgres(ql)?:/, "http:"), "DB_URL");
  return env;
}
