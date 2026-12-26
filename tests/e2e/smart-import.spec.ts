// UI + API tests for Smart Import. LOCAL Supabase + FAKE files (tests/fixtures/documents, made by
// tests/fixtures/make-smart-fixtures.py) only. Each test uses a fresh project, so re-runs don't interfere.
import { expect, type Page } from "@playwright/test";
import { ADMIN, PASSWORD, login, test } from "./helpers";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const FIX = "tests/fixtures/documents";
const api = () => process.env.E2E_API_URL!;
const service = () => ({ apikey: process.env.E2E_SERVICE_KEY!, Authorization: `Bearer ${process.env.E2E_SERVICE_KEY}` });

async function rest<T>(path: string, headers: Record<string, string> = service()): Promise<T> {
  const res = await fetch(`${api()}/rest/v1/${path}`, { headers });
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
async function signIn(email: string) {
  const anon = process.env.E2E_ANON_KEY!;
  const tok = await fetch(`${api()}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  }).then((r) => r.json());
  return { apikey: anon, Authorization: `Bearer ${tok.access_token}` };
}
// start from no saved layouts (local test DB): archived through the admin function, never deleted
async function archiveAllMappings() {
  const admin = await signIn(ADMIN);
  const maps = await rest<{ id: string }[]>("import_mappings_mf?archived_at=is.null&select=id", admin);
  for (const m of maps)
    await fetch(`${api()}/rest/v1/rpc/archive_import_mapping`, {
      method: "POST",
      headers: { ...admin, "Content-Type": "application/json" },
      body: JSON.stringify({ p_id: m.id }),
    });
}
async function upload(page: Page, file: string) {
  await page.locator("#doc-file").setInputFiles(`${FIX}/${file}`);
  await expect(page.getByText("กำลังอัปโหลด…")).toHaveCount(0, { timeout: 20_000 });
}
const desktopOnly = () => test.skip(test.info().project.name !== "desktop", "writes data: desktop run only");
const docItem = (page: Page, name: string) => page.locator(`li[data-doc="${name}"]`);

test.describe.configure({ mode: "serial" }); // saved mappings are shared by all projects

test("BOQ with a two-row header: range A-K, material/labour kept through import -> edit, mapping saved without data", async ({ page }) => {
  desktopOnly();
  test.setTimeout(180_000);
  await archiveAllMappings();
  const stamp = Date.now();
  const pid = await freshProject(`งาน Smart Import BOQ ${stamp}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "boq-2row.xlsx");
  await docItem(page, "boq-2row.xlsx").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();

  // found: header rows 11-12, columns A-K (internal cost columns L-P left out), material + labour columns
  await expect(page.getByLabel("แถวหัวคอลัมน์")).toHaveValue("10");
  await expect(page.locator("#imp-header-rows")).toHaveValue("2");
  await expect(page.locator("#imp-col-from")).toHaveValue("0");
  await expect(page.locator("#imp-col-to")).toHaveValue("10");
  await expect(page.getByTestId("col-cut")).toContainText("ใช้ถึงคอลัมน์ K");
  await expect(page.getByTestId("saved-mapping")).toHaveCount(0);
  await expect(page.locator("#map-description")).toHaveValue("3");
  await expect(page.locator("#map-item_code")).toHaveValue("2");
  await expect(page.locator("#map-material_unit_price")).toHaveValue("6");
  await expect(page.locator("#map-labour_unit_price")).toHaveValue("8");
  await expect(page.locator("#map-line_total")).toHaveValue("10");
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 3 รายการ");
  // sections and a second description line are kept; notes / payment terms are not imported
  await expect(page.locator('li[data-row="13"]')).toContainText("SS-01 ( R )");
  await expect(page.locator('li[data-row="16"]')).toContainText("ต่อรายละเอียดของแถว 15");
  await expect(page.locator('li[data-row="18"]').getByTestId("split")).toContainText("วัสดุ ฿8,462.35 + แรง ฿1,105.15");
  await expect(page.getByText(/ท้ายตาราง \d+ แถว/)).toBeVisible();
  // the user can say a text row is a heading instead of more detail
  await page.getByLabel("ชนิดแถว 16").selectOption("heading");
  await expect(page.locator('li[data-row="16"]')).toContainText("หัวข้อกลุ่มงาน");
  await page.getByLabel("ชนิดแถว 16").selectOption("");
  // totals printed in the file match exactly (nothing adjusted)
  for (const k of ["subtotal", "vat", "total"]) await expect(page.locator(`[data-check="${k}"]`)).toContainText("✓ ตรงกัน");
  await expect(page.locator("#src-total")).toHaveValue("118566.7");

  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("BOQ ชั้นทดสอบ");
  await page.getByLabel("เลขที่เอกสาร *").fill(`QT-BOQ-${stamp}`);
  await expect(page.getByLabel("บันทึก Mapping นี้ไว้ใช้กับไฟล์รูปแบบเดียวกัน")).toBeChecked();
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 3 รายการ" }).click();
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}\?imported=1$/);
  const qid = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  const [q] = await rest<any[]>(`quotations_mf?id=eq.${qid}&select=subtotal,vat_amount,total`);
  expect([Number(q.subtotal), Number(q.vat_amount), Number(q.total)]).toEqual([110810, 7756.7, 118566.7]);
  const items = await rest<any[]>(
    `quotation_items_mf?quotation_id=eq.${qid}&select=item_code,description,group_name,quantity,unit_price,material_unit_price,labour_unit_price&order=line_no`
  );
  expect(items.map((i) => [i.item_code, i.group_name, Number(i.unit_price), Number(i.material_unit_price), Number(i.labour_unit_price)])).toEqual([
    ["SF-101", "SS-01 ( R )", 51455.5, 42699.5, 8756],
    [null, "SS-01 ( R )", 15326, 13984, 1342],
    ["SF-201", "SS-02 ( L )", 9567.5, 8462.35, 1105.15],
  ]);
  expect(items[1].description).toBe("โต๊ะสแตนเลส 90 ซม.\n- ขนาด 90x60x85 ซม. สแตนเลส 304");
  await expect(page.getByTestId("split").first()).toContainText("วัสดุ");

  // saved layout: positions and column letters only — no labels, names, codes or prices
  const admin = await signIn(ADMIN);
  const maps = await rest<any[]>("import_mappings_mf?archived_at=is.null&purpose=eq.sales&select=spec,header_hash,use_count", admin);
  expect(maps).toHaveLength(1);
  expect(maps[0].spec).toMatchObject({ header_start: 11, header_rows: 2, col_from: "A", col_to: "K" });
  expect(maps[0].spec.fields).toMatchObject({ description: "D", item_code: "C", material_unit_price: "G", labour_unit_price: "I", line_total: "K" });
  const text = JSON.stringify(maps[0]);
  for (const bad of ["ค่าวัสดุ", "รายการ", "SF-101", "สแตนเลส", "ลูกค้า", "42699", "118566"]) expect(text).not.toContain(bad);

  // edit: the split stays, and changing labour recomputes the unit price
  await page.goto(`/projects/${pid}/quotes/${qid}/edit`);
  await expect(page.locator("#item-2-mat")).toHaveValue("8462.35");
  await expect(page.locator("#item-2-lab")).toHaveValue("1105.15");
  await page.locator("#item-2-lab").fill("1205.15");
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page).toHaveURL(/\?saved=1$/);
  const after = await rest<any[]>(`quotation_items_mf?quotation_id=eq.${qid}&select=unit_price,material_unit_price,labour_unit_price&order=line_no`);
  expect([Number(after[2].unit_price), Number(after[2].material_unit_price), Number(after[2].labour_unit_price)]).toEqual([9667.5, 8462.35, 1205.15]);
  expect(Number(after[0].material_unit_price)).toBe(42699.5);
});

test("the same layout again: saved mapping is used, and can be retired", async ({ page }) => {
  desktopOnly();
  test.setTimeout(120_000);
  const pid = await freshProject(`งาน Smart Import ซ้ำ ${Date.now()}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "boq-2row.xlsx");
  await docItem(page, "boq-2row.xlsx").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();
  await expect(page.getByTestId("saved-mapping")).toContainText("ใช้ Mapping ที่บันทึกไว้");
  await expect(page.locator("#map-labour_unit_price")).toHaveValue("8");
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 3 รายการ");
  await page.getByRole("button", { name: "เลิกใช้ Mapping นี้" }).click();
  await expect(page.getByTestId("saved-mapping")).toHaveCount(0);
  await expect(page.getByLabel("บันทึก Mapping นี้ไว้ใช้กับไฟล์รูปแบบเดียวกัน")).not.toBeChecked();
  await expect(page.locator("#map-labour_unit_price")).toHaveValue("8"); // the system's own guess is the same
  const admin = await signIn(ADMIN);
  expect(await rest<any[]>("import_mappings_mf?archived_at=is.null&select=id", admin)).toHaveLength(0);
  expect((await rest<any[]>("import_mappings_mf?archived_at=not.is.null&select=id", admin)).length).toBeGreaterThan(0); // kept, not deleted
});

test("lump sums, % line discount, 5% bill discount, VAT included: totals match the file", async ({ page }) => {
  desktopOnly();
  test.setTimeout(120_000);
  const stamp = Date.now();
  const pid = await freshProject(`งาน Smart Import เหมา ${stamp}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "lump-percent.csv");
  await docItem(page, "lump-percent.csv").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 4 รายการ");
  await expect(page.locator('li[data-row="3"]')).toContainText("ราคาเหมารวม");
  await expect(page.locator('li[data-row="4"]')).toContainText("ส่วนลด 10% = 4,900.00");
  // the bill discount is read as 5% and converted to baht here
  await expect(page.locator("#imp-discount")).toHaveValue("5");
  await expect(page.getByTestId("discount-baht")).toContainText("฿4,930.00");
  await page.locator("#imp-vat-mode").selectOption("inclusive");
  await expect(page.locator('[data-check="gross"]')).toContainText("✓ ตรงกัน");
  await expect(page.locator('[data-check="vat"]')).toContainText("✓ ตรงกัน");
  await expect(page.locator('[data-check="total"]')).toContainText("✓ ตรงกัน");
  // the file's "after discount" line includes VAT: explained, never adjusted
  await expect(page.locator('[data-reason="subtotal"]')).toContainText("รวม VAT แล้ว");
  await page.locator("#src-subtotal").fill("");
  await expect(page.getByTestId("totals-mismatch")).toHaveCount(0);
  await page.getByLabel("บันทึก Mapping นี้ไว้ใช้กับไฟล์รูปแบบเดียวกัน").uncheck();
  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("งานเหมา");
  await page.getByLabel("เลขที่เอกสาร *").fill(`QT-LS-${stamp}`);
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 4 รายการ" }).click();
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}\?imported=1$/);
  const qid = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  const [q] = await rest<any[]>(`quotations_mf?id=eq.${qid}&select=vat_mode,discount_amount,subtotal,vat_amount,total`);
  expect(q.vat_mode).toBe("inclusive");
  expect([Number(q.discount_amount), Number(q.vat_amount), Number(q.total)]).toEqual([4930, 6127.94, 93670]);
  const items = await rest<any[]>(`quotation_items_mf?quotation_id=eq.${qid}&select=description,unit,quantity,unit_price,discount_amount,group_name&order=line_no`);
  expect(items.map((i) => [i.description, i.unit, Number(i.quantity), Number(i.unit_price), Number(i.discount_amount)])).toEqual([
    ["ค่าออกแบบ", "เหมา", 1, 15000, 0],
    ["โต๊ะประชุม 10 ที่นั่ง", "ตัว", 2, 24500, 4900],
    ["เก้าอี้สำนักงาน", "ตัว", 10, 3200, 500],
    ["ค่าขนส่งและติดตั้ง", "งาน", 1, 8000, 0],
  ]);
  expect(items.every((i) => i.group_name === "งานตกแต่งภายใน")).toBe(true);
  expect(await rest<any[]>("import_mappings_mf?archived_at=is.null&select=id", await signIn(ADMIN))).toHaveLength(0);
});

test("rounding: differences are shown per row and explained; importing needs an explicit tick", async ({ page }) => {
  desktopOnly();
  test.setTimeout(120_000);
  const pid = await freshProject(`งาน Smart Import ปัดเศษ ${Date.now()}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "rounding.csv");
  await docItem(page, "rounding.csv").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();
  await expect(page.locator('li[data-row="2"]')).toContainText("ไม่ตรงกับที่คำนวณได้");
  await expect(page.getByTestId("totals-mismatch")).toBeVisible();
  await expect(page.locator('[data-reason="subtotal"]')).toBeVisible();
  await page.getByLabel("แสดงเฉพาะแถวที่ต้องตรวจ").check();
  await expect(page.locator('li[data-row="2"]')).toBeVisible();
  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("ปัดเศษ");
  await page.getByLabel("เลขที่เอกสาร *").fill(`QT-RND-${Date.now()}`);
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 2 รายการ" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "ติ๊กยืนยัน" })).toBeVisible();
  expect(await rest<any[]>(`quotations_mf?project_id=eq.${pid}&select=id`)).toHaveLength(0);
});

test("supplier price with material/labour: kept on the supplier draft, separate from sales", async ({ page }) => {
  desktopOnly();
  test.setTimeout(120_000);
  const pid = await freshProject(`งาน Smart Import Supplier ${Date.now()}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await page.getByLabel("ประเภทเอกสาร").selectOption("supplier_quote");
  await upload(page, "supplier-split.csv");
  await docItem(page, "supplier-split.csv").getByRole("link", { name: "นำเข้าเป็นราคา Supplier" }).click();
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 2 รายการ");
  await expect(page.locator("#map-material_unit_price")).toHaveValue("4");
  await expect(page.locator("#map-labour_unit_price")).toHaveValue("5");
  await page.locator("#imp-currency").selectOption("USD");
  await expect(page.locator('[data-check="subtotal"]')).toContainText("✓ ตรงกัน");
  await page.getByLabel("ชื่อ Supplier *").fill("Supplier สมมติ");
  await page.getByRole("button", { name: "บันทึกราคา Supplier (ฉบับร่าง) 2 รายการ" }).click();
  await expect(page).toHaveURL(/\/supplier-quotes\/[0-9a-f-]{36}\?imported=1$/);
  const sid = page.url().match(/supplier-quotes\/([0-9a-f-]{36})/)![1];
  const items = await rest<any[]>(`supplier_quote_items_mf?supplier_quote_id=eq.${sid}&select=unit_price,material_unit_price,labour_unit_price&order=line_no`);
  expect(items.map((i) => [Number(i.unit_price), Number(i.material_unit_price), Number(i.labour_unit_price)])).toEqual([
    [135.5, 120.5, 15],
    [80.25, 80.25, 0],
  ]);
  await expect(page.getByTestId("split").first()).toContainText("วัสดุ");
  expect(await rest<any[]>(`quotations_mf?project_id=eq.${pid}&select=id`)).toHaveLength(0);
  // a supplier layout is saved apart from sales layouts
  const maps = await rest<any[]>("import_mappings_mf?archived_at=is.null&select=purpose", await signIn(ADMIN));
  expect(maps.map((m) => m.purpose)).toEqual(["supplier"]);
});

test("layout: the BOQ import page (two-row header, split prices) fits desktop and phone", async ({ page }) => {
  await login(page, ADMIN);
  const [doc] = await rest<any[]>("project_documents_mf?file_name=eq.boq-2row.xlsx&archived_at=is.null&select=id,project_id&order=created_at.desc&limit=1");
  test.skip(!doc, "needs the BOQ document from the desktop run");
  await page.goto(`/projects/${doc.project_id}/documents/${doc.id}/import`);
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 3 รายการ");
  await page.getByText("ค่าวัสดุ / ค่าแรง และส่วนลด %").click(); // advanced fields open
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("review #2 + #4: changing sheet clears discount and the mismatch tick; 'ถึงแถว' takes a whole number", async ({ page }) => {
  desktopOnly();
  test.setTimeout(120_000);
  const pid = await freshProject(`งาน Smart Import สองชีต ${Date.now()}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "two-sheets.xlsx");
  await docItem(page, "two-sheets.xlsx").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();

  // sheet 1: 10% bill discount read from the file; the user confirms a mismatch
  await expect(page.getByLabel("ชีต")).toHaveValue("0");
  await expect(page.locator("#imp-discount")).toHaveValue("10");
  await expect(page.getByLabel("หน่วยส่วนลดท้ายเอกสาร")).toHaveValue("percent");
  for (const k of ["subtotal", "vat", "total"]) await expect(page.locator(`[data-check="${k}"]`)).toContainText("✓ ตรงกัน");
  await page.locator("#src-total").fill("1");
  await page.getByLabel("ตรวจแล้ว ยืนยันนำเข้าแม้ยอดไม่ตรง").check();

  // sheet 2 has no discount and its own mismatch: nothing from sheet 1 carries over
  await page.getByLabel("ชีต").selectOption("1");
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 12 รายการ");
  await expect(page.locator("#imp-discount")).toHaveValue("");
  await expect(page.getByLabel("หน่วยส่วนลดท้ายเอกสาร")).toHaveValue("amount");
  await expect(page.locator("#src-total")).toHaveValue("1300");
  await expect(page.getByTestId("totals-mismatch")).toBeVisible();
  await expect(page.getByLabel("ตรวจแล้ว ยืนยันนำเข้าแม้ยอดไม่ตรง")).not.toBeChecked();

  // "ถึงแถว" 12, typed key by key: the first "1" must not wipe the field
  const rowTo = page.locator("#imp-row-to");
  await rowTo.click();
  await rowTo.pressSequentially("12");
  await expect(rowTo).toHaveValue("12");
  await rowTo.press("Tab");
  await expect(rowTo).toHaveValue("12");
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 11 รายการ");
  // the summary rows are now outside the table: not compared, no mismatch
  await expect(page.locator('[data-check="total"]')).toContainText("ไม่ได้เทียบ");
  await expect(page.getByTestId("totals-mismatch")).toHaveCount(0);

  // a row inside the header is refused with a message, the table stays as it was, and import is blocked
  await rowTo.fill("1");
  await rowTo.press("Enter");
  await expect(page.locator("#imp-row-to-hint")).toContainText("ใส่เลขแถว 2–16");
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 11 รายการ");
  await page.getByRole("button", { name: /สร้างฉบับร่างจาก/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "ถึงแถว:" })).toBeVisible();

  // empty = automatic again
  await rowTo.fill("");
  await rowTo.press("Tab");
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 12 รายการ");
  await expect(page.locator("#src-total")).toHaveValue("1300");
});

test("review r2: a range change that drops the file's discount clears it (typed discounts stay); any change clears the totals tick", async ({ page }) => {
  desktopOnly();
  test.setTimeout(120_000);
  const pid = await freshProject(`งาน Smart Import ช่วงแถว ${Date.now()}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "two-sheets.xlsx");
  await docItem(page, "two-sheets.xlsx").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();
  const discount = page.locator("#imp-discount");
  const unit = page.getByLabel("หน่วยส่วนลดท้ายเอกสาร");
  const rowTo = page.locator("#imp-row-to");
  const ack = page.getByLabel("ตรวจแล้ว ยืนยันนำเข้าแม้ยอดไม่ตรง");

  // the 10% on row 5 is read from the file
  await expect(discount).toHaveValue("10");
  await expect(unit).toHaveValue("percent");
  await expect(page.getByTestId("discount-source")).toHaveText("อ่านจากแถว 5 ในไฟล์");

  // "ถึงแถว" 4 cuts the discount row off: the discount it filled goes too, and the totals still match
  await rowTo.fill("4");
  await rowTo.press("Tab");
  await expect(discount).toHaveValue("");
  await expect(unit).toHaveValue("amount");
  await expect(page.getByTestId("discount-source")).toHaveCount(0);
  await expect(page.locator('[data-check="subtotal"]')).toContainText("✓ ตรงกัน");
  // back to automatic: the discount row is in the table again and fills the empty field
  await rowTo.fill("");
  await rowTo.press("Tab");
  await expect(discount).toHaveValue("10");
  await expect(unit).toHaveValue("percent");

  // the tick confirms one set of figures: editing a file total (even one that still matches) or leaving a line out clears it
  await page.locator("#src-total").fill("1");
  await ack.check();
  await page.locator("#src-vat").fill("126.00");
  await expect(page.locator('[data-check="vat"]')).toContainText("✓ ตรงกัน");
  await expect(ack).not.toBeChecked();
  await ack.check();
  await page.getByLabel("นำเข้าแถว 3").uncheck();
  await expect(ack).not.toBeChecked();
  await page.getByLabel("นำเข้าแถว 3").check();

  // a discount the user types is theirs: range changes never clear or replace it
  await unit.selectOption("amount");
  await discount.fill("50");
  await expect(page.getByTestId("discount-source")).toHaveText("กรอกเอง (ในไฟล์แถว 5)");
  await rowTo.fill("4");
  await rowTo.press("Tab");
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 2 รายการ");
  await expect(discount).toHaveValue("50");
  await expect(unit).toHaveValue("amount");
  await rowTo.fill("");
  await rowTo.press("Tab");
  await expect(discount).toHaveValue("50");
  await expect(unit).toHaveValue("amount");
  await expect(page.locator('[data-check="subtotal"]')).toContainText("ไม่ตรง"); // 2,000 − 50 vs the file's 1,800: shown, not adjusted
});
