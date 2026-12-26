// UI regression tests for Projects Phase 1 (review rounds 1-2). LOCAL Supabase + fake seed data only.
import { expect } from "@playwright/test";
import { ADMIN, STAFF, login, test } from "./helpers";

const ID = {
  customerB: "e2e20000-0000-4000-8000-000000000002",
  projectP1: "e2e40000-0000-4000-8000-000000000001",
  expectedP1Used: "e2e50000-0000-4000-8000-000000000001",
  expectedP1Free: "e2e50000-0000-4000-8000-000000000002",
  stockOutFromExpected: "e2e60000-0000-4000-8000-000000000001",
  stockOutLegacy: "e2e60000-0000-4000-8000-000000000002",
  productLegacy: "e2e30000-0000-4000-8000-000000000003",
  deliveryP1: "e2e70000-0000-4000-8000-000000000001",
};

// read-back from the LOCAL database (service key of the local stack, set by global-setup)
async function rest<T>(path: string): Promise<T> {
  const key = process.env.E2E_SERVICE_KEY!;
  const res = await fetch(`${process.env.E2E_API_URL}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json() as Promise<T>;
}

const desktopOnly = () => test.skip(test.info().project.name !== "desktop", "writes data: desktop run only");

test("not signed in: /projects redirects to login", async ({ page }) => {
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/login/);
});

test("staff sees projects but cannot create them", async ({ page }) => {
  await login(page, STAFF);
  await page.goto("/projects");
  await expect(page.getByRole("heading", { name: "โปรเจกต์" })).toBeVisible();
  await expect(page.getByText("+ สร้างโปรเจกต์")).toHaveCount(0);
  await page.goto("/projects/new");
  await expect(page).toHaveURL(/\/projects$/);
});

test("admin creates a project for an existing customer; code comes from the DB", async ({ page }) => {
  desktopOnly();
  await login(page, ADMIN);
  await page.goto(`/projects/new?customer=${ID.customerB}`);
  const name = `งาน E2E ${Date.now()}`;
  await page.getByLabel("ชื่อโปรเจกต์ *").fill(name);
  await page.getByRole("button", { name: "สร้างโปรเจกต์" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}\?saved=1/);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText(/^PJ-\d{4}-\d{4}$/)).toBeVisible();
});

test("ProjectField keeps the saved link when the project list fails to load (review item 3)", async ({ page }) => {
  await login(page, ADMIN);
  await page.route("**/rest/v1/projects_mf*", (route) => route.abort());
  await page.goto(`/stock-out/expected/${ID.expectedP1Free}/edit`);
  // supabase-js retries a failed GET 3 times (1s + 2s + 4s) before reporting the error
  await expect(page.getByText("โหลดรายการโปรเจกต์ไม่สำเร็จ")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("การเชื่อมโปรเจกต์เดิมยังคงอยู่")).toBeVisible();
  await expect(page.locator("select#project_id")).toHaveValue(ID.projectP1);
  await expect(page.getByRole("button", { name: "ลองใหม่" })).toBeVisible();
});

test("expected item already sold shows its project read-only (review item 2)", async ({ page }) => {
  await login(page, ADMIN);
  await page.goto(`/stock-out/expected/${ID.expectedP1Used}/edit`);
  await expect(page.getByText("รายการนี้ขายออกหรืออยู่ในรอบส่งแล้ว")).toBeVisible();
  await expect(page.locator("select#project_id")).toHaveCount(0);
});

test("stock-out made from an expected item follows its project (review item 2)", async ({ page }) => {
  await login(page, ADMIN);
  await page.goto(`/stock-out/${ID.stockOutFromExpected}/edit`);
  await expect(page.getByText("โปรเจกต์จึงตามรายการรอส่ง")).toBeVisible();
  await expect(page.locator("select#project_id")).toHaveCount(0);
});

test("stock-out edit saves row and stock together (review round 2)", async ({ page }) => {
  desktopOnly();
  const [before] = await rest<{ quantity: number }[]>(`stock_out_mf?id=eq.${ID.stockOutLegacy}&select=quantity`);
  const [stockBefore] = await rest<{ current_stock: number }[]>(`products_mf?id=eq.${ID.productLegacy}&select=current_stock`);
  await login(page, STAFF);
  await page.goto(`/stock-out/${ID.stockOutLegacy}/edit`);
  await page.getByLabel("จำนวนขาย *").fill(String(before.quantity + 1));
  await page.getByRole("button", { name: "บันทึกการแก้ไข" }).click();
  await expect(page).toHaveURL(/\/stock-out$/);
  const [after] = await rest<{ quantity: number }[]>(`stock_out_mf?id=eq.${ID.stockOutLegacy}&select=quantity`);
  const [stockAfter] = await rest<{ current_stock: number }[]>(`products_mf?id=eq.${ID.productLegacy}&select=current_stock`);
  expect(after.quantity).toBe(before.quantity + 1);
  expect(stockAfter.current_stock).toBe(Math.max(0, stockBefore.current_stock - 1));
});

test("failed stock-out save says nothing changed and keeps the form (review round 2)", async ({ page }) => {
  desktopOnly();
  const [before] = await rest<{ quantity: number }[]>(`stock_out_mf?id=eq.${ID.stockOutLegacy}&select=quantity`);
  await login(page, STAFF);
  await page.route("**/rest/v1/rpc/update_stock_out", (route) =>
    route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: "P0001", message: "simulated failure", hint: null }) })
  );
  await page.goto(`/stock-out/${ID.stockOutLegacy}/edit`);
  await page.getByLabel("จำนวนขาย *").fill(String(before.quantity + 5));
  await page.getByRole("button", { name: "บันทึกการแก้ไข" }).click();
  await expect(page.getByText(/ยังไม่ได้บันทึก — ไม่มีข้อมูลใดถูกเปลี่ยน/)).toBeVisible();
  await expect(page.getByLabel("จำนวนขาย *")).toHaveValue(String(before.quantity + 5));
  const [after] = await rest<{ quantity: number }[]>(`stock_out_mf?id=eq.${ID.stockOutLegacy}&select=quantity`);
  expect(after.quantity).toBe(before.quantity);
});

test("delivery round only offers expected items of its own project (review item 1)", async ({ page }) => {
  await login(page, ADMIN);
  await page.goto(`/deliveries/${ID.deliveryP1}`);
  await page.getByRole("button", { name: /เพิ่มสินค้าในระบบ/ }).click();
  const options = page.getByLabel("สินค้า").locator("option");
  await expect(options.filter({ hasText: "โต๊ะทดสอบ P1" }).first()).toBeAttached();
  await expect(options.filter({ hasText: "เก้าอี้ทดสอบ P2" })).toHaveCount(0);
  await expect(options.filter({ hasText: "ตู้ทดสอบ เดิม" })).toHaveCount(0);
});

for (const path of ["/projects", `/projects/${ID.projectP1}`]) {
  test(`layout fits the screen without sideways scrolling: ${path}`, async ({ page }) => {
    await login(page, ADMIN);
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath(`${path.replace(/\W+/g, "_")}.png`), fullPage: true });
  });
}

test("project search controls are touch sized on phones, compact on larger screens", async ({ page }) => {
  // phones: 48px touch targets; tablet/desktop use the compact 40px size the owner asked for
  const minH = test.info().project.name === "mobile" ? 48 : 40;
  await login(page, STAFF);
  await page.goto("/projects");
  for (const label of ["ค้นหาโปรเจกต์", "กรองสถานะ"]) {
    const box = await page.getByLabel(label).boundingBox();
    expect(box?.height, label).toBeGreaterThanOrEqual(minH);
  }
  const btn = await page.getByRole("button", { name: "ค้นหา", exact: true }).boundingBox();
  expect(btn?.height).toBeGreaterThanOrEqual(minH);
});

test("project list shows real summary counts and no money figures (UX revision)", async ({ page }) => {
  await login(page, STAFF);
  await page.goto("/projects");
  for (const label of ["โปรเจกต์ทั้งหมด", "กำลังดำเนินงาน", "เตรียมงาน", "ใกล้หรือเลยกำหนดส่ง"]) {
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  }
  await expect(page.getByText("฿")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /งานทดสอบ ชั้น 1/ }).first()).toBeVisible();
});

test("project detail tabs list only records linked to this project (UX revision)", async ({ page }) => {
  await login(page, STAFF);
  await page.goto(`/projects/${ID.projectP1}?tab=expected`);
  await expect(page.getByRole("link", { name: "รายการรอส่ง" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("โต๊ะทดสอบ P1 · T-1")).toHaveCount(2);
  await expect(page.getByText(/เก้าอี้ทดสอบ P2|ตู้ทดสอบ เดิม/)).toHaveCount(0);
  await page.goto(`/projects/${ID.projectP1}?tab=deliveries`);
  await expect(page.getByText("DN-TEST-0001")).toBeVisible();
  await page.goto(`/projects/${ID.projectP1}?tab=sales`);
  await expect(page.getByText("โต๊ะทดสอบ P1 · T-1")).toHaveCount(1);
  await expect(page.getByText("ตู้ทดสอบ เดิม")).toHaveCount(0);
  await expect(page.getByText("฿")).toHaveCount(0);
});
