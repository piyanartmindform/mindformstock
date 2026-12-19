// Navigation (grouped Sidebar / BurgerMenu from the shared config). LOCAL Supabase + fake accounts only.
import { test, expect, type Page, type Locator } from "@playwright/test";
import { ADMIN, STAFF, login } from "./helpers";

const GROUPS = ["งานขายและโปรเจกต์", "สินค้าและสต็อก", "การส่งมอบงาน", "QR และการรับประกัน", "รายงาน"];
const desktop = () => test.skip(test.info().project.name !== "desktop", "desktop sidebar");
const mobile = () => test.skip(test.info().project.name !== "mobile", "mobile menu");
const sidebar = (page: Page) => page.getByRole("complementary", { name: "เมนูหลัก" });
const header = (scope: Locator, name: string) => scope.getByRole("button", { name, exact: true });

// only the given group is expanded, all others folded
async function expectOnlyOpen(scope: Locator, open: string | null) {
  for (const g of GROUPS) await expect(header(scope, g)).toHaveAttribute("aria-expanded", String(g === open));
}

// signed out for real: protected pages send us back to the login page
async function expectSignedOut(page: Page) {
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/login/);
}

test.describe("desktop sidebar", () => {
  test.beforeEach(() => desktop()); // each test gets a fresh browser context, so saved menu state starts empty

  test("opens only the current page's group, and highlights exactly one entry", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/projects");
    await expectOnlyOpen(sidebar(page), "งานขายและโปรเจกต์");
    await page.goto("/stock-out/expected"); // stock-out now lives under สินค้าและสต็อก
    await expectOnlyOpen(sidebar(page), "สินค้าและสต็อก");
    await expect(sidebar(page).locator('[aria-current="page"]')).toHaveText("ขายออก");
    await page.goto("/warranty/register");
    await expect(sidebar(page).locator('[aria-current="page"]')).toHaveText("ลงทะเบียนประกัน");
    await page.goto("/");
    await expectOnlyOpen(sidebar(page), null);
    await expect(sidebar(page).locator('[aria-current="page"]')).toHaveText("หน้าหลัก");
  });

  test("groups fold and unfold; moving to another group's page opens just that group", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/reports");
    await header(sidebar(page), "รายงาน").click();
    await expect(sidebar(page).getByRole("link", { name: "รายงาน" })).toBeHidden();
    await header(sidebar(page), "การส่งมอบงาน").click();
    await expect(sidebar(page).getByRole("link", { name: "รอบส่ง / ใบส่งงาน" })).toBeVisible();
    await page.goto("/products");
    await expectOnlyOpen(sidebar(page), "สินค้าและสต็อก");
  });

  test("admin-only entries exist only for admin", async ({ page }) => {
    await login(page, ADMIN);
    await page.goto("/warranty");
    await expect(sidebar(page).getByRole("link", { name: "สร้างชุด QR" })).toBeVisible();
    await page.goto("/reports");
    await expect(sidebar(page).getByRole("link", { name: "สรุปต้นทุนสินค้า" })).toBeVisible();
  });

  test("staff has no admin-only entries at all", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/warranty");
    await expect(sidebar(page).locator('a[href="/warranty/generate"], a[href="/reports/cost"]')).toHaveCount(0);
  });

  test("the narrow bar keeps a label under every icon and is remembered", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/");
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(240);
    await sidebar(page).getByRole("button", { name: "ย่อแถบเมนู" }).click();
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(88);
    const products = sidebar(page).getByRole("link", { name: "สินค้า", exact: true });
    await expect(products.getByText("สินค้า")).toBeVisible(); // readable without hover
    expect((await products.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await page.reload();
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(88);
    await sidebar(page).getByRole("button", { name: "ขยายแถบเมนู" }).click();
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(240);
  });

  for (const [who, email] of [["admin", ADMIN], ["staff", STAFF]] as const) {
    test(`${who} can log out from the full sidebar`, async ({ page }) => {
      await login(page, email);
      await page.goto("/customers");
      const out = sidebar(page).getByRole("button", { name: "ออกจากระบบ" });
      await expect(out).toBeInViewport(); // pinned at the bottom, not scrolled away with the menu
      expect((await out.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await out.click();
      await expectSignedOut(page);
    });
  }

  test("narrow bar keeps a labelled, touch-sized log out button", async ({ page }) => {
    await login(page, ADMIN); // admin has the longest menu
    await page.goto("/");
    await sidebar(page).getByRole("button", { name: "ย่อแถบเมนู" }).click();
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(88);
    const out = sidebar(page).getByRole("button", { name: "ออกจากระบบ" });
    await expect(out.getByText("ออกจากระบบ")).toBeVisible();
    await expect(out).toBeInViewport();
    const box = (await out.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(48);
    expect(box.width).toBeLessThanOrEqual(88);
    await out.click();
    await expectSignedOut(page);
  });

  test("tablet: full sidebar with labels by default, page does not overflow", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await login(page, ADMIN);
    await page.goto("/projects");
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(240);
    await expect(sidebar(page).getByRole("link", { name: "โปรเจกต์" })).toBeVisible();
    await expect(sidebar(page).getByRole("button", { name: "ออกจากระบบ" })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  });
});

test.describe("mobile menu", () => {
  test.beforeEach(() => mobile());

  test("drawer opens only the current group, groups fold, it covers the bottom bar, Escape closes", async ({ page }) => {
    await login(page, ADMIN);
    await page.goto("/deliveries");
    await page.getByRole("button", { name: "เปิดเมนู" }).click();
    const menu = page.getByRole("dialog", { name: "เมนู" });
    await expect(menu).toBeVisible();
    await expectOnlyOpen(menu, "การส่งมอบงาน");
    await expect(menu.locator('[aria-current="page"]')).toHaveText("รอบส่ง / ใบส่งงาน");
    await header(menu, "QR และการรับประกัน").click();
    await expect(menu.getByRole("link", { name: "สร้างชุด QR" })).toBeVisible();
    const h = await header(menu, "QR และการรับประกัน").boundingBox();
    expect(h!.height).toBeGreaterThanOrEqual(48);
    const covering = await page.evaluate(() => {
      const nav = Array.from(document.querySelectorAll("nav")).find((n) => n.textContent?.includes("รับเข้า") && getComputedStyle(n).position === "fixed")!;
      const r = nav.getBoundingClientRect();
      return document.elementFromPoint(r.right - 10, r.top + 10)?.closest('[role="dialog"]') !== null;
    });
    expect(covering).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });

  test("choosing an entry navigates and closes the drawer; staff has no admin entries", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/");
    await page.getByRole("button", { name: "เปิดเมนู" }).click();
    const menu = page.getByRole("dialog", { name: "เมนู" });
    await expect(menu.locator('a[href="/warranty/generate"], a[href="/reports/cost"]')).toHaveCount(0);
    await header(menu, "งานขายและโปรเจกต์").click();
    await menu.getByRole("link", { name: "โปรเจกต์" }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(menu).toBeHidden();
  });

  test("log out from the drawer still works (shared routine with the sidebar)", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/");
    await expect(sidebar(page)).toBeHidden(); // no desktop sidebar on phones
    await page.getByRole("button", { name: "เปิดเมนู" }).click();
    await page.getByRole("dialog", { name: "เมนู" }).getByRole("button", { name: "ออกจากระบบ" }).click();
    await expectSignedOut(page);
  });

  test("bottom bar keeps its shortcuts and the save bar sits above it", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/stock-in/new");
    const bottom = page.locator("nav.fixed").filter({ hasText: "รับเข้า" });
    for (const l of ["หน้าหลัก", "รับเข้า", "ขายออก", "QR/ประกัน", "สินค้า"]) await expect(bottom.getByText(l, { exact: true })).toBeVisible();
    await expect(bottom.locator('[aria-current="page"]')).toHaveText("รับเข้า");
    const save = page.getByRole("button", { name: /บันทึก/ }).last();
    const [s, n] = [await save.boundingBox(), await bottom.boundingBox()];
    expect(s!.y + s!.height).toBeLessThanOrEqual(n!.y);
  });
});

test("dashboard quick-sale card is readable (brand background, not blank)", async ({ page }) => {
  await login(page, STAFF);
  await page.goto("/");
  const card = page.getByRole("link", { name: /\+ ขายออก/ }).locator("div").first();
  await expect(card).toBeVisible();
  await expect(card).toHaveCSS("background-color", "rgb(43, 158, 212)");
});
