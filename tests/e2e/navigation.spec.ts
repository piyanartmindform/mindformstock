// Navigation (grouped Sidebar / BurgerMenu from the shared config). LOCAL Supabase + fake accounts only.
import { test, expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, login } from "./helpers";

const GROUPS = ["งานขายและโปรเจกต์", "สินค้าและสต็อก", "การส่งมอบงาน", "QR และการรับประกัน", "รายงาน"];
const desktop = () => test.skip(test.info().project.name !== "desktop", "desktop sidebar");
const mobile = () => test.skip(test.info().project.name !== "mobile", "mobile menu");
const sidebar = (page: Page) => page.getByRole("complementary", { name: "เมนูหลัก" });

test.describe("desktop sidebar", () => {
  test.beforeEach(() => desktop()); // each test gets a fresh browser context, so saved menu state starts empty

  test("shows the five groups; admin-only entries only for admin", async ({ page }) => {
    await login(page, ADMIN);
    await page.goto("/projects");
    for (const g of GROUPS) await expect(sidebar(page).getByRole("button", { name: g })).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "สร้าง QR Batch" })).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "สรุปต้นทุนสินค้า" })).toBeVisible();
  });

  test("staff does not see admin-only entries", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/");
    await expect(sidebar(page).getByRole("link", { name: "รับสินค้าเข้า" })).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "สร้าง QR Batch" })).toHaveCount(0);
    await expect(sidebar(page).getByRole("link", { name: "สรุปต้นทุนสินค้า" })).toHaveCount(0);
  });

  test("highlights exactly one entry for the current page", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/warranty/register");
    const current = sidebar(page).locator('[aria-current="page"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText("ลงทะเบียนประกัน");
    await page.goto("/stock-out/expected");
    await expect(sidebar(page).locator('[aria-current="page"]')).toHaveText("ขายออก");
  });

  test("groups fold, and the current page's group opens again by itself", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/");
    const header = sidebar(page).getByRole("button", { name: "รายงาน" });
    await header.click();
    await expect(header).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar(page).getByRole("link", { name: "รายงาน" })).toBeHidden();
    await page.reload(); // folded state is remembered
    await expect(sidebar(page).getByRole("button", { name: "รายงาน" })).toHaveAttribute("aria-expanded", "false");
    await page.goto("/reports");
    await expect(sidebar(page).getByRole("button", { name: "รายงาน" })).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar(page).getByRole("link", { name: "รายงาน" })).toHaveAttribute("aria-current", "page");
  });

  test("the sidebar shrinks to an icon rail and back, and remembers it", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/");
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(240);
    await sidebar(page).getByRole("button", { name: /ย่อ/ }).click();
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(72);
    await expect(sidebar(page).getByRole("link", { name: "สินค้า", exact: true })).toBeVisible(); // icon stays, label is screen-reader only
    await page.reload();
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(72);
    await sidebar(page).getByRole("button", { name: "ขยายแถบเมนู" }).click();
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(240);
  });

  test("tablet width starts as an icon rail and the page does not overflow", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await login(page, ADMIN);
    await page.goto("/projects");
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(72);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath("tablet-projects.png"), fullPage: true });
  });
});

test.describe("mobile menu", () => {
  test.beforeEach(() => mobile());

  test("opens a grouped drawer above the bottom bar, highlights the page, closes on Escape", async ({ page }) => {
    await login(page, ADMIN);
    await page.goto("/deliveries");
    await page.getByRole("button", { name: "เปิดเมนู" }).click();
    const menu = page.getByRole("dialog", { name: "เมนู" });
    await expect(menu).toBeVisible();
    for (const g of GROUPS) await expect(menu.locator("p").getByText(g, { exact: true })).toBeVisible();
    await expect(menu.locator('[aria-current="page"]')).toHaveText("รอบส่ง / ใบส่งงาน");
    await expect(menu.getByRole("link", { name: "สร้าง QR Batch" })).toBeVisible();
    // the drawer covers the bottom bar instead of sitting under it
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

  test("choosing an entry navigates and closes the drawer; staff sees no admin entries", async ({ page }) => {
    await login(page, STAFF);
    await page.goto("/");
    await page.getByRole("button", { name: "เปิดเมนู" }).click();
    const menu = page.getByRole("dialog", { name: "เมนู" });
    await expect(menu.getByRole("link", { name: "สร้าง QR Batch" })).toHaveCount(0);
    await expect(menu.getByRole("link", { name: "สรุปต้นทุนสินค้า" })).toHaveCount(0);
    await menu.getByRole("link", { name: "โปรเจกต์" }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(menu).toBeHidden();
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
