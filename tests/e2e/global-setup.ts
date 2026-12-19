// Refuses to run unless the app under test talks to the LOCAL Supabase, then hands the local service key to the
// tests (for read-back checks only). Nothing here can reach MINDFORM.
import { execSync } from "node:child_process";

export default async function globalSetup() {
  const out = execSync("npx supabase status -o env", { encoding: "utf8" });
  const env = Object.fromEntries(
    out.split(/\r?\n/).map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter((m): m is RegExpMatchArray => Boolean(m)).map((m) => [m[1], m[2]])
  );
  const api = env.API_URL;
  if (!api || !["127.0.0.1", "localhost"].includes(new URL(api).hostname)) {
    throw new Error(`local Supabase not running or not local (API_URL=${api ?? "none"})`);
  }
  // The running app must be wired to the same local Supabase. NEXT_PUBLIC_* values are inlined into the
  // client JS, so scan the scripts the login page loads.
  const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100";
  const html = await (await fetch(`${base}/login`)).text();
  const chunks = Array.from(html.matchAll(/src="(\/_next\/static\/[^"]+\.js)"/g), (m) => m[1]);
  const js = (await Promise.all(chunks.map(async (c) => (await fetch(`${base}${c}`)).text()))).join("\n");
  if (/[a-z0-9]{20}\.supabase\.co/.test(js) || !js.includes(new URL(api).host)) {
    throw new Error("the app at E2E_BASE_URL is not wired to the local Supabase - start it with scripts/local-test/dev-local.mjs");
  }
  process.env.E2E_API_URL = api;
  process.env.E2E_SERVICE_KEY = env.SERVICE_ROLE_KEY;
  process.env.E2E_ANON_KEY = env.ANON_KEY; // public key of the LOCAL stack, for direct API permission checks
}
