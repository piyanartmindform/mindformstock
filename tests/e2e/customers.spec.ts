// UI tests for Phase 1.5 customer management. LOCAL Supabase + fake seed data only (supabase/local/seed.sql).
// Every customer a test creates starts with "ลูกค้าทดสอบ" so the local reset script still accepts the database.
import { expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, login, test } from "./helpers";

const A = "ลูกค้าทดสอบ A";
const C = "ลูกค้าทดสอบ C บุคคล";
const detail = (name: string, tab = "") => `/customers/${encodeURIComponent(name)}${tab ? `?tab=${tab}` : ""}`;

async function rest<T>(path: string): Promise<T> {
  const key = process.env.E2E_SERVICE_KEY!;
  const res = await fetch(`${process.env.E2E_API_URL}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json() as Promise<T>;
}
const n = async (path: string) => (await rest<unknown[]>(path)).length;

const desktopOnly = () => test.skip(test.info().project.name !== "desktop", "writes data: desktop run only");
const isMobile = () => test.info().project.name === "mobile";

// [projects, sales, warranties] shown on a customer's row (mobile: one line, desktop: three columns)
async function rowCounts(page: Page, name: string) {
  const row = page.getByRole("link", { name: new RegExp(name) });
  if (isMobile()) {
    const m = (await row.innerText()).match(/(\d+) โปรเจกต์ · (\d+) รายการขาย · (\d+) ประกัน/);
    return m ? [m[1], m[2], m[3]].map(Number) : null;
  }
  return (await row.locator("p.text-right").allInnerTexts()).map(Number);
}

test("customer list counts match the database (projects, sales, warranties)", async ({ page }) => {
  await login(page, STAFF);
  const [cust] = await rest<{ id: string }[]>(`customers_mf?select=id&name=eq.${encodeURIComponent(A)}`);
  const expected = [
    await n(`projects_mf?select=id&customer_id=eq.${cust.id}`),
    await n(`stock_out_mf?select=id&customer_name=eq.${encodeURIComponent(A)}`),
    await n(`qr_codes_mf?select=id&status=eq.registered&customer_name=eq.${encodeURIComponent(A)}`),
  ];
  expect(expected[0]).toBeGreaterThan(0);
  expect(expected[2]).toBeGreaterThan(0);
  await page.goto(`/customers?q=${encodeURIComponent(A)}`);
  expect(await rowCounts(page, A)).toEqual(expected);
  const total = await n("customers_mf?select=id");
  await expect(page.getByText(`${total} ราย`, { exact: true }).first()).toBeVisible();
});

test("search finds customers by name, contact person and phone; type filter narrows the list", async ({ page }) => {
  await login(page, STAFF);
  for (const q of ["ทดสอบ A", "คุณสมชาย", "0812345678", "081-234"]) {
    await page.goto(`/customers?q=${encodeURIComponent(q)}`);
    await expect(page.getByRole("link", { name: new RegExp(A) }), q).toBeVisible();
    await expect(page.getByRole("link", { name: /ลูกค้าทดสอบ ลำดับ/ }), q).toHaveCount(0);
  }
  await page.goto("/customers");
  await page.getByLabel("กรองประเภทลูกค้า").selectOption("individual");
  await page.getByRole("button", { name: "ค้นหา", exact: true }).click();
  await expect(page).toHaveURL(/type=individual/);
  await expect(page.getByRole("link", { name: new RegExp(C) })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(A) })).toHaveCount(0);
  await page.goto("/customers?q=" + encodeURIComponent("ไม่มีชื่อนี้แน่นอน"));
  await expect(page.getByText("ไม่พบลูกค้าที่ตรงกับการค้นหา")).toBeVisible();
  await expect(page.getByRole("link", { name: "ล้างตัวกรอง" })).toBeVisible();
});

test("list is paged 20 at a time and sorting keeps the filter", async ({ page }) => {
  await login(page, STAFF);
  const total = await n("customers_mf?select=id");
  expect(total).toBeGreaterThan(20);
  await page.goto("/customers");
  await expect(page.locator("a[href^='/customers/']")).toHaveCount(20);
  await expect(page.getByText(`หน้า 1 จาก ${Math.ceil(total / 20)}`)).toBeVisible();
  await page.getByRole("link", { name: "ถัดไป →" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByRole("link", { name: "← ก่อนหน้า" })).toBeVisible();
  // most projects first: customer A (2+ projects) leads
  await page.goto("/customers?sort=projects");
  await expect(page.locator("a[href^='/customers/']").first()).toContainText(A);
  await page.goto(`/customers?q=${encodeURIComponent("ลำดับ")}&sort=recent&page=2`);
  await expect(page.getByLabel("ค้นหาลูกค้า")).toHaveValue("ลำดับ");
  await expect(page.getByLabel("เรียงลำดับ")).toHaveValue("recent");
});

test("CSV template and import sit in the secondary menu; controls are touch sized", async ({ page }) => {
  // phones: 48px touch targets; tablet/desktop use the compact 40px size the owner asked for
  const minH = test.info().project.name === "mobile" ? 48 : 40;
  await login(page, STAFF);
  await page.goto("/customers");
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  await expect(page.getByText("ดาวน์โหลดแม่แบบ CSV")).toHaveCount(0);
  const more = page.getByRole("button", { name: "เพิ่มเติม" });
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  for (const item of ["ดาวน์โหลดแม่แบบ CSV", "นำเข้ารายชื่อจาก CSV"]) {
    const box = await page.getByRole("menuitem", { name: item }).boundingBox();
    expect(box?.height, item).toBeGreaterThanOrEqual(minH);
  }
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "ดาวน์โหลดแม่แบบ CSV" }).click();
  expect((await download).suggestedFilename()).toBe("customers_template.csv");
  await expect(page.getByRole("menu")).toHaveCount(0);
  for (const label of ["ค้นหาลูกค้า", "กรองประเภทลูกค้า", "เรียงลำดับ"]) {
    const box = await page.getByLabel(label).boundingBox();
    expect(box?.height, label).toBeGreaterThanOrEqual(minH);
  }
});

test("adding a customer updates the list and its counts", async ({ page }) => {
  desktopOnly();
  await login(page, STAFF);
  await page.goto("/customers");
  const before = await n("customers_mf?select=id");
  const name = `ลูกค้าทดสอบ เพิ่ม ${Date.now()}`;
  await page.getByRole("button", { name: "+ เพิ่มลูกค้า" }).click();
  await page.getByLabel("ชื่อลูกค้า / บริษัท *").fill(name);
  await page.getByRole("button", { name: "บุคคลธรรมดา" }).click();
  await page.getByLabel("ชื่อผู้ติดต่อ").fill("คุณใหม่ ทดสอบ");
  await page.getByRole("button", { name: "บันทึกลูกค้า" }).click();
  await expect(page.getByRole("status")).toContainText(`เพิ่มลูกค้า "${name}" แล้ว`);
  await expect(page.getByText(`${before + 1} ราย`, { exact: true }).first()).toBeVisible();
  await page.goto(`/customers?q=${encodeURIComponent(name)}`);
  expect(await rowCounts(page, name)).toEqual([0, 0, 0]);
  // duplicate name is refused with a clear message
  await page.getByRole("button", { name: "+ เพิ่มลูกค้า" }).click();
  await page.getByLabel("ชื่อลูกค้า / บริษัท *").fill(name);
  await page.getByRole("button", { name: "บันทึกลูกค้า" }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("ชื่อลูกค้านี้มีอยู่แล้ว"); // not Next's route announcer
});

test("CSV import creates new customers, merges a matching one, and refreshes the list", async ({ page }) => {
  desktopOnly();
  await login(page, STAFF);
  await page.goto("/customers");
  const before = await n("customers_mf?select=id");
  const name = `ลูกค้าทดสอบ นำเข้า ${Date.now()}`;
  const csv = `\uFEFFชื่อลูกค้า/บริษัท,ประเภท,ชื่อผู้ติดต่อ,เบอร์ติดต่อ,ที่อยู่บริษัท,Tax ID,หมายเหตุ\n${name},นิติบุคคล,คุณนำเข้า,02-000-0000,,,\n${C},บุคคลธรรมดา,,089 999 0000,,,\n`;
  await page.locator("input[type=file]").setInputFiles({ name: "customers.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
  await expect(page.getByText("ตรวจสอบก่อนนำเข้า (2 รายชื่อ)")).toBeVisible();
  await expect(page.getByLabel(`จับคู่ ${C}`)).toHaveValue(C);
  await expect(page.getByLabel(`จับคู่ ${name}`)).toHaveValue("");
  await page.getByRole("button", { name: "ยืนยันนำเข้า (2)" }).click();
  await expect(page.getByRole("status")).toContainText("สร้างใหม่ 1 ราย, รวมเข้าลูกค้าเดิม 1 ราย");
  await expect(page.getByText(`${before + 1} ราย`, { exact: true }).first()).toBeVisible();
  expect(await n(`customers_mf?select=id&name=eq.${encodeURIComponent(name)}`)).toBe(1);
});

test("customer workspace tabs list this customer's records and link to their pages", async ({ page }) => {
  await login(page, STAFF);
  await page.goto(detail(A));
  for (const label of ["โปรเจกต์", "ประวัติการขาย", "การส่งมอบ", "การรับประกัน"]) {
    await expect(page.locator("p", { hasText: new RegExp(`^${label}$`) }), label).toBeVisible(); // summary card label
  }
  await expect(page.getByRole("link", { name: "ภาพรวม" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("คุณสมชาย ทดสอบ").first()).toBeVisible();

  await page.goto(detail(A, "projects"));
  await expect(page.getByRole("link", { name: /งานทดสอบ ชั้น 1/ })).toHaveAttribute("href", /\/projects\/e2e40000-0000-4000-8000-000000000001/);
  await expect(page.getByRole("link", { name: /งานทดสอบ ชั้น 2/ })).toBeVisible();

  await page.goto(detail(A, "sales"));
  await expect(page.locator("a[href='/stock-out/e2e60000-0000-4000-8000-000000000001']")).toBeVisible();
  await expect(page.locator("a[href='/stock-out/e2e60000-0000-4000-8000-000000000002']")).toHaveCount(0); // customer B

  await page.goto(detail(A, "deliveries"));
  await expect(page.getByRole("link", { name: /DN-TEST-0001/ })).toHaveAttribute("href", "/deliveries/e2e70000-0000-4000-8000-000000000001");
  await expect(page.getByRole("link", { name: /DN-TEST-0002/ })).toBeVisible();
  await expect(page.getByText("DN-TEST-0003")).toHaveCount(0); // customer B

  await page.goto(detail(A, "warranty"));
  const active = page.getByRole("link", { name: /MF-TEST-9001/ });
  await expect(active).toHaveAttribute("href", "/warranty/MF-TEST-9001");
  await expect(active).toHaveAttribute("target", "_blank");
  await expect(active).toContainText("มีประกัน");
  await expect(page.getByRole("link", { name: /MF-TEST-9002/ })).toContainText("หมดประกัน");
  await expect(page.getByText("ยังอยู่ในประกัน 1 รายการ")).toBeVisible();
  await expect(page.getByText("฿")).toHaveCount(0);
});

test("create project stays admin-only; staff can still edit customer details", async ({ page }) => {
  await login(page, STAFF);
  await page.goto(detail(A));
  await expect(page.getByRole("link", { name: "+ สร้างโปรเจกต์" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "แก้ไขข้อมูล" })).toBeVisible();
  await page.goto(detail(A, "projects"));
  await expect(page.getByRole("link", { name: "+ สร้างโปรเจกต์" })).toHaveCount(0);
});

test("admin sees create project linked to this customer", async ({ page }) => {
  await login(page, ADMIN);
  await page.goto(detail(A));
  const [cust] = await rest<{ id: string }[]>(`customers_mf?select=id&name=eq.${encodeURIComponent(A)}`);
  await expect(page.getByRole("link", { name: "+ สร้างโปรเจกต์" })).toHaveAttribute("href", `/projects/new?customer=${cust.id}`);
});

test("editing details and renaming keeps the customer workspace in step", async ({ page }) => {
  desktopOnly();
  await login(page, STAFF);
  const name = `ลูกค้าทดสอบ เปลี่ยนชื่อ ${Date.now()}`;
  await page.goto("/customers");
  await page.getByRole("button", { name: "+ เพิ่มลูกค้า" }).click();
  await page.getByLabel("ชื่อลูกค้า / บริษัท *").fill(name);
  await page.getByRole("button", { name: "บันทึกลูกค้า" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  await page.goto(detail(name));
  await page.getByRole("button", { name: "แก้ไขข้อมูล" }).click();
  await page.getByLabel("ชื่อลูกค้า / บริษัท *").fill(`${name} ใหม่`);
  await page.getByLabel("เบอร์ติดต่อ").fill("02-111-2222");
  await page.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(page).toHaveURL(detail(`${name} ใหม่`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${name} ใหม่`);
  await expect(page.getByText("02-111-2222").first()).toBeVisible();
  expect(await n(`customers_mf?select=id&name=eq.${encodeURIComponent(name)}`)).toBe(0);
});

for (const path of ["/customers", detail(A), detail(A, "deliveries")]) {
  test(`customer layout fits the screen without sideways scrolling: ${path}`, async ({ page }) => {
    await login(page, ADMIN);
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}
