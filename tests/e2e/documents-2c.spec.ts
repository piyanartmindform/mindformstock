// UI + API tests for Documents Phase 2C (AI OFF, mock reader only). LOCAL Supabase + fake files only.
// The local dev server runs with MF_AI_MODE=mock (scripts/local-test/dev-local.mjs); no AI provider is called.
// Writing tests use a fresh project each run.
import { test, expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, PASSWORD, login } from "./helpers";
import { assertLocalTestDb, guardSelfTest, isLocalDockerEndpoint, isLocalBinding, localRead, withAiMode, withoutSelect } from "./localDb";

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

  // wrong type: uploading the same file again is refused with a pointer to "เปลี่ยนประเภท"
  await page.goto(`/projects/${pid}?tab=documents`);
  await page.getByLabel("ประเภทเอกสาร").first().selectOption("sales_quote");
  await page.locator("#doc-file").setInputFiles(`${FIX}/supplier-usd.csv`);
  await expect(page.getByText(/ไฟล์นี้มีในโปรเจกต์แล้ว .*เป็น "ใบเสนอราคาจาก Supplier" — ถ้าเลือกประเภทผิด ให้กด "เปลี่ยนประเภท"/)).toBeVisible();
  expect(await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&select=id`)).toHaveLength(1);

  // ...and the type is corrected in place: reason required (it was used), history kept, nothing deleted
  const used = docItem(page, "supplier-usd.csv");
  await used.getByRole("button", { name: "เปลี่ยนประเภท" }).click();
  await used.getByLabel("ประเภทเอกสาร").selectOption("sales_quote");
  await used.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(used.getByRole("alert")).toContainText("ต้องระบุเหตุผล");
  await used.getByLabel("เหตุผล *").fill("เลือกประเภทผิดตอนอัปโหลด");
  await used.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(used.getByTestId("doc-history")).toContainText("เปลี่ยนประเภท ใบเสนอราคาจาก Supplier → ใบเสนอราคาขาย");
  await expect(used.getByTestId("doc-history")).toContainText("เหตุผล: เลือกประเภทผิดตอนอัปโหลด");
  await expect(used.getByText("ต้นทุน · Supplier")).toHaveCount(0);
  const [after] = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&select=id,doc_type,storage_path`);
  expect(after).toMatchObject({ id: doc.id, doc_type: "sales_quote" });
  expect(await rest<any[]>(`project_document_events_mf?document_id=eq.${doc.id}&select=action`)).toEqual([{ action: "type_changed" }]);
  expect((await rest<any[]>(`supplier_quotes_mf?id=eq.${sid}&select=status`))[0].status).toBe("void"); // kept

  // review page: the void supplier price imported from this file is still listed next to the original
  await used.getByRole("link", { name: "ตรวจกับต้นฉบับ" }).click();
  await expect(page.getByRole("heading", { name: "ตรวจกับเอกสารต้นฉบับ" })).toBeVisible();
  await expect(page.getByTestId("source-pane")).toContainText("ไฟล์ตาราง (CSV)");
  const imported = page.locator('[data-imported="supplier"]');
  await expect(imported).toContainText(`PI-E2E-${stamp}`);
  await expect(imported).toContainText("ยกเลิก");
  await expect(page.getByTestId("review-data")).toContainText("1,955.00 USD");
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
  // the original is shown next to the result while reviewing (desktop: side by side)
  await expect(page.getByTestId("source-pdf")).toBeVisible();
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
  const [pdfDoc] = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&file_name=eq.drawing.pdf&select=id`);
  await page.goto(`/projects/${pid}/documents/${pdfDoc.id}/review`);
  await expect(page.getByTestId("source-pdf")).toBeVisible();
  await expect(page.locator('[data-imported="sales"]')).toContainText(`MOCK-QT-${stamp} Rev.0`);
  await expect(page.getByTestId("review-data")).toContainText("฿37,450.00");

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
  await expect(page.getByTestId("source-image")).toBeVisible();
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

test("layout: supplier tab, supplier price page and source review fit the screen", async ({ page }) => {
  await login(page, ADMIN);
  const [sq] = await rest<any[]>("supplier_quotes_mf?select=id,project_id,document_id,project:projects_mf!inner(name)&project.name=like.*E2E*&order=created_at.desc&limit=1");
  test.skip(!sq, "needs a supplier price from the desktop run");
  const review = `/projects/${sq.project_id}/documents/${sq.document_id}/review`;
  for (const url of [`/projects/${sq.project_id}?tab=supplier`, `/projects/${sq.project_id}/supplier-quotes/${sq.id}`, `/projects/${sq.project_id}?tab=documents`, review]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, url).toBeLessThanOrEqual(1);
  }
});

test("source review: side by side on desktop, a two-way switch on a phone", async ({ page }) => {
  await login(page, ADMIN);
  const [sq] = await rest<any[]>("supplier_quotes_mf?select=project_id,document_id,document:project_documents_mf!supplier_quotes_mf_document_id_fkey!inner(file_kind),project:projects_mf!inner(name)&document.file_kind=eq.image&project.name=like.*E2E*&order=created_at.desc&limit=5");
  test.skip(!sq?.document, "needs the photo supplier price from the desktop run");
  await page.goto(`/projects/${sq.project_id}/documents/${sq.document_id}/review`);
  const tabs = page.getByRole("tablist", { name: "สลับมุมมอง" });
  if (test.info().project.name === "desktop") {
    await expect(tabs).toBeHidden();
    await expect(page.getByTestId("source-image")).toBeVisible();
    await expect(page.getByTestId("review-data")).toBeVisible();
  } else {
    await expect(tabs).toBeVisible();
    await expect(page.getByTestId("review-data")).toBeVisible();
    await expect(page.getByTestId("source-pane")).toBeHidden();
    await tabs.getByRole("tab", { name: "เอกสารต้นฉบับ" }).click();
    await expect(page.getByTestId("source-image")).toBeVisible();
    await expect(page.getByTestId("review-data")).toBeHidden();
    await tabs.getByRole("tab", { name: /ข้อมูลในระบบ/ }).click();
    await expect(page.getByTestId("review-data")).toBeVisible();
  }
});

test("PDF: a real 3-page PDF shows next to the reader result and opens in a new tab (desktop, tablet, phone)", async ({ page }) => {
  desktopOnly();
  test.setTimeout(150_000);
  const stamp = Date.now();
  const pid = await freshProject(`งาน PDF หลายหน้า E2E ${stamp}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await page.getByLabel("ประเภทเอกสาร").selectOption("supplier_quote");
  await upload(page, "supplier-quote-3pages.pdf");
  await docItem(page, "supplier-quote-3pages.pdf").getByRole("link", { name: "อ่านข้อมูลเพื่อนำเข้า" }).click();
  await page.getByRole("button", { name: "อ่านข้อมูล (จำลอง)" }).click();
  await expect(page.getByTestId("ai-result")).toBeVisible();

  // desktop: side by side, the embedded file is the real 3-page PDF
  const frame = page.getByTestId("source-pdf");
  await expect(frame).toBeVisible();
  const src = (await frame.getAttribute("src"))!;
  const res = await page.request.get(src.split("#")[0]);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  const body = (await res.body()).toString("latin1");
  expect(body.startsWith("%PDF-")).toBe(true);
  expect(body).toContain("/Count 3");
  await expect(page.getByRole("tablist", { name: "สลับมุมมอง" })).toBeHidden();

  // "open in a new tab": a short signed link to the same file
  // (headless Chromium downloads a PDF instead of showing it, so check the request the new tab makes)
  const signed = page.context().waitForEvent("request", (r) => /\/storage\/v1\/object\/sign\/project-docs\//.test(r.url()) && r.method() === "GET");
  const [popup] = await Promise.all([page.waitForEvent("popup"), page.getByTestId("source-pane").getByRole("button", { name: /เปิด .* ในแท็บใหม่/ }).click()]);
  const req = await signed;
  expect(req.frame().page()).toBe(popup); // opened in the new tab, not in the review page
  const opened = await page.request.get(req.url());
  expect(opened.headers()["content-type"]).toContain("application/pdf");
  expect((await opened.body()).toString("latin1")).toContain("/Count 3");
  await popup.close();

  // tablet portrait and phone: a two-way switch, the PDF is still the same file
  for (const size of [{ width: 768, height: 1024 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(size);
    const tabs = page.getByRole("tablist", { name: "สลับมุมมอง" });
    await expect(tabs).toBeVisible();
    await expect(page.getByTestId("source-pane")).toBeHidden();
    await tabs.getByRole("tab", { name: "เอกสารต้นฉบับ" }).click();
    await expect(frame).toBeVisible();
    await expect(page.getByText("บนมือถือบางรุ่นจะเห็นเฉพาะหน้าแรก")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${size.width}px`).toBeLessThanOrEqual(1);
    await tabs.getByRole("tab", { name: "ตรวจข้อมูล" }).click();
    await expect(page.getByTestId("ai-result")).toBeVisible();
  }
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("flow: documents -> check with the original -> quotation -> back; no button without a source file", async ({ page }) => {
  desktopOnly();
  await login(page, ADMIN);
  const [x] = await rest<any[]>("document_extractions_mf?status=eq.applied&quotation_id=not.is.null&method=eq.ai&select=quotation_id,document:project_documents_mf(id,project_id,file_name)&order=created_at.desc&limit=1");
  test.skip(!x, "needs the PDF -> sales draft from the reader test");
  const { id: docId, project_id: pid, file_name } = x.document;

  await page.goto(`/projects/${pid}?tab=documents`);
  await docItem(page, file_name).getByRole("link", { name: "ตรวจกับต้นฉบับ" }).click();
  await expect(page.getByRole("heading", { name: "ตรวจกับเอกสารต้นฉบับ" })).toBeVisible();
  await expect(page.getByRole("link", { name: "← กลับไปที่เอกสารของโปรเจกต์" })).toBeVisible();
  await page.locator('[data-imported="sales"]').getByRole("link", { name: "เปิดรายละเอียด" }).click();
  await expect(page).toHaveURL(new RegExp(`/quotes/${x.quotation_id}$`));

  // the quotation page offers the same check for its source file, and the review returns to the quotation
  await page.getByRole("link", { name: `ตรวจ ${file_name} กับข้อมูลที่นำเข้า` }).click();
  await expect(page).toHaveURL(new RegExp(`/documents/${docId}/review\\?from=quote:${x.quotation_id}$`));
  await page.getByRole("link", { name: "← กลับไปที่ใบเสนอราคา" }).click();
  await expect(page).toHaveURL(new RegExp(`/quotes/${x.quotation_id}$`));
  await page.getByRole("link", { name: "เอกสารทั้งหมด" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${pid}\\?tab=documents$`));

  // a quotation with no linked or imported file has no "check with the original" button
  const quotes = await rest<any[]>("quotations_mf?select=id,project_id,project_documents_mf(id),document_extractions_mf(id)&order=created_at.desc&limit=50");
  const bare = quotes.find((q) => q.project_documents_mf.length === 0 && q.document_extractions_mf.length === 0);
  test.skip(!bare, "needs a quotation without files");
  await page.goto(`/projects/${bare.project_id}/quotes/${bare.id}`);
  await expect(page.getByText("ยังไม่มีไฟล์ — อัปโหลดในแท็บ")).toBeVisible();
  await expect(page.getByRole("link", { name: /กับข้อมูลที่นำเข้า$/ })).toHaveCount(0);
});

test("AI OFF: app = mock but database = off -> no read button, API 403, nothing stored (local test DB)", async ({ page }) => {
  desktopOnly();
  assertLocalTestDb(); // a failed safety check FAILS the test (never skipped)
  test.setTimeout(120_000);
  const pid = await freshProject(`งาน AI OFF E2E ${Date.now()}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "supplier-quote-3pages.pdf");
  const [doc] = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&select=id`);
  expect(localRead("select environment || '/' || ai_extract_mode from public.runtime_settings_mf")).toBe("test/mock");

  // no API role can switch it, not even the service role
  const flip = await fetch(`${api()}/rest/v1/runtime_settings_mf?id=eq.true`, {
    method: "PATCH",
    headers: { ...service(), "Content-Type": "application/json" },
    body: JSON.stringify({ ai_extract_mode: "off" }),
  });
  expect(flip.status).toBeGreaterThanOrEqual(400);

  await withAiMode("off", async () => {
    await page.goto(`/projects/${pid}?tab=documents`);
    const item = docItem(page, "supplier-quote-3pages.pdf");
    await expect(item.getByRole("link", { name: "อ่านข้อมูลเพื่อนำเข้า" })).toHaveCount(0);
    await expect(item.getByText("ด้วย AI: ปิดอยู่", { exact: false })).toBeVisible();
    await page.goto(`/projects/${pid}/documents/${doc.id}/import`);
    await expect(page).toHaveURL(new RegExp(`/projects/${pid}\\?tab=documents$`));

    // the app's own route (signed-in admin, app in mock mode) is refused by the database switch
    const res = await page.request.post("/api/documents/extract", { data: { document_id: doc.id, request_id: crypto.randomUUID() } });
    expect(res.status()).toBe(403);
    expect((await res.json()).error).toContain("การอ่านเอกสารด้วย AI ปิดอยู่");

    // calling the database directly as the admin: refused too
    const admin = await signIn(ADMIN);
    const rpc = await fetch(`${api()}/rest/v1/rpc/save_ai_extraction`, {
      method: "POST",
      headers: { ...admin, "Content-Type": "application/json" },
      body: JSON.stringify({ p_document_id: doc.id, p_model: "mock", p_result: { mock: true, header: {}, items: [{ description: "x", quantity: "1", unit_price: "1" }] }, p_request_id: crypto.randomUUID() }),
    });
    expect(rpc.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await rpc.json())).toContain("ปิดอยู่ในระบบนี้");
    expect(await rest<any[]>(`document_extractions_mf?document_id=eq.${doc.id}&select=id`)).toHaveLength(0);
  });
  expect(localRead("select ai_extract_mode from public.runtime_settings_mf")).toBe("mock"); // put back as found
});

test("source review: a failed load is not shown as 'no data', and can be retried", async ({ page }) => {
  desktopOnly();
  assertLocalTestDb(); // a failed safety check FAILS the test (never skipped)
  await login(page, ADMIN);
  const [sq] = await rest<any[]>("supplier_quotes_mf?select=id,project_id,document_id,document:project_documents_mf!supplier_quotes_mf_document_id_fkey!inner(file_kind),project:projects_mf!inner(name)&document.file_kind=in.(pdf,image)&project.name=like.*E2E*&order=created_at.desc&limit=1");
  test.skip(!sq, "needs a supplier price read from a PDF/photo");
  const url = `/projects/${sq.project_id}/documents/${sq.document_id}/review`;

  // data could not be read (simulated on the local DB) -> an error with retry, never "no data"
  await withoutSelect("supplier_quotes_mf", "authenticated", async () => {
    await page.goto(url);
    await expect(page.getByTestId("review-load-error")).toContainText("โหลดข้อมูลที่นำเข้าจากเอกสารนี้ไม่สำเร็จ");
    await expect(page.getByTestId("review-load-error")).toContainText("ข้อมูลยังอยู่ในระบบ");
    await expect(page.getByTestId("review-empty")).toHaveCount(0);
  });
  expect(localRead("select has_table_privilege('authenticated', 'public.supplier_quotes_mf', 'SELECT')")).toBe("t");
  await page.getByRole("button", { name: "โหลดใหม่" }).click();
  await expect(page.getByTestId("review-load-error")).toHaveCount(0);
  await expect(page.locator('[data-imported="supplier"]').first()).toBeVisible();

  // the original file can't be fetched -> plain Thai message + retry; "missing" and "connection" are told apart
  let mode: "missing" | "down" | "ok" = "missing";
  await page.route("**/storage/v1/object/sign/**", (r) =>
    mode === "missing"
      ? r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ statusCode: "404", error: "not_found", message: "Object not found" }) })
      : mode === "down"
        ? r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ statusCode: "503", error: "unavailable", message: "Service Unavailable" }) })
        : r.continue(),
  );
  const doc = sq.document;
  await page.reload();
  await expect(page.getByTestId("source-error")).toContainText("ไม่พบไฟล์ต้นฉบับในที่เก็บเอกสาร — ข้อมูลที่นำเข้ายังอยู่ครบ");
  mode = "down";
  await page.getByTestId("source-error").getByRole("button", { name: "ลองอีกครั้ง" }).click();
  await expect(page.getByTestId("source-error")).toContainText("การเชื่อมต่อขัดข้อง");
  mode = "ok";
  await page.getByTestId("source-error").getByRole("button", { name: "ลองอีกครั้ง" }).click();
  await expect(page.getByTestId("source-error")).toHaveCount(0);
  await expect(page.getByTestId(doc.file_kind === "pdf" ? "source-pdf" : "source-image")).toBeVisible();
});

test("local DB helper: refuses to change anything unless the database says it is a test database", async () => {
  desktopOnly();
  assertLocalTestDb(); // a failed safety check FAILS the test (never skipped)
  const before = localRead("select environment || '/' || ai_extract_mode from public.runtime_settings_mf");
  expect(guardSelfTest()).toContain("refusing - runtime_settings_mf.environment is not 'test'");
  expect(localRead("select environment || '/' || ai_extract_mode from public.runtime_settings_mf")).toBe(before); // rolled back
});

test("local DB helper: Docker endpoint must be local/loopback; DB port binding must be local", async () => {
  desktopOnly();
  for (const ok of ["npipe:////./pipe/dockerDesktopLinuxEngine", "unix:///var/run/docker.sock", "tcp://127.0.0.1:2375", "tcp://[::1]:2376", "tcp://localhost:2375"]) {
    expect(isLocalDockerEndpoint(ok), ok).toBe(true);
  }
  for (const bad of ["", "tcp://0.0.0.0:2375", "tcp://[::]:2375", "tcp://192.168.1.20:2375", "tcp://docker.example.com:2376", "ssh://user@host", "tcp://127.0.0.1.evil.com:2375"]) {
    expect(isLocalDockerEndpoint(bad), bad).toBe(false);
  }
  // port binding: loopback or the all-interfaces wildcard (owner decision); a specific other address is refused
  for (const ok of ["127.0.0.1:54322", "[::1]:54322", "0.0.0.0:54322", "[::]:54322"]) expect(isLocalBinding(ok), ok).toBe(true);
  for (const bad of ["192.168.1.20:54322", "10.0.0.5:54322", "[fe80::1]:54322", ":::54322", "127.0.0.1", "0.0.0.0"]) expect(isLocalBinding(bad), bad).toBe(false);
});
