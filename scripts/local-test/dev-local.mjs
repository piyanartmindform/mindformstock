// Starts `next dev` on port 3100 wired to the LOCAL Supabase only. Process env overrides .env.local, so the
// MINDFORM keys in .env.local are not used (and the service key is replaced with the local one).
import { spawn } from "node:child_process";
import { APP_PORT, localStatus } from "./lib.mjs";

const s = localStatus();
const env = {
  ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: s.API_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: s.ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: s.SERVICE_ROLE_KEY,
  NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${APP_PORT}`,
  // Phase 2C: the "read PDF/photo" step uses the MOCK reader locally (fake data, no AI call, file never sent)
  MF_AI_MODE: process.env.MF_AI_MODE ?? "mock",
};
console.log(`next dev on http://127.0.0.1:${APP_PORT} -> Supabase ${s.API_URL} (local)`);
spawn("npx", ["next", "dev", "-p", String(APP_PORT), "-H", "127.0.0.1"], { env, stdio: "inherit", shell: process.platform === "win32" })
  .on("exit", (code) => process.exit(code ?? 0));
