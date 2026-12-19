// UI regression tests — LOCAL ONLY. Run against `next dev` started by scripts/local-test/dev-local.mjs, which is
// wired to the local Supabase (fake data from supabase/local/seed.sql). See scripts/local-test/README.md.
import { defineConfig } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100";
if (!["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname)) {
  throw new Error(`E2E_BASE_URL must be local, got ${baseURL}`);
}

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "test-results/e2e-report" }]],
  outputDir: "test-results/e2e",
  use: { baseURL, trace: "retain-on-failure", screenshot: "only-on-failure", locale: "th-TH", timezoneId: "Asia/Bangkok" },
  projects: [
    { name: "desktop", use: { browserName: "chromium", viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { browserName: "chromium", viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
  ],
});
