// UI + API tests for Documents Phase 2C (AI OFF, mock reader only). LOCAL Supabase + fake files only.
// The local dev server runs with MF_AI_MODE=mock (scripts/local-test/dev-local.mjs); no AI provider is called.
// Writing tests use a fresh project each run.
import { test, expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, PASSWORD, login } from "./helpers";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const FIX = "tests/fixtures/documents";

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
async function signIn(email: string) {
  const anon = process.env.E2E_ANON_KEY!;
  const tok = await fetch(`${api()}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  }).then((r) => r.json());
  return { apikey: anon, Authorization: `Bearer ${tok.access_token}` };
}
async function upload(page: Page, file: string) {
  await page.locator("#doc-file").setInputFiles(`${FIX}/${file}`);
  await expect(page.getByText("กำลังอัปโหลด…")).toHaveCount(0, { timeout: 20_000 });
}
const desktopOnly = () => test.skip(test.info().project.name !== "desktop", "writes data: desktop run only");
const docItem = (page: Page, name: string) => page.locator(`li[data-doc="${name}"]`);
const salesValue = async (pid: string) => (await rest<any[]>(`project_values_mf?project_id=eq.${pid}&select=value_before_vat`))[0]?.value_before_vat ?? null;

test("admin: supplier CSV -> supplier price in USD, recorded then voided; never sales value", async ({ page }) => {
  desktopOnly();
  test.setTimeout(150_000);
  const stamp = Date.now();
  const pid = await freshProject(`งานราคา Supplier E2E ${stamp}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);

  // choosing "supplier" explains it is a cost and removes the sales-quotation link
  await expect(page.getByLabel("เกี่ยวกับใบเสนอราคาขาย")).toBeVisible();
  await page.getByLabel("ประเภทเอกสาร").selectOption("supplier_quote");
  await expect(page.getByText("ราคาที่ Supplier เสนอเรา (ต้นทุน) — ไม่นับรวมในมูลค่างานขาย")).toBeVisible();
  await expect(page.getByLabel("เกี่ยวกับใบเสนอราคาขาย")).toHaveCount(0);
  await upload(page, "supplier-usd.csv");

  const item = docItem(page, "supplier-usd.csv");
  await expect(item.getByText("ต้นทุน · Supplier")).toBeVisible();
  await expect(item.getByText("ใบเสนอราคาจาก Supplier", { exact: false })).toBeVisible();
  await expect(item.getByRole("button", { name: "ผูกใบเสนอราคาขาย" })).toHaveCount(0);
  await expect(item.getByRole("link", { name: "นำเข้าเป็นใบเสนอราคาขาย" })).toHaveCount(0);
  const [doc] = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&select=id,doc_type,quotation_id`);
  expect(doc).toMatchObject({ doc_type: "supplier_quote", quotation_id: null });

  await item.getByRole("link", { name: "นำเข้าเป็นราคา Supplier" }).click();
  await expect(page.getByRole("heading", { name: "นำเข้าราคาจาก Supplier" })).toBeVisible();
  await expect(page.getByTestId("import-summary")).toHaveText("นำเข้า 3 รายการ · ข้าม 1 แถว");
  await expect(page.locator("#imp-vat-mode")).toHaveValue("none"); // supplier default: price as quoted, no VAT added
  await page.locator("#imp-currency").selectOption("USD");
  await expect(page.locator("#src-total")).toHaveValue("1955.00");
  await expect(page.locator('[data-check="total"]')).toContainText("✓ ตรงกัน");
  await expect(page.getByText("1,955.00 USD").first()).toBeVisible();

  const submit = page.getByRole("button", { name: "บันทึกราคา Supplier (ฉบับร่าง) 3 รายการ" });
  await submit.click();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveText("กรุณากรอกชื่อ Supplier");
  expect(await rest<any[]>(`supplier_quotes_mf?project_id=eq.${pid}&select=id`)).toHaveLength(0);

  await page.getByLabel("ชื่อ Supplier *").fill("Supplier ทดสอบ E2E");
  await page.getByLabel("เลขที่เอกสารของ Supplier").fill(`PI-E2E-${stamp}`);
  await submit.click();

  await expect(page).toHaveURL(/\/supplier-quotes\/[0-9a-f-]{36}\?imported=1$/);
  await expect(page.getByRole("heading", { name: "Supplier ทดสอบ E2E" })).toBeVisible();
  await expect(page.getByText("ฉบับร่าง (รอตรวจ)")).toBeVisible();
  await expect(page.getByText("ไม่นับรวมในมูลค่างานของโปรเจกต์")).toBeVisible();
  await expect(page.getByText("1,955.00 USD").first()).toBeVisible();
  const sid = page.url().match(/supplier-quotes\/([0-9a-f-]{36})/)![1];
  const [sq] = await rest<any[]>(`supplier_quotes_mf?id=eq.${sid}&select=status,currency,total,supplier_name,document_id`);
  expect(sq).toMatchObject({ status: "draft", currency: "USD", supplier_name: "Supplier ทดสอบ E2E", document_id: doc.id });
  expect(Number(sq.total)).toBe(1955);
  const [x] = await rest<any[]>(`document_extractions_mf?supplier_quote_id=eq.${sid}&select=method,status,quotation_id`);
  expect(x).toEqual({ method: "csv", status: "applied", quotation_id: null });

  // record after checking
  await page.getByRole("button", { name: "ตรวจแล้ว บันทึกราคา" }).click();
  await page.getByRole("region", { name: "บันทึกราคา Supplier" }).getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(page.getByText("✓ บันทึกราคาแล้ว")).toBeVisible();
  await expect(page.getByText("บันทึกแล้ว", { exact: true })).toBeVisible();

  // the cost appears only under "ราคา Supplier"; the sales side is still empty
  await page.goto(`/projects/${pid}?tab=supplier`);
  await expect(page.getByRole("link", { name: /^ราคา Supplier\s*1$/ })).toBeVisible();
  await expect(page.locator(`li[data-supplier-quote="PI-E2E-${stamp}"]`)).toContainText("1,955.00 USD");
  await page.goto(`/projects/${pid}?tab=quotes`);
  await expect(page.getByText("ยังไม่มีใบเสนอราคาในโปรเจกต์นี้")).toBeVisible();
  expect(await rest<any[]>(`quotations_mf?project_id=eq.${pid}&select=id`)).toHaveLength(0);
  expect(Number((await salesValue(pid)) ?? 0)).toBe(0);

  // void keeps the row and the reason
  await page.goto(`/projects/${pid}/supplier-quotes/${sid}`);
  await page.getByRole("button", { name: "ยกเลิกราคานี้" }).click();
  await page.getByRole("button", { name: "ยืนยันการยกเลิก" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveText("กรุณาระบุเหตุผลในการยกเลิก");
  await page.getByLabel("เหตุผลในการยกเลิก *").fill("Supplier ส่งราคาใหม่");
  await page.getByRole("button", { name: "ยืนยันการยกเลิก" }).click();
  await expect(page.getByText("✓ ยกเลิกราคานี้แล้ว")).toBeVisible();
  await expect(page.getByText("เหตุผล: Supplier ส่งราคาใหม่").first()).toBeVisible();
  expect((await rest<any[]>(`supplier_quotes_mf?id=eq.${sid}&select=status`))[0].status).toBe("void");

  // the used document can no longer change type
  await page.goto(`/projects/${pid}?tab=documents`);
  await docItem(page, "supplier-usd.csv").getByRole("button", { name: "เปลี่ยนประเภท" }).click();
  await docItem(page, "supplier-usd.csv").getByLabel("ประเภทเอกสาร").selectOption("sales_quote");
  await docItem(page, "supplier-usd.csv").getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(docItem(page, "supplier-usd.csv").getByRole("alert")).toContainText("เปลี่ยนประเภทไม่ได้");
});

test("admin: PDF read with the MOCK reader -> sales draft; photo re-typed as supplier -> supplier draft", async ({ page }) => {
  desktopOnly();
  test.setTimeout(150_000);
  const stamp = Date.now();
  const pid = await freshProject(`งานอ่านเอกสาร E2E ${stamp}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "drawing.pdf");
  await upload(page, "site-photo.png");

  // PDF (sales): read -> mock result -> same review -> sales draft
  await docItem(page, "drawing.pdf").getByRole("link", { name: "อ่านข้อมูลเพื่อนำเข้า" }).click();
  await expect(page.getByText("โหมดทดสอบ: ข้อมูลจำลอง")).toBeVisible();
  await page.getByRole("button", { name: "อ่านข้อมูล (จำลอง)" }).click();
  await expect(page.getByTestId("ai-result")).toContainText("ข้อมูลจำลอง (Mock)");
  await expect(page.getByTestId("ai-result")).toContainText("ตัวอ่าน: mock");
  await expect(page.getByLabel("แถวหัวคอลัมน์")).toHaveCount(0); // no sheet / column steps for a reader result
  await expect(page.getByTestId("import-summary")).toHaveText("นำเข้า 3 รายการ · ข้าม 3 แถว");
  for (const k of ["subtotal", "vat", "total"]) await expect(page.locator(`[data-check="${k}"]`)).toContainText("✓ ตรงกัน");
  await expect(page.getByLabel("เลขที่เอกสาร *")).toHaveValue("MOCK-QT-001");
  await page.getByLabel("เลขที่เอกสาร *").fill(`MOCK-QT-${stamp}`); // document numbers are unique across projects
  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("งานจาก PDF");
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 3 รายการ" }).click();
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}\?imported=1$/);
  await expect(page.getByText("ข้อมูลจำลอง (Mock) — ไม่ได้อ่านจากไฟล์จริง").first()).toBeVisible();
  const qid = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  const [q] = await rest<any[]>(`quotations_mf?id=eq.${qid}&select=status,subtotal,total`);
  expect([q.status, Number(q.subtotal), Number(q.total)]).toEqual(["draft", 35000, 37450]);
  const [ax] = await rest<any[]>(`document_extractions_mf?quotation_id=eq.${qid}&select=method,status,model,input_tokens,est_cost_usd`);
  expect(ax).toEqual({ method: "ai", status: "applied", model: "mock", input_tokens: null, est_cost_usd: null });

  // photo: set as a supplier quotation first, then read -> supplier fields prefilled from the result
  await page.goto(`/projects/${pid}?tab=documents`);
  const photo = docItem(page, "site-photo.png");
  await photo.getByRole("button", { name: "เปลี่ยนประเภท" }).click();
  await photo.getByLabel("ประเภทเอกสาร").selectOption("supplier_quote");
  await photo.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(docItem(page, "site-photo.png").getByText("ต้นทุน · Supplier")).toBeVisible();
  await docItem(page, "site-photo.png").getByRole("link", { name: "อ่านข้อมูลเพื่อนำเข้า" }).click();
  await page.getByRole("button", { name: "อ่านข้อมูล (จำลอง)" }).click();
  await expect(page.getByRole("heading", { name: "นำเข้าราคาจาก Supplier" })).toBeVisible();
  await expect(page.getByLabel("ชื่อ Supplier *")).toHaveValue("Mock Supplier Co., Ltd.");
  await expect(page.locator("#imp-currency")).toHaveValue("USD");
  await page.getByRole("button", { name: "บันทึกราคา Supplier (ฉบับร่าง) 3 รายการ" }).click();
  await expect(page).toHaveURL(/\/supplier-quotes\/[0-9a-f-]{36}\?imported=1$/);
  const sid = page.url().match(/supplier-quotes\/([0-9a-f-]{36})/)![1];
  const [sq] = await rest<any[]>(`supplier_quotes_mf?id=eq.${sid}&select=currency,total,status`);
  expect([sq.currency, Number(sq.total), sq.status]).toEqual(["USD", 1955, "draft"]);

  // the confirmed-sales value is untouched by drafts and supplier prices
  expect(await salesValue(pid)).toBeNull();
});

test("staff and anonymous: no supplier prices, no reading, no supplier functions", async ({ page, request }) => {
  const staff = await signIn(STAFF);
  const read = await fetch(`${api()}/rest/v1/supplier_quotes_mf?select=id`, { headers: staff });
  expect(await read.json()).toEqual([]);
  const items = await fetch(`${api()}/rest/v1/supplier_quote_items_mf?select=id`, { headers: staff });
  expect(await items.json()).toEqual([]);
  for (const [fn, body] of [
    ["import_supplier_quote_from_document", { p_document_id: "00000000-0000-4000-8000-000000000000", p_header: {}, p_items: [] }],
    ["record_supplier_quote", { p_id: "00000000-0000-4000-8000-000000000000" }],
    ["save_ai_extraction", { p_document_id: "00000000-0000-4000-8000-000000000000", p_model: "mock", p_result: { items: [] }, p_request_id: null }],
    ["set_project_document_type", { p_id: "00000000-0000-4000-8000-000000000000", p_doc_type: "other" }],
  ] as const) {
    const res = await fetch(`${api()}/rest/v1/rpc/${fn}`, { method: "POST", headers: { ...staff, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect(res.status, fn).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await res.json()), fn).toMatch(/Admin|permission/);
  }
  const anon = { apikey: process.env.E2E_ANON_KEY!, Authorization: `Bearer ${process.env.E2E_ANON_KEY}` };
  expect((await fetch(`${api()}/rest/v1/supplier_quotes_mf?select=id`, { headers: anon })).status).toBeGreaterThanOrEqual(400);
  // the read route needs a signed-in admin
  const res = await request.post("/api/documents/extract", { data: { document_id: "00000000-0000-4000-8000-000000000000", request_id: "00000000-0000-4000-8000-000000000001" } });
  expect(res.status()).toBe(401);
  // staff UI: no supplier tab
  await login(page, STAFF);
  const [anyProject] = await rest<any[]>("projects_mf?select=id&limit=1");
  await page.goto(`/projects/${anyProject.id}?tab=supplier`);
  await expect(page.getByRole("link", { name: /^ราคา Supplier/ })).toHaveCount(0);
  await expect(page.getByText("ราคาจาก Supplier", { exact: true })).toHaveCount(0);
});

test("layout: supplier tab, supplier price page and reader review fit the screen", async ({ page }) => {
  await login(page, ADMIN);
  const [sq] = await rest<any[]>("supplier_quotes_mf?select=id,project_id&order=created_at.desc&limit=1");
  test.skip(!sq, "needs a supplier price from the desktop run");
  for (const url of [`/projects/${sq.project_id}?tab=supplier`, `/projects/${sq.project_id}/supplier-quotes/${sq.id}`, `/projects/${sq.project_id}?tab=documents`]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, url).toBeLessThanOrEqual(1);
  }
});
