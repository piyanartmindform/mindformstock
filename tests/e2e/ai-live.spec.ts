// UI + API tests for Phase 2D (real reader) against a FAKE OpenAI on this machine (tests/e2e/fakeOpenAI.ts).
// LOCAL Supabase + invented files and invented reader results only. No real AI call, no cost: the dev server always
// uses a fake key and OPENAI_BASE_URL=http://127.0.0.1:3199/v1 (scripts/local-test/dev-local.mjs).
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { ADMIN, STAFF, login } from "./helpers";
import { assertLocalTestDb, localChange, localRead } from "./localDb";
import { okReply, startFakeOpenAI, usage, type FakeOpenAI } from "./fakeOpenAI";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const FIX = "tests/fixtures/documents";
const PORT = 3199;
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
// Each run uploads its own copy (a comment after %%EOF makes the bytes, and so the file hash, unique): a file read
// in an earlier run would otherwise be reused at no cost instead of being read.
const RUN = Date.now();
const pdfCopy = (file: string) => Buffer.concat([readFileSync(`${FIX}/${file}`), Buffer.from(`\n%e2e-run-${RUN}\n`)]);
async function upload(page: Page, file: string) {
  await page.locator("#doc-file").setInputFiles({ name: file, mimeType: "application/pdf", buffer: pdfCopy(file) });
  await expect(page.getByText("กำลังอัปโหลด…")).toHaveCount(0, { timeout: 20_000 });
}
const docItem = (page: Page, name: string) => page.locator(`li[data-doc="${name}"]`);

// invented quotation (same figures as tests/aiOpenAI.test.mjs): material/labour split, % line discount, bill
// discount 5%, VAT 7% -> 34,561.00. One line marked unclear by the "reader".
const item = (o: Record<string, string | null>) => ({ item_code: null, group_name: null, unit: null, quantity: null, unit_price: null, material_unit_price: null, labour_unit_price: null, discount_amount: null, discount_percent: null, line_total: null, uncertain: null, ...o });
const result = (docNo: string) => ({
  header: { doc_no: docNo, doc_date: "2026-12-01", valid_until: null, supplier_name: null, currency: "THB", vat_mode: "exclusive", vat_rate: "7" },
  items: [
    item({ group_name: "งานฝ้า", description: "ฝ้าเพดานยิปซัม 9 มม.\nโครงซีลาย", unit: "ตร.ม.", quantity: "20", material_unit_price: "350.00", labour_unit_price: "150.00", line_total: "10000.00" }),
    item({ group_name: "งานผนัง", description: "ผนังกั้นห้อง", unit: "ชุด", quantity: "2", unit_price: "12500.00", discount_percent: "10", line_total: "22500.00", uncertain: "ส่วนลดพิมพ์จาง ตรวจอีกครั้ง" }),
    item({ group_name: "อื่น ๆ", description: "ค่าขนส่ง (เหมา)", unit: "งาน", quantity: "1", unit_price: "1500.00", line_total: "1500.00" }),
  ],
  totals: { gross: "34000.00", discount: "1700.00", discount_percent: "5", subtotal: "32300.00", vat: "2261.00", total: "34561.00" },
  notes: ["หน้า 3 เป็นเงื่อนไขการชำระเงิน ไม่มีรายการ"],
});

let fake: FakeOpenAI;
test.beforeAll(async () => {
  fake = await startFakeOpenAI(PORT);
});
test.afterAll(async () => {
  await fake?.close();
  // put the local switch back to the mock reader whatever happened
  if (localRead("select environment from public.runtime_settings_mf") === "test") localChange("update public.runtime_settings_mf set ai_extract_mode = 'mock', updated_at = now()");
});

test("admin: switch AI on -> read a PDF with the real reader (fake OpenAI) -> review -> sales draft with material/labour", async ({ page }) => {
  test.skip(test.info().project.name !== "desktop", "writes data: desktop run only");
  assertLocalTestDb();
  test.setTimeout(180_000);
  const stamp = Date.now();
  const projectName = `งานอ่าน AI จริง E2E ${stamp}`;
  const pid = await freshProject(projectName);
  await login(page, ADMIN);

  // Settings › AI อ่านเอกสาร: from the test database's mock reader to the real reader, with a confirmation
  await page.goto("/settings");
  await page.getByText("AI อ่านเอกสาร").click();
  await expect(page.getByTestId("ai-mode")).toContainText("ข้อมูลจำลอง");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "เปิด AI" }).click();
  await expect(page.getByTestId("ai-mode")).toContainText("เปิด (OpenAI)");
  await expect(page.getByText("โมเดล: gpt-6.1-terra")).toBeVisible();
  await expect(page.getByText(/→ เปิด \(OpenAI\)/)).toBeVisible();
  const spentBefore = Number(localRead("select coalesce(sum(est_cost_usd), 0) from public.document_extractions_mf where method = 'ai' and model <> 'mock'"));

  // upload + read: cost and budget shown first; exactly one call to the provider
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "supplier-quote-3pages.pdf");
  await docItem(page, "supplier-quote-3pages.pdf").getByRole("link", { name: "อ่านข้อมูลเพื่อนำเข้า" }).click();
  const info = page.getByTestId("ai-live-info");
  await expect(info).toContainText("OpenAI · gpt-6.1-terra");
  await expect(info).toContainText("ไม่ส่งข้อมูลลูกค้าหรือโปรเจกต์");
  await expect(page.getByTestId("ai-budget-left")).toContainText("/ $5.00");
  fake.queue.push(okReply(result(`QT-AI-${stamp}`)));
  const sent = fake.requests.length;
  await page.getByRole("button", { name: "อ่านด้วย AI" }).click();
  await expect(page.getByTestId("ai-result")).toContainText("ตัวอ่าน: gpt-6.1-terra", { timeout: 30_000 });
  expect(fake.requests.length).toBe(sent + 1);

  // what was sent: the file itself, store=false, strict schema; no project/customer data, the real key never used
  const req = fake.requests[fake.requests.length - 1];
  expect(req.auth).toBe("Bearer local-fake-key");
  expect(req.body.store).toBe(false);
  expect(req.body.model).toBe("gpt-6.1-terra");
  expect(req.body.text.format.strict).toBe(true);
  const file = req.body.input[0].content[0];
  expect(file.type).toBe("input_file");
  expect(file.file_data).toBe(`data:application/pdf;base64,${pdfCopy("supplier-quote-3pages.pdf").toString("base64")}`);
  const bodyText = JSON.stringify(req.body);
  expect(bodyText).not.toContain(projectName);
  expect(bodyText).not.toContain("ลูกค้าทดสอบ");

  // review: the existing Smart Import review, with the reader's doubts and the cost shown
  await expect(page.getByTestId("ai-cost")).toContainText("ค่าใช้จ่ายการอ่านครั้งนี้ $0.0240");
  await expect(page.getByTestId("ai-doubts")).toContainText("แถว 3: ส่วนลดพิมพ์จาง ตรวจอีกครั้ง");
  await expect(page.getByTestId("ai-doubts")).toContainText("หน้า 3 เป็นเงื่อนไขการชำระเงิน");
  await expect(page.getByTestId("import-summary")).toContainText("นำเข้า 3 รายการ");
  for (const k of ["subtotal", "vat", "total"]) await expect(page.locator(`[data-check="${k}"]`)).toContainText("✓ ตรงกัน");
  await expect(page.getByLabel("เลขที่เอกสาร *")).toHaveValue(`QT-AI-${stamp}`);
  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("งานจาก AI");
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 3 รายการ" }).click();
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}\?imported=1$/);
  const qid = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  const [q] = await rest<any[]>(`quotations_mf?id=eq.${qid}&select=status,discount_amount,subtotal,vat_amount,total`);
  expect([q.status, Number(q.discount_amount), Number(q.subtotal), Number(q.vat_amount), Number(q.total)]).toEqual(["draft", 1700, 32300, 2261, 34561]);
  const lines = await rest<any[]>(`quotation_items_mf?quotation_id=eq.${qid}&select=line_no,description,unit_price,material_unit_price,labour_unit_price,discount_amount,line_total&order=line_no`);
  expect(lines.map((l) => [Number(l.unit_price), l.material_unit_price && Number(l.material_unit_price), l.labour_unit_price && Number(l.labour_unit_price), Number(l.discount_amount), Number(l.line_total)])).toEqual([
    [500, 350, 150, 0, 10000],
    [12500, null, null, 2500, 22500],
    [1500, null, null, 0, 1500],
  ]);
  expect(lines[0].description).toBe("ฝ้าเพดานยิปซัม 9 มม.\nโครงซีลาย");
  const [x] = await rest<any[]>(`document_extractions_mf?quotation_id=eq.${qid}&select=method,status,model,input_tokens,output_tokens,est_cost_usd,source`);
  expect([x.method, x.status, x.model, x.input_tokens, x.output_tokens, Number(x.est_cost_usd), x.source.pages]).toEqual(["ai", "applied", "gpt-6.1-terra", 9000, 3000, 0.024, 3]);

  // the same file uploaded to another project: earlier result reused, no second call, no cost
  const pid2 = await freshProject(`งานไฟล์ซ้ำ E2E ${stamp}`);
  await page.goto(`/projects/${pid2}?tab=documents`);
  await upload(page, "supplier-quote-3pages.pdf");
  await docItem(page, "supplier-quote-3pages.pdf").getByRole("link", { name: "อ่านข้อมูลเพื่อนำเข้า" }).click();
  const callsBefore = fake.requests.length;
  await page.getByRole("button", { name: "อ่านด้วย AI" }).click();
  await expect(page.getByTestId("ai-cost")).toContainText("ใช้ผลการอ่านเดิมของไฟล์เดียวกัน ไม่มีค่าใช้จ่ายเพิ่ม");
  expect(fake.requests.length).toBe(callsBefore);

  // discard -> read again = a new paid call; a provider error is shown and the read is recorded as failed
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("ai-discard").click();
  await expect(page.getByRole("button", { name: "อ่านด้วย AI" })).toBeVisible();
  fake.queue.push({ status: 429, body: { error: { message: "Rate limit reached" } } });
  await page.getByRole("button", { name: "อ่านด้วย AI" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toContainText("วงเงินหมด", { timeout: 30_000 });
  expect(fake.requests.length).toBe(callsBefore + 1);
  const [doc2] = await rest<any[]>(`project_documents_mf?project_id=eq.${pid2}&select=id`);
  const reads = await rest<any[]>(`document_extractions_mf?document_id=eq.${doc2.id}&method=eq.ai&select=status,est_cost_usd,error&order=created_at`);
  expect(reads.map((r) => r.status)).toEqual(["discarded", "failed"]);
  expect(Number(reads[1].est_cost_usd)).toBeGreaterThan(0); // no usage reported: the reserve stays counted
  expect(reads[1].error).toContain("429");

  // spend shown in Settings = what the database counted
  const spentAfter = Number(localRead("select coalesce(sum(est_cost_usd), 0) from public.document_extractions_mf where method = 'ai' and model <> 'mock'"));
  expect(spentAfter).toBeCloseTo(spentBefore + 0.024 + Number(reads[1].est_cost_usd), 4);
  await page.goto("/settings/ai");
  await expect(page.getByTestId("ai-spent")).toContainText(`$${spentAfter.toFixed(2)}`);

  // switch off (a test database goes back to its mock reader): the real reader is no longer offered
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "ปิด AI" }).click();
  await expect(page.getByTestId("ai-mode")).toContainText("ข้อมูลจำลอง");
  await page.goto(`/projects/${pid2}/documents/${doc2.id}/import`);
  await expect(page.getByRole("button", { name: "อ่านข้อมูล (จำลอง)" })).toBeVisible();
  const r = await page.request.post("/api/documents/extract", { data: { document_id: doc2.id, request_id: crypto.randomUUID() } });
  expect(fake.requests.length).toBe(callsBefore + 1); // mock mode: nothing sent to the provider
  expect(r.ok()).toBe(true);
});

test("hidden page count -> reserved for the maximum; a read over the monthly budget is refused before anything is sent", async ({ page }) => {
  test.skip(test.info().project.name !== "desktop", "writes data: desktop run only");
  assertLocalTestDb();
  test.setTimeout(120_000);
  const pid = await freshProject(`งานงบ AI E2E ${Date.now()}`);
  await login(page, ADMIN);
  localChange("update public.runtime_settings_mf set ai_extract_mode = 'live', updated_at = now()");
  const spent = Number(localRead("select coalesce(sum(est_cost_usd), 0) from public.document_extractions_mf where method = 'ai' and model <> 'mock' and created_at >= date_trunc('month', now() at time zone 'Asia/Bangkok') at time zone 'Asia/Bangkok'"));
  try {
    // drawing.pdf keeps its pages in compressed streams: the app can't count them, so it reserves for 10 pages
    await page.goto(`/projects/${pid}?tab=documents`);
    await upload(page, "drawing.pdf");
    const [doc] = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&select=id`);
    localChange(`update public.runtime_settings_mf set ai_monthly_budget_usd = ${(spent + 0.05).toFixed(4)}`);
    await page.goto(`/projects/${pid}/documents/${doc.id}/import`);
    await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toContainText("งบ AI เดือนนี้เหลือไม่พอ");
    await expect(page.getByRole("button", { name: "อ่านด้วย AI" })).toBeDisabled();
    const calls = fake.requests.length;
    const res = await page.request.post("/api/documents/extract", { data: { document_id: doc.id, request_id: crypto.randomUUID() } });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toContain("งบ AI เดือนนี้ไม่พอ");
    expect(fake.requests.length).toBe(calls);
    expect(await rest<any[]>(`document_extractions_mf?document_id=eq.${doc.id}&select=id`)).toHaveLength(0);

    // with budget again: the read goes through, reserved for 10 pages, then charged at the real usage
    localChange("update public.runtime_settings_mf set ai_monthly_budget_usd = 5");
    fake.queue.push(okReply(result(`QT-AI-B-${Date.now()}`), usage(30000, 4000)));
    const ok = await page.request.post("/api/documents/extract", { data: { document_id: doc.id, request_id: crypto.randomUUID() } });
    expect(ok.ok()).toBe(true);
    const [x] = await rest<any[]>(`document_extractions_mf?document_id=eq.${doc.id}&select=status,est_cost_usd,source`);
    expect([x.status, x.source.pages, Number(x.est_cost_usd)]).toEqual(["extracted", 10, 0.05]);
  } finally {
    localChange("update public.runtime_settings_mf set ai_monthly_budget_usd = 5, ai_extract_mode = 'mock', updated_at = now()");
  }
});

test("staff and anonymous: no AI settings page, no switch, no reading", async ({ page, request }) => {
  const anon = await request.post("/api/documents/extract", { data: { document_id: crypto.randomUUID(), request_id: crypto.randomUUID() } });
  expect(anon.status()).toBe(401);
  await login(page, STAFF);
  await page.goto("/settings");
  await expect(page.getByText("AI อ่านเอกสาร")).toHaveCount(0);
  await page.goto("/settings/ai");
  await expect(page).toHaveURL(/\/settings$/);
  const calls = fake.requests.length;
  const res = await page.request.post("/api/documents/extract", { data: { document_id: crypto.randomUUID(), request_id: crypto.randomUUID() } });
  expect([403, 404]).toContain(res.status());
  expect(fake.requests.length).toBe(calls);
});

test("layout: AI settings fits a phone and a desktop", async ({ page }) => {
  await login(page, ADMIN);
  await page.goto("/settings/ai");
  await expect(page.getByTestId("ai-mode")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
