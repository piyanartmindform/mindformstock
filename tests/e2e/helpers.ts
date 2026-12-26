// Shared helpers for the LOCAL UI tests (fake accounts from scripts/local-test/lib.mjs).
import { test as base, type Page } from "@playwright/test";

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

/** An error shown on the page. Next's own screen-reader announcer (the page title after a navigation) is also role="alert". */
export const alertText = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)').filter({ hasText: /\S/ });

const usable = (page: Page) =>
  page.waitForFunction(() =>
    Array.from(document.querySelectorAll("body input, body select, body textarea, body button")).every((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$"))),
  );

/** `test` whose page.goto() and page.reload() also wait until React has taken over every form control. A page is "loaded"
 *  slightly before that, and what a script types or picks in between is lost (a person is never that fast). */
export const test = base.extend({
  page: async ({ page }, use) => {
    const goto = page.goto.bind(page);
    const reload = page.reload.bind(page);
    page.goto = async (...args) => {
      const response = await goto(...args);
      await usable(page);
      return response;
    };
    page.reload = async (...args) => {
      const response = await reload(...args);
      await usable(page);
      return response;
    };
    await use(page);
  },
});
