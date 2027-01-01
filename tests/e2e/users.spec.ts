// "Manage users": who may use the system (the allowlist mf_authorized_users) is shown and changed here, by an admin only.
// LOCAL Supabase + invented accounts only.
import { expect, type Page } from "@playwright/test";
import { ADMIN, PASSWORD, STAFF, login, test } from "./helpers";
import { localChange, localRead } from "./localDb";

const idOf = (email: string) => localRead(`select id from auth.users where email = '${email}'`);
const allowed = (email: string) => localRead(`select count(*) from mf_authorized_users where user_id = '${idOf(email)}'`) === "1";
const noAccess = (page: Page) => page.getByRole("heading", { name: "บัญชีนี้ไม่มีสิทธิ์ใช้งาน" });
const card = (page: Page, email: string) => page.getByTestId("user-card").filter({ hasText: email });

test("admin adds a user who can work at once, suspends the account, and allows it again", async ({ page, browser, baseURL }) => {
  const email = `new-${crypto.randomUUID().slice(0, 8)}@mindform.test`;
  const other = await (await browser.newContext({ baseURL })).newPage();
  const opens = async () => { await other.goto("/"); await expect(other.getByText("สินค้าทั้งหมด")).toBeVisible(); };
  page.on("dialog", (d) => d.accept());
  try {
    await login(page, ADMIN);
    await page.goto("/settings/users");
    await page.getByRole("button", { name: "+ เพิ่ม User" }).click();
    await page.getByLabel("อีเมล").fill(email);
    await page.getByLabel("รหัสผ่าน").fill(PASSWORD);
    await page.getByLabel("ชื่อ").fill("พนักงานทดสอบ");
    await page.getByLabel("Role").selectOption("admin");
    await page.getByRole("button", { name: "บันทึก" }).click();
    await expect(card(page, email)).toContainText("ใช้งานได้");
    expect(localRead(`select role || ' ' || full_name from profiles_mf where id = '${idOf(email)}'`)).toBe("admin พนักงานทดสอบ");
    await login(other, email);
    await opens();

    await card(page, email).getByRole("button", { name: "ระงับ" }).click();
    await expect(card(page, email)).toContainText("ยังไม่อนุญาต");
    expect(allowed(email)).toBe(false);
    await other.goto("/");
    await expect(noAccess(other)).toBeVisible();
    // a suspended admin cannot let themself back in
    expect((await other.request.patch(`/api/users/${idOf(email)}`, { data: { allowed: true } })).status()).toBe(403);
    await page.reload();
    await expect(card(page, email)).toContainText("ยังไม่อนุญาต");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `test-results/users-${test.info().project.name}.png`, fullPage: true });

    await card(page, email).getByRole("button", { name: "อนุญาต" }).click();
    await expect(card(page, email)).toContainText("ใช้งานได้");
    await opens();
  } finally {
    await other.context().close();
    localChange(`delete from auth.users where email = '${email}'`);
  }
});

test("staff cannot change access, and an admin cannot suspend themself", async ({ page }) => {
  const [admin, staff] = [idOf(ADMIN), idOf(STAFF)];
  await login(page, STAFF);
  for (const data of [{ allowed: false }, { allowed: true }, { role: "admin" }]) {
    expect((await page.request.patch(`/api/users/${admin}`, { data })).status()).toBe(403);
  }
  await page.context().clearCookies();
  expect((await page.request.patch(`/api/users/${staff}`, { data: { allowed: false } })).status()).toBe(403);

  await login(page, ADMIN);
  await page.goto("/settings/users");
  await expect(card(page, ADMIN)).toContainText("ใช้งานได้");
  await expect(card(page, ADMIN).getByRole("button")).toHaveCount(0);
  expect((await page.request.patch(`/api/users/${admin}`, { data: { allowed: false } })).status()).toBe(400);
  expect((await page.request.patch(`/api/users/${staff}`, { data: { allowed: "no" } })).status()).toBe(400);
  expect(allowed(ADMIN) && allowed(STAFF)).toBe(true);
});
