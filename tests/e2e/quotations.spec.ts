// UI + API tests for Quotations Phase 2A. LOCAL Supabase + fake data only.
// Each writing test works on its own fresh project (created with the local service key), so re-runs don't interfere.
import { expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, PASSWORD, login, test } from "./helpers";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const CUSTOMER_A_NAME = "ลูกค้าทดสอบ A";

const api = () => process.env.E2E_API_URL!;
const service = () => ({ apikey: process.env.E2E_SERVICE_KEY!, Authorization: `Bearer ${process.env.E2E_SERVICE_KEY}` });

async function rest<T>(path: string): Promise<T> {
  const res = await fetch(`${api()}/rest/v1/${path}`, { headers: service() });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json() as Promise<T>;
}

async function freshProject(name: string): Promise<string> {
  const res = await fetch(`${api()}/rest/v1/projects_mf`, {
    method: "POST",
    headers: { ...service(), "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify({ customer_id: CUSTOMER_A, name, status: "in_progress" }),
  });
  if (!res.ok) throw new Error(`create project: ${res.status} ${await res.text()}`);
  return (await res.json())[0].id;
}

async function projectValue(projectId: string): Promise<number | null> {
  const rows = await rest<{ value_before_vat: number }[]>(`project_values_mf?project_id=eq.${projectId}`);
  return rows.length ? Number(rows[0].value_before_vat) : null;
}

// fill item row i (0-based) of the quotation form
async function fillItem(page: Page, i: number, v: { desc: string; qty: string; price: string; disc?: string; group?: string }) {
  await page.locator(`#item-${i}-desc`).fill(v.desc);
  await page.locator(`#item-${i}-qty`).fill(v.qty);
  await page.locator(`#item-${i}-price`).fill(v.price);
  if (v.disc) await page.locator(`#item-${i}-disc`).fill(v.disc);
  if (v.group) await page.locator(`#item-${i}-group`).fill(v.group);
}

const desktopOnly = () => test.skip(test.info().project.name !== "desktop", "writes data: desktop run only");
const baht = (n: number) => `฿${n.toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

test("staff: no quotation tab, value, or quotation pages", async ({ page }) => {
  await login(page, STAFF);
  await page.goto("/projects/e2e40000-0000-4000-8000-000000000001");
  await expect(page.getByRole("link", { name: /ใบเสนอราคา/ })).toHaveCount(0);
  await expect(page.getByText("มูลค่างาน (ก่อน VAT)")).toHaveCount(0);
  await page.goto("/projects/e2e40000-0000-4000-8000-000000000001?tab=quotes");
  await expect(page.getByRole("heading", { name: "ใบเสนอราคา" })).toHaveCount(0);
  await page.goto("/projects/e2e40000-0000-4000-8000-000000000001/quotes/new");
  await expect(page).toHaveURL(/\/projects\/e2e40000-0000-4000-8000-000000000001$/);
  await page.goto("/projects");
  await expect(page.getByText("มูลค่างานรวม (ก่อน VAT)")).toHaveCount(0);
  await expect(page.getByText("มูลค่างาน", { exact: true })).toHaveCount(0);
  await page.goto(`/customers/${encodeURIComponent(CUSTOMER_A_NAME)}`);
  await expect(page.getByText("มูลค่างานที่ยืนยัน (ก่อน VAT)")).toHaveCount(0);
});

test("admin: sets, revisions, confirm, void — value counted once, same on every page", async ({ page }) => {
  desktopOnly();
  test.setTimeout(120_000);
  const stamp = Date.now();
  const projectName = `งานใบเสนอราคา E2E ${stamp}`;
  const NO1 = `QT-${stamp}-01`; // document numbers are unique across sets, so unique per run too
  const NO2 = `QT-${stamp}-02`;
  const pid = await freshProject(projectName);
  await login(page, ADMIN);

  // empty state + value card before any quotation
  await page.goto(`/projects/${pid}?tab=quotes`);
  await expect(page.getByText("ยังไม่มีใบเสนอราคาในโปรเจกต์นี้")).toBeVisible();
  await expect(page.getByText("ยังไม่มีใบที่ยืนยัน")).toBeVisible();

  // set 1 "งานหลัก": exclusive VAT, line + document discounts
  await page.getByRole("link", { name: "+ บันทึกใบเสนอราคา" }).click();
  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("งานหลัก");
  await page.getByLabel("เลขที่เอกสาร *").fill(NO1);
  await fillItem(page, 0, { desc: "โต๊ะทำงาน", qty: "2", price: "5000", disc: "500", group: "เฟอร์นิเจอร์" });
  await page.getByRole("button", { name: "+ เพิ่มรายการ" }).click();
  await expect(page.locator("#item-1-group")).toHaveValue("เฟอร์นิเจอร์"); // carried over from the previous line
  await fillItem(page, 1, { desc: "ค่าติดตั้ง", qty: "1", price: "1000", group: "บริการ" });
  await page.getByLabel("ส่วนลดท้ายเอกสาร (บาท)").fill("500");
  // live preview before saving: 10,500 - 500 = 10,000 + 7% = 10,700
  await expect(page.getByText(baht(10700))).toBeVisible();
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}\?saved=1/);
  await expect(page.getByText("ฉบับร่าง").first()).toBeVisible();
  const q1 = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  const saved = (await rest<any[]>(`quotations_mf?id=eq.${q1}&select=subtotal,vat_amount,total,status`))[0];
  expect([Number(saved.subtotal), Number(saved.vat_amount), Number(saved.total), saved.status]).toEqual([10000, 700, 10700, "draft"]);
  expect(await projectValue(pid)).toBeNull(); // a draft is not counted

  // confirm
  await page.getByRole("button", { name: "ลูกค้ายืนยันฉบับนี้" }).click();
  await page.getByRole("region", { name: "ยืนยันใบเสนอราคา" }).getByRole("button", { name: "ยืนยัน", exact: true }).click();
  await expect(page.getByText("บันทึกว่าลูกค้ายืนยันฉบับนี้แล้ว")).toBeVisible();
  await expect(page.getByRole("link", { name: "แก้ไขฉบับร่าง" })).toHaveCount(0);
  expect(await projectValue(pid)).toBe(10000);

  // revision 1: qty 2 -> 3, then confirm; rev 0 becomes superseded
  await page.getByRole("button", { name: "สร้างฉบับแก้ไข" }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await expect(page.getByRole("heading", { name: new RegExp(`${NO1} Rev\\.1`) })).toBeVisible();
  await page.locator("#item-0-qty").fill("3");
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page).toHaveURL(/\?saved=1/);
  expect(await projectValue(pid)).toBe(10000); // unconfirmed revision doesn't change the value
  await page.getByRole("button", { name: "ลูกค้ายืนยันฉบับนี้" }).click();
  const confirmBox = page.getByRole("region", { name: "ยืนยันใบเสนอราคา" });
  await expect(confirmBox.getByText(new RegExp(`${NO1} Rev\\.0 .*ถูกแทนที่`))).toBeVisible();
  await confirmBox.getByRole("button", { name: "ยืนยัน", exact: true }).click();
  await expect(page.getByText("บันทึกว่าลูกค้ายืนยันฉบับนี้แล้ว")).toBeVisible();
  expect(await projectValue(pid)).toBe(15000);
  const statuses = await rest<any[]>(`quotations_mf?project_id=eq.${pid}&select=revision_no,status&order=revision_no`);
  expect(statuses).toEqual([{ revision_no: 0, status: "superseded" }, { revision_no: 1, status: "confirmed" }]);

  // set 2 "งานเพิ่มเติม": VAT included in prices
  await page.goto(`/projects/${pid}/quotes/new`);
  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("งานเพิ่มเติม");
  // first try the number of set 1: refused with the reason, nothing typed is lost
  await page.getByLabel("เลขที่เอกสาร *").fill(NO1);
  await page.getByLabel("ภาษีมูลค่าเพิ่ม").selectOption("inclusive");
  await fillItem(page, 0, { desc: "ชั้นวางเพิ่ม", qty: "1", price: "2140" });
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page.getByText(new RegExp(`เลขที่เอกสาร "${NO1}" ถูกใช้แล้วในชุด "งานหลัก".*สร้างฉบับแก้ไข`))).toBeVisible();
  await expect(page.locator("#item-0-desc")).toHaveValue("ชั้นวางเพิ่ม");
  expect(await rest<any[]>(`quotation_series_mf?project_id=eq.${pid}&select=name`)).toHaveLength(1);
  await page.getByLabel("เลขที่เอกสาร *").fill(NO2);
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page).toHaveURL(/\?saved=1/);
  const q2 = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  await page.getByRole("button", { name: "ลูกค้ายืนยันฉบับนี้" }).click();
  await page.getByRole("region", { name: "ยืนยันใบเสนอราคา" }).getByRole("button", { name: "ยืนยัน", exact: true }).click();
  await expect(page.getByText("บันทึกว่าลูกค้ายืนยันฉบับนี้แล้ว")).toBeVisible();
  expect(await projectValue(pid)).toBe(17000); // 15,000 + 2,000 (2,140 incl. VAT)

  // the same value on project detail, projects list and customer page
  await page.goto(`/projects/${pid}?tab=quotes`);
  await expect(page.getByText(`ใช้อยู่: ${NO1} Rev.1`)).toBeVisible();
  await expect(page.getByText(baht(17000)).first()).toBeVisible();
  await page.goto(`/projects?q=${encodeURIComponent(projectName)}`);
  await expect(page.getByRole("link", { name: new RegExp(projectName) }).getByText(baht(17000))).toBeVisible();
  await page.goto(`/customers/${encodeURIComponent(CUSTOMER_A_NAME)}?tab=projects`);
  await expect(page.getByRole("link", { name: new RegExp(projectName) }).getByText(baht(17000))).toBeVisible();

  // void set 2: reason required, value drops back, record and reason kept
  await page.goto(`/projects/${pid}/quotes/${q2}`);
  await page.getByRole("button", { name: "ยกเลิกใบเสนอราคา" }).click();
  await page.getByRole("button", { name: "ยืนยันการยกเลิก" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "กรุณาระบุเหตุผล" })).toBeVisible();
  await page.getByLabel("เหตุผลในการยกเลิก *").fill("ลูกค้าตัดงานเพิ่มเติมออก");
  await page.getByRole("button", { name: "ยืนยันการยกเลิก" }).click();
  await expect(page.getByText("ยกเลิกใบเสนอราคาแล้ว")).toBeVisible();
  await expect(page.getByText(/เหตุผล: ลูกค้าตัดงานเพิ่มเติมออก/).first()).toBeVisible();
  expect(await projectValue(pid)).toBe(15000);
  const ev = await rest<any[]>(`quotation_events_mf?quotation_id=eq.${q2}&select=action,detail&order=id`);
  expect(ev.map((e) => e.action)).toEqual(["created", "confirmed", "voided"]);
  expect(ev[2].detail.reason).toBe("ลูกค้าตัดงานเพิ่มเติมออก");

  // a confirmed quotation's edit URL goes back to the read-only page
  await page.goto(`/projects/${pid}/quotes/${q1}/edit`);
  await expect(page).toHaveURL(new RegExp(`/quotes/${q1}$`));
});

test("staff: the API itself returns no quotations or values and refuses writes", async () => {
  test.skip(test.info().project.name !== "desktop", "API check: once");
  const anon = process.env.E2E_ANON_KEY!;
  const tok = await fetch(`${api()}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "Content-Type": "application/json" },
    body: JSON.stringify({ email: STAFF, password: PASSWORD }),
  }).then((r) => r.json());
  const h = { apikey: anon, Authorization: `Bearer ${tok.access_token}`, "Content-Type": "application/json" };
  // make sure there is something to (not) see
  expect((await rest<unknown[]>("quotations_mf?select=id&limit=1")).length).toBeGreaterThan(0);
  for (const path of ["quotations_mf", "quotation_items_mf", "quotation_series_mf", "quotation_events_mf", "project_values_mf"]) {
    const res = await fetch(`${api()}/rest/v1/${path}?select=*`, { headers: h });
    expect(res.status, path).toBe(200);
    expect(await res.json(), path).toEqual([]);
  }
  const rpc = await fetch(`${api()}/rest/v1/rpc/save_quotation_draft`, {
    method: "POST",
    headers: h,
    body: JSON.stringify({ p_id: null, p_project_id: "e2e40000-0000-4000-8000-000000000001", p_series_name: "x", p_header: { doc_no: "x" }, p_items: [{ description: "x", quantity: 1, unit_price: 1 }] }),
  });
  expect(rpc.status).toBeGreaterThanOrEqual(400);
  const direct = await fetch(`${api()}/rest/v1/quotations_mf?id=not.is.null`, { method: "PATCH", headers: h, body: JSON.stringify({ subtotal: 1 }) });
  expect(direct.status).toBeGreaterThanOrEqual(400);
  // anonymous: no access at all
  const anonRes = await fetch(`${api()}/rest/v1/project_values_mf?select=*`, { headers: { apikey: anon } });
  expect(anonRes.status).toBeGreaterThanOrEqual(400);
});

test("form validation keeps what was typed and saves nothing", async ({ page }) => {
  await login(page, ADMIN);
  const pid = "e2e40000-0000-4000-8000-000000000002";
  const before = (await rest<unknown[]>(`quotation_series_mf?project_id=eq.${pid}&select=id`)).length;
  await page.goto(`/projects/${pid}/quotes/new`);
  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("ชุดทดสอบ validation");
  await page.getByLabel("เลขที่เอกสาร *").fill("QT-VAL");
  await page.locator("#item-0-price").fill("100");
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("รายการที่ 1: กรุณากรอกรายละเอียด");
  await expect(page.getByLabel("เลขที่เอกสาร *")).toHaveValue("QT-VAL");
  await expect(page.locator("#item-0-price")).toHaveValue("100");
  await page.locator("#item-0-desc").fill("ของ");
  await page.locator("#item-0-disc").fill("200");
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("รายการที่ 1: ส่วนลดมากกว่ามูลค่ารายการ");
  expect((await rest<unknown[]>(`quotation_series_mf?project_id=eq.${pid}&select=id`)).length).toBe(before);
});

test("invalid VAT rate: page keeps working, clear message, nothing saved", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await login(page, ADMIN);
  const pid = "e2e40000-0000-4000-8000-000000000002";
  const before = (await rest<unknown[]>(`quotation_series_mf?project_id=eq.${pid}&select=id`)).length;
  await page.goto(`/projects/${pid}/quotes/new`);
  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("ชุดทดสอบ VAT");
  await page.getByLabel("เลขที่เอกสาร *").fill(`QT-VAT-${Date.now()}`);
  await fillItem(page, 0, { desc: "ของ", qty: "1", price: "100" });
  await page.getByLabel("ภาษีมูลค่าเพิ่ม").selectOption("inclusive");
  const rate = page.getByLabel("อัตรา VAT (%)");
  for (const bad of ["-100", "abc", "150", ""]) {
    await rate.fill(bad); // -100 used to divide by zero in the preview and crash the page
    await expect(page.locator("#vat-rate-error")).toBeVisible();
    await expect(rate).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("ตรวจอัตรา VAT")).toBeVisible();
  }
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText(/อัตรา VAT ต้องเป็นตัวเลข 0–100/);
  await expect(page.locator("#item-0-desc")).toHaveValue("ของ");
  expect((await rest<unknown[]>(`quotation_series_mf?project_id=eq.${pid}&select=id`)).length).toBe(before);
  await rate.fill("7");
  await expect(page.locator("#vat-rate-error")).toHaveCount(0);
  await expect(page.getByText("฿93.46")).toBeVisible(); // 100 incl. 7% VAT
  expect(errors).toEqual([]);
});

test("quotation pages fit the screen (no sideways scrolling)", async ({ page }) => {
  await login(page, ADMIN);
  const [q] = await rest<{ id: string; project_id: string }[]>("quotations_mf?select=id,project_id&status=eq.confirmed&limit=1");
  for (const path of [
    `/projects/${q.project_id}?tab=quotes`,
    `/projects/${q.project_id}/quotes/${q.id}`,
    `/projects/${q.project_id}/quotes/new`,
    "/projects",
  ]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(1);
  }
});
