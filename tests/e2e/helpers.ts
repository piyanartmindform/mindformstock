// Shared helpers for the LOCAL UI tests (fake accounts from scripts/local-test/lib.mjs).
import type { Page } from "@playwright/test";

export const PASSWORD = process.env.LOCAL_TEST_PASSWORD || "local-only-fake-Passw0rd";
export const ADMIN = "admin@mindform.test";
export const STAFF = "staff@mindform.test";

export async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("อีเมล").fill(email);
  await page.getByLabel("รหัสผ่าน").fill(PASSWORD);
  await page.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}
