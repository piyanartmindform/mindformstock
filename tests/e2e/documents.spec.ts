// UI + API tests for Documents Phase 2B. LOCAL Supabase + fake files (tests/fixtures/documents) only.
// Writing tests use a fresh project each run, so re-runs don't interfere and duplicates are per-project.
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { ADMIN, STAFF, PASSWORD, login } from "./helpers";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const CUSTOMER_A_NAME = "ลูกค้าทดสอบ A";
const SEED_PROJECT = "e2e40000-0000-4000-8000-000000000001";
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

test("staff: no documents tab or import page", async ({ page }) => {
  await login(page, STAFF);
  await page.goto(`/projects/${SEED_PROJECT}`);
  await expect(page.getByRole("link", { name: /^เอกสาร/ })).toHaveCount(0);
  await page.goto(`/projects/${SEED_PROJECT}?tab=documents`);
  await expect(page.getByText("อัปโหลดเอกสารต้นฉบับ")).toHaveCount(0);
  await page.goto(`/projects/${SEED_PROJECT}/documents/00000000-0000-4000-8000-000000000000/import`);
  await expect(page).toHaveURL(new RegExp(`/projects/${SEED_PROJECT}$`));
  await page.goto(`/customers/${encodeURIComponent(CUSTOMER_A_NAME)}?tab=projects`);
  await expect(page.getByText("เอกสารล่าสุด")).toHaveCount(0);
});

test("admin: upload, refuse fake/duplicate files, open with a short link, archive with reason, restore", async ({ page, context }) => {
  desktopOnly();
  test.setTimeout(120_000);
  const pid = await freshProject(`งานเอกสาร E2E ${Date.now()}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await expect(page.getByText("ยังไม่มีเอกสารในโปรเจกต์นี้")).toBeVisible();

  await page.getByLabel("หมายเหตุ").fill("ฉบับที่ลูกค้าส่งมา");
  await page.locator("#doc-file").setInputFiles([`${FIX}/quote-th.xlsx`, `${FIX}/drawing.pdf`, `${FIX}/site-photo.png`, `${FIX}/not-really.pdf`]);
  await expect(page.getByText("กำลังอัปโหลด…")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText("✕ not-really.pdf")).toBeVisible();
  await expect(page.getByText(/เนื้อไฟล์ไม่ตรงกับนามสกุล \.pdf/)).toBeVisible();
  for (const f of ["quote-th.xlsx", "drawing.pdf", "site-photo.png"]) await expect(docItem(page, f)).toBeVisible();
  await expect(docItem(page, "not-really.pdf")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^เอกสาร\s*3$/ })).toBeVisible();

  // stored privately at <project>/<sha256>.<ext> with the uploader + note, nothing for the refused file
  const rows = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&select=file_name,storage_path,sha256,size_bytes,note,uploaded_by,mime_type`);
  expect(rows).toHaveLength(3);
  const xlsxBytes = readFileSync(`${FIX}/quote-th.xlsx`);
  const xlsx = rows.find((r) => r.file_name === "quote-th.xlsx");
  expect(xlsx.sha256).toBe(createHash("sha256").update(xlsxBytes).digest("hex"));
  expect(xlsx.storage_path).toBe(`${pid}/${xlsx.sha256}.xlsx`);
  expect(Number(xlsx.size_bytes)).toBe(xlsxBytes.length);
  expect(xlsx.note).toBe("ฉบับที่ลูกค้าส่งมา");
  expect(xlsx.uploaded_by).toBeTruthy();
  expect(rows.find((r) => r.file_name === "site-photo.png").mime_type).toBe("image/png");

  // the same bytes again (even under another name) are refused before uploading
  await upload(page, "quote-th.xlsx");
  await expect(page.getByText('ไฟล์นี้มีในโปรเจกต์แล้ว ("quote-th.xlsx")')).toBeVisible();
  expect((await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&select=id`)).length).toBe(3);

  // open: a new tab gets a signed link that serves the file
  // (headless Chromium downloads a PDF rather than showing it, so read the link from the request the new tab makes)
  const [req] = await Promise.all([
    context.waitForEvent("request", (r) => /\/storage\/v1\/object\/sign\/project-docs\/.+token=/.test(r.url())),
    docItem(page, "drawing.pdf").getByRole("button", { name: "เปิดไฟล์ drawing.pdf" }).click(),
  ]);
  const signed = req.url();
  for (const p of context.pages()) if (p !== page) await p.close();
  const served = await fetch(signed);
  expect(served.status).toBe(200);
  expect(Buffer.from(await served.arrayBuffer()).toString("latin1")).toContain("%PDF-1.4");
  // the bucket is private: the public URL form serves nothing
  const pdfPath = rows.find((r) => r.file_name === "drawing.pdf").storage_path;
  expect((await fetch(`${api()}/storage/v1/object/public/project-docs/${pdfPath}`)).status).toBeGreaterThanOrEqual(400);

  // archive needs a reason; the file moves to "เก็บถาวรแล้ว" and stays in storage
  const pdf = docItem(page, "drawing.pdf");
  await pdf.getByRole("button", { name: "เก็บถาวร" }).click();
  await pdf.getByRole("button", { name: "ยืนยันเก็บถาวร" }).click();
  await expect(pdf.getByRole("alert")).toHaveText("กรุณาระบุเหตุผล");
  await pdf.getByLabel("เหตุผลในการเก็บถาวร *").fill("ใช้แบบฉบับใหม่แทน");
  await pdf.getByRole("button", { name: "ยืนยันเก็บถาวร" }).click();
  await expect(page.getByText("เก็บถาวรแล้ว (1)")).toBeVisible();
  await expect(page.getByRole("link", { name: /^เอกสาร\s*2$/ })).toBeVisible();
  const [arch] = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&file_name=eq.drawing.pdf&select=archived_at,archive_reason`);
  expect(arch.archived_at).toBeTruthy();
  expect(arch.archive_reason).toBe("ใช้แบบฉบับใหม่แทน");

  // uploading the archived file again points to restore instead
  await upload(page, "drawing.pdf");
  await expect(page.getByText(/มีอยู่แล้วในรายการเก็บถาวร/)).toBeVisible();

  await page.getByText("เก็บถาวรแล้ว (1)").click();
  await docItem(page, "drawing.pdf").getByRole("button", { name: "นำกลับมา" }).click();
  await expect(page.getByText("เก็บถาวรแล้ว (1)")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^เอกสาร\s*3$/ })).toBeVisible();

  // the customer page lists the newest documents of the customer's projects
  await page.goto(`/customers/${encodeURIComponent(CUSTOMER_A_NAME)}?tab=projects`);
  await expect(page.getByRole("heading", { name: "เอกสารล่าสุด" })).toBeVisible();
  await expect(page.getByText("site-photo.png").first()).toBeVisible();
});

test("admin: Excel -> draft quotation with column mapping, then CSV -> next revision of the confirmed set", async ({ page }) => {
  desktopOnly();
  test.setTimeout(150_000);
  const stamp = Date.now();
  const pid = await freshProject(`งานนำเข้า E2E ${stamp}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "quote-th.xlsx");
  await upload(page, "quote-utf8.csv");
  await expect(docItem(page, "drawing.pdf")).toHaveCount(0);

  // only spreadsheets offer the import
  await docItem(page, "quote-th.xlsx").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();
  await expect(page.getByRole("heading", { name: "นำเข้าใบเสนอราคาขายจากไฟล์" })).toBeVisible();

  // guessed: sheet 1, header row 4, Thai column names mapped
  await expect(page.getByLabel("ชีต")).toHaveValue("0");
  await expect(page.getByLabel("แถวหัวคอลัมน์")).toHaveValue("3");
  await expect(page.locator("#map-description")).toHaveValue("2");
  await expect(page.locator("#map-unit_price")).toHaveValue("5");
  await expect(page.getByTestId("import-summary")).toHaveText("นำเข้า 3 รายการ · ข้าม 6 แถว");
  await expect(page.locator('li[data-row="10"]')).toContainText('ราคาต่อหน่วย "สอบถาม" อ่านเป็นตัวเลขไม่ได้');
  await expect(page.locator('li[data-row="6"]')).toContainText("งานเฟอร์นิเจอร์");

  // the user decides: drop the installation row, then put it back
  await page.getByLabel("นำเข้าแถว 9").uncheck();
  await expect(page.getByTestId("import-summary")).toHaveText("นำเข้า 2 รายการ · ข้าม 7 แถว");
  await page.getByLabel("นำเข้าแถว 9").check();

  // remapping a column is the user's choice: clearing a required field blocks the import
  await page.locator("#map-description").selectOption("");
  await expect(page.getByText("เลือกคอลัมน์ รายละเอียด และ ราคาต่อหน่วย ก่อน")).toBeVisible();
  await page.locator("#map-description").selectOption("2");

  // required header fields are checked before anything is saved
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 3 รายการ" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveText("กรุณากรอกเลขที่เอกสาร");
  expect((await rest<any[]>(`quotations_mf?project_id=eq.${pid}&select=id`)).length).toBe(0);

  await page.getByLabel("ชื่อชุดใบเสนอราคา *").fill("งานหลักจากไฟล์");
  await page.getByLabel("เลขที่เอกสาร *").fill(`QT-IMP-${stamp}`);
  await expect(page.getByText("฿53,502.14").first()).toBeVisible(); // same grand total as the file's own summary row
  // the file's own summary rows (12-14) are read and match what the system computes
  const check = page.getByTestId("totals-check");
  await expect(check.locator("#src-subtotal")).toHaveValue("50002");
  await expect(check.locator("#src-vat")).toHaveValue("3500.14");
  await expect(check.locator("#src-total")).toHaveValue("53502.14");
  for (const k of ["subtotal", "vat", "total"]) await expect(check.locator(`[data-check="${k}"]`)).toContainText("✓ ตรงกัน");
  await expect(page.getByTestId("totals-mismatch")).toHaveCount(0);
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 3 รายการ" }).click();

  // lands on the DRAFT with an import notice; value of the project is untouched
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}\?imported=1$/);
  await expect(page.getByText(/นำเข้า 3 รายการจาก .quote-th\.xlsx. เป็นฉบับร่างแล้ว/)).toBeVisible();
  await expect(page.getByText('แถว 10: ราคาต่อหน่วย "สอบถาม" อ่านเป็นตัวเลขไม่ได้').first()).toBeVisible();
  await expect(page.getByText("ฉบับร่าง").first()).toBeVisible();
  await expect(page.getByText("นำเข้ารายการจากไฟล์")).toBeVisible();
  await expect(page.getByText("quote-th.xlsx · ใช้นำเข้ารายการ")).toBeVisible();
  const qid1 = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  const [q1] = await rest<any[]>(`quotations_mf?id=eq.${qid1}&select=status,subtotal,vat_amount,total,revision_no,doc_no`);
  expect(q1).toMatchObject({ status: "draft", revision_no: 0, doc_no: `QT-IMP-${stamp}` });
  expect([Number(q1.subtotal), Number(q1.vat_amount), Number(q1.total)]).toEqual([50002, 3500.14, 53502.14]);
  const items = await rest<any[]>(`quotation_items_mf?quotation_id=eq.${qid1}&select=line_no,description,group_name,item_code,quantity,unit_price&order=line_no`);
  expect(items.map((i) => [i.description, i.group_name, Number(i.quantity), Number(i.unit_price)])).toEqual([
    ["โต๊ะทำงาน 160 ซม. (สีขาว)", "งานเฟอร์นิเจอร์", 4, 8500],
    ['เก้าอี้ "Ergo" & พนักพิง', "งานเฟอร์นิเจอร์", 4, 3250.5],
    ["ค่าติดตั้งและขนส่ง", "งานติดตั้ง", 1, 3000],
  ]);
  expect((await rest<any[]>(`project_values_mf?project_id=eq.${pid}`)).length).toBe(0);
  const [ex] = await rest<any[]>(`document_extractions_mf?quotation_id=eq.${qid1}&select=method,status,source,result,request_id`);
  expect(ex).toMatchObject({ method: "excel", status: "applied" });
  expect(ex.request_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(ex.result.totals_check.mismatch).toBe(false);
  expect(Object.keys(ex.result.totals_check.compared).sort()).toEqual(["subtotal", "total", "vat"]);
  await expect(page.getByTestId("import-review")).toContainText("✓ ตรง");
  expect(ex.source.header_row).toBe(4);
  const [doc] = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&file_name=eq.quote-th.xlsx&select=quotation_id`);
  expect(doc.quotation_id).toBe(qid1);

  // the user confirms it (manual step), so the set can take a revision
  await page.getByRole("button", { name: "ลูกค้ายืนยันฉบับนี้" }).click();
  await page.getByRole("region", { name: "ยืนยันใบเสนอราคา" }).getByRole("button", { name: "ยืนยัน", exact: true }).click();
  await expect(page.getByText("บันทึกว่าลูกค้ายืนยันฉบับนี้แล้ว")).toBeVisible();

  // CSV with English headers into the same set as Rev.1
  await page.goto(`/projects/${pid}?tab=documents`);
  await docItem(page, "quote-utf8.csv").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();
  await expect(page.getByLabel("แถวหัวคอลัมน์")).toHaveValue("0");
  await expect(page.getByTestId("import-summary")).toHaveText("นำเข้า 3 รายการ · ข้าม 0 แถว");
  await page.getByLabel("นำเข้าเป็น").selectOption({ label: `งานหลักจากไฟล์ — ฉบับแก้ไขต่อจาก QT-IMP-${stamp} Rev.0` });
  await expect(page.getByLabel("เลขที่เอกสาร *")).toHaveCount(0);
  // this CSV has no summary rows: nothing to compare until the user types the document's total
  await expect(page.getByTestId("totals-check").locator('[data-check="total"]')).toContainText("ไม่ได้เทียบ");
  await page.locator("#src-total").fill("53,000.00");
  const mismatch = page.getByTestId("totals-mismatch");
  await expect(mismatch).toContainText("ยอดสุทธิ: เอกสาร ฿53,000.00 · ระบบคำนวณ ฿53,502.14");
  await expect(page.getByTestId("totals-check").locator('[data-check="total"]')).toContainText("✕ ไม่ตรง (ต่าง +฿502.14)");
  // a mismatch can't be imported by accident: it needs an explicit tick
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 3 รายการ" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "ติ๊กยืนยัน" })).toBeVisible();
  expect((await rest<any[]>(`quotations_mf?project_id=eq.${pid}&select=id`)).length).toBe(1);
  await page.getByLabel("ตรวจแล้ว ยืนยันนำเข้าแม้ยอดไม่ตรง").check();
  // costs follow a line across revisions: every row says which old line it is, and the admin must confirm the pairs
  const pairs = page.getByTestId("line-match");
  await expect(pairs.locator("select")).toHaveCount(3);
  await expect(pairs.getByLabel("ตรวจการจับคู่แล้ว")).not.toBeChecked();
  const old = await rest<any[]>(`quotation_items_mf?quotation_id=eq.${qid1}&select=line_id&order=line_no`);
  await pairs.locator("select").nth(0).selectOption(old[0].line_id);
  await pairs.locator("select").nth(1).selectOption(old[0].line_id);
  await expect(pairs.getByRole("alert")).toContainText("มากกว่าหนึ่งแถว");
  await pairs.locator("select").nth(1).selectOption(old[1].line_id);
  await pairs.locator("select").nth(2).selectOption("");
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 3 รายการ" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "ตรวจการจับคู่กับฉบับก่อน" })).toBeVisible();
  await pairs.getByLabel("ตรวจการจับคู่แล้ว").check();
  await page.getByRole("button", { name: "สร้างฉบับร่างจาก 3 รายการ" }).click();
  await expect(page).toHaveURL(/\?imported=1$/);
  const qid2 = page.url().match(/quotes\/([0-9a-f-]{36})/)![1];
  const kept = await rest<any[]>(`quotation_items_mf?quotation_id=eq.${qid2}&select=line_id&order=line_no`);
  expect(kept.slice(0, 2)).toEqual(old.slice(0, 2));
  expect(old.map((o) => o.line_id)).not.toContain(kept[2].line_id);
  // kept for later review: stored by the database, shown on the quotation without the ?imported notice
  const [ex2] = await rest<any[]>(`document_extractions_mf?quotation_id=eq.${qid2}&select=warnings,result`);
  expect(ex2.result.totals_check.mismatch).toBe(true);
  expect(ex2.warnings[0]).toBe("ยอดสุทธิ ในเอกสารต้นฉบับ 53,000.00 ไม่ตรงกับที่ระบบคำนวณ 53,502.14 (ต่าง 502.14)");
  await page.goto(`/projects/${pid}/quotes/${qid2}`);
  await expect(page.getByRole("alert").filter({ hasText: "ยอดตอนนำเข้าไม่ตรงกับเอกสารต้นฉบับ" })).toBeVisible();
  await expect(page.getByTestId("import-review")).toContainText("✕ ต่าง ฿502.14");
  await expect(page.getByTestId("import-review")).toContainText("ยอดสุทธิ ในเอกสารต้นฉบับ 53,000.00");
  const [q2] = await rest<any[]>(`quotations_mf?id=eq.${qid2}&select=status,revision_no,doc_no,subtotal`);
  expect(q2).toMatchObject({ status: "draft", revision_no: 1, doc_no: `QT-IMP-${stamp}` });
  expect(Number(q2.subtotal)).toBe(50002);
  // the confirmed Rev.0 still carries the project's value until Rev.1 is confirmed
  const [v] = await rest<any[]>(`project_values_mf?project_id=eq.${pid}&select=value_before_vat`);
  expect(Number(v.value_before_vat)).toBe(50002);

  // a set that already has a draft can't take another import
  await page.goto(`/projects/${pid}?tab=documents`);
  await docItem(page, "quote-th.xlsx").getByRole("link", { name: "นำเข้าเป็นใบเสนอราคา" }).click();
  const opt = page.getByLabel("นำเข้าเป็น").locator("option", { hasText: "งานหลักจากไฟล์" });
  await expect(opt).toBeDisabled();
  await expect(opt).toContainText("มีฉบับร่าง Rev.1 อยู่แล้ว");
});

test("admin: a file left in storage by a dropped upload is recorded only if its SHA-256 matches", async ({ page }) => {
  desktopOnly();
  test.setTimeout(90_000);
  const pid = await freshProject(`งานอัปโหลดซ้ำ E2E ${Date.now()}`);
  const put = (path: string, bytes: Buffer, type: string) =>
    fetch(`${api()}/storage/v1/object/project-docs/${path}`, { method: "POST", headers: { ...service(), "Content-Type": type }, body: new Uint8Array(bytes) });
  const pdf = readFileSync(`${FIX}/drawing.pdf`);
  const png = readFileSync(`${FIX}/site-photo.png`);
  const shaOf = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  // 1) the upload reached storage but the connection dropped before it was recorded: same bytes -> recorded
  expect((await put(`${pid}/${shaOf(pdf)}.pdf`, pdf, "application/pdf")).ok).toBe(true);
  // 2) something else sits under the photo's name (broken or wrong bytes) -> must not be recorded as the photo
  const broken = Buffer.from(png);
  broken[broken.length - 1] ^= 0xff; // same size, one byte different
  expect((await put(`${pid}/${shaOf(png)}.png`, broken, "image/png")).ok).toBe(true);

  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await upload(page, "drawing.pdf");
  await expect(page.getByText("บันทึกแล้ว").first()).toBeVisible();
  await upload(page, "site-photo.png");
  await expect(page.getByText(/ตรวจ SHA-256 ไม่ผ่าน/)).toBeVisible();
  const rows = await rest<any[]>(`project_documents_mf?project_id=eq.${pid}&select=file_name,sha256`);
  expect(rows).toEqual([{ file_name: "drawing.pdf", sha256: shaOf(pdf) }]);

  // the route itself: signed out -> 401; nonsense input -> 400
  const anon = await fetch(new URL("/api/documents/register", page.url()), { method: "POST", body: "{}" });
  expect(anon.status).toBe(401);
  const bad = await page.request.post("/api/documents/register", { data: { project_id: pid, sha256: "x", mime_type: "application/pdf", size_bytes: 1 } });
  expect(bad.status()).toBe(400);
});

test("staff and anonymous: the storage bucket and document functions refuse them", async () => {
  test.skip(test.info().project.name !== "desktop", "API check: once");
  // something real to (not) see
  const [doc] = await rest<any[]>("project_documents_mf?select=id,project_id,storage_path,project:projects_mf!inner(name)&project.name=like.*E2E*&limit=1");
  expect(doc).toBeTruthy();
  const staff = await signIn(STAFF);
  const anon = { apikey: process.env.E2E_ANON_KEY! };
  for (const [who, h] of [["staff", staff], ["anon", anon]] as const) {
    const rows = await fetch(`${api()}/rest/v1/project_documents_mf?select=*`, { headers: h });
    if (who === "staff") expect(await rows.json(), who).toEqual([]);
    else expect(rows.status, who).toBeGreaterThanOrEqual(400);
    const ex = await fetch(`${api()}/rest/v1/document_extractions_mf?select=*`, { headers: h });
    if (who === "staff") expect(await ex.json(), who).toEqual([]);
    else expect(ex.status, who).toBeGreaterThanOrEqual(400);
    // download, sign, list, upload: all refused
    const dl = await fetch(`${api()}/storage/v1/object/authenticated/project-docs/${doc.storage_path}`, { headers: h });
    expect(dl.status, `${who} download`).toBeGreaterThanOrEqual(400);
    const sign = await fetch(`${api()}/storage/v1/object/sign/project-docs/${doc.storage_path}`, {
      method: "POST",
      headers: { ...h, "Content-Type": "application/json" },
      body: JSON.stringify({ expiresIn: 60 }),
    });
    expect(sign.status, `${who} sign`).toBeGreaterThanOrEqual(400);
    const list = await fetch(`${api()}/storage/v1/object/list/project-docs`, {
      method: "POST",
      headers: { ...h, "Content-Type": "application/json" },
      body: JSON.stringify({ prefix: doc.project_id, limit: 10 }),
    });
    expect(await list.json(), `${who} list`).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: expect.any(String) })]));
    const fake = `${doc.project_id}/${"a".repeat(64)}.pdf`;
    const up = await fetch(`${api()}/storage/v1/object/project-docs/${fake}`, {
      method: "POST",
      headers: { ...h, "Content-Type": "application/pdf" },
      body: "%PDF-1.4 fake",
    });
    expect(up.status, `${who} upload`).toBeGreaterThanOrEqual(400);
    for (const fn of ["archive_project_document", "restore_project_document"]) {
      const r = await fetch(`${api()}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: { ...h, "Content-Type": "application/json" },
        body: JSON.stringify(fn === "archive_project_document" ? { p_id: doc.id, p_reason: "x" } : { p_id: doc.id }),
      });
      expect(r.status, `${who} ${fn}`).toBeGreaterThanOrEqual(400);
    }
  }
  // admin's own API: may read, but cannot overwrite or delete a stored file
  const admin = await signIn(ADMIN);
  const over = await fetch(`${api()}/storage/v1/object/project-docs/${doc.storage_path}`, {
    method: "PUT",
    headers: { ...admin, "Content-Type": "application/pdf", "x-upsert": "true" },
    body: "%PDF-1.4 overwrite",
  });
  expect(over.status, "admin overwrite").toBeGreaterThanOrEqual(400);
  const del = await fetch(`${api()}/storage/v1/object/project-docs`, {
    method: "DELETE",
    headers: { ...admin, "Content-Type": "application/json" },
    body: JSON.stringify({ prefixes: [doc.storage_path] }),
  });
  const deleted = del.ok ? await del.json() : [];
  expect(deleted, "admin delete removes nothing").toEqual([]);
  const still = await fetch(`${api()}/storage/v1/object/authenticated/project-docs/${doc.storage_path}`, { headers: admin });
  expect(still.status, "file still there").toBe(200);
});

test("layout: documents tab and import page fit the screen", async ({ page }) => {
  await login(page, ADMIN);
  const [doc] = await rest<any[]>("project_documents_mf?file_kind=eq.xlsx&archived_at=is.null&select=id,project_id&order=created_at.desc&limit=1");
  test.skip(!doc, "needs a document from the desktop run");
  for (const url of [`/projects/${doc.project_id}?tab=documents`, `/projects/${doc.project_id}/documents/${doc.id}/import`]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    if (url.endsWith("/import")) await expect(page.getByTestId("import-summary")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, url).toBeLessThanOrEqual(1);
  }
});
