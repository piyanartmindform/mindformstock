// Starts `next dev` on port 3100 wired to the LOCAL Supabase only. Process env overrides .env.local, so the
// MINDFORM keys in .env.local are not used (and the service key is replaced with the local one).
import { spawn } from "node:child_process";
import { APP_PORT, FAKE_OPENAI_PORT, localStatus } from "./lib.mjs";

const s = localStatus();
const env = {
  ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: s.API_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: s.ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: s.SERVICE_ROLE_KEY,
  NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${APP_PORT}`,
  // "read PDF/photo": the MOCK reader (fake data) and the real reader pointed at a FAKE OpenAI on this machine
  // (tests/e2e/fakeOpenAI.ts, started by the e2e test). Always a fake key and a local URL: a real key in .env.local
  // or in the shell is never used by the dev server, so e2e runs cost nothing. Real calls: scripts/ai-eval only.
  MF_AI_MODE: "mock,live",
  OPENAI_API_KEY: "local-fake-key",
  OPENAI_BASE_URL: `http://127.0.0.1:${FAKE_OPENAI_PORT}/v1`,
  OPENAI_MODEL: "",
};
console.log(`next dev on http://127.0.0.1:${APP_PORT} -> Supabase ${s.API_URL} (local)`);
spawn("npx", ["next", "dev", "-p", String(APP_PORT), "-H", "127.0.0.1"], { env, stdio: "inherit", shell: process.platform === "win32" })
  .on("exit", (code) => process.exit(code ?? 0));
