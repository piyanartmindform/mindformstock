// UI tests for Phase 3B-1 (purchase orders). LOCAL Supabase + invented data only.
// Each test makes its own project and suppliers, so re-runs don't interfere.
import { expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, login, test } from "./helpers";
import { localChange, localRead } from "./localDb";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const ADMIN_ID = "e2e00000-0000-4000-8000-00000000000a";
const uid = () => crypto.randomUUID();
const asAdmin = `select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated"}', true);`;

// project + confirmed quotation + costs: cabinets 10 x 100 and work 30 man-days x 900 (each for the whole sale)
function setup() {
  const pid = uid();
  const supplier = `ซัพพลายเออร์ทดสอบ ${pid.slice(0, 6)}`;
  localChange(`${asAdmin}
    insert into projects_mf (id, customer_id, name, status) values ('${pid}', '${CUSTOMER_A}', 'งานจัดซื้อ E2E', 'in_progress');
    select confirm_quotation((save_quotation_draft(null, '${pid}', 'งานหลัก', '{"doc_no":"QT-${pid.slice(0, 8)}","vat_mode":"none","discount_amount":"0"}',
      '[{"item_code":"CB-1","description":"ชุดตู้ A","unit":"ชุด","quantity":"1","unit_price":"100000"}]')->>'id')::uuid);
    select save_project_costs('${pid}', '[{"source_type":"other","description":"ตู้เหล็ก","quantity":"10","unit":"ใบ","unit_cost":"100","price_vat":"none"},{"source_type":"labour","description":"ค่าแรงติดตั้ง","quantity":"30","unit":"คน-วัน","unit_cost":"900","price_vat":"none"}]', 'value',
      (select jsonb_agg(jsonb_build_object('line_id', i.line_id)) from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id where q.project_id = '${pid}'), gen_random_uuid());
    select save_supplier(null, null, '{"name":"${supplier}"}', gen_random_uuid());`);
  return { pid, supplier };
}
const costId = (pid: string, name: string) => localRead(`select id from project_costs_mf where project_id = '${pid}' and description = '${name}'`).trim();
const issued = (pid: string, supplier: string, cost: string, qty: number) =>
  localChange(`${asAdmin}
    select issue_purchase_order((d->>'id')::uuid, (d->>'version')::int, 'ทดสอบ', gen_random_uuid()) from (select save_purchase_order('${pid}', null, null,
      jsonb_build_object('supplier_id', (select id from suppliers_mf where name = '${supplier}'), 'origin', 'system'),
      jsonb_build_array(jsonb_build_object('cost_id', '${cost}', 'description', 'ตู้เหล็ก', 'unit', 'ใบ', 'quantity', '${qty}', 'plan_quantity', '${qty}', 'unit_price', '100')), gen_random_uuid()) d) x;`);
const cards = (page: Page) => page.getByTestId("purchasing-cards");
const alert = (page: Page, t: string | RegExp) => expect(page.getByRole("alert").filter({ hasText: t }).first()).toBeVisible();
async function shot(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/purchasing-${test.info().project.name}-${name}.png`, fullPage: true });
}

test("staff: no purchasing tab, and its pages are not reachable", async ({ page }) => {
  const { pid, supplier } = setup();
  issued(pid, supplier, costId(pid, "ตู้เหล็ก"), 1);
  const po = localRead(`select id from purchase_orders_mf where project_id = '${pid}'`).trim();
  await login(page, STAFF);
  await page.goto(`/projects/${pid}?tab=purchasing`);
  await expect(page.getByRole("link", { name: "จัดซื้อ" })).toHaveCount(0);
  await expect(cards(page)).toHaveCount(0);
  for (const path of ["new", po, `${po}/edit`, `${po}/print`]) {
    await page.goto(`/projects/${pid}/purchasing/${path}`);
    await expect(page).toHaveURL(new RegExp(`/projects/${pid}$`));
  }
});

test("admin: from the plan to an issued PO, print it, revise, cancel a part, void", async ({ page }) => {
  test.setTimeout(180_000);
  const { pid, supplier } = setup();
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=purchasing`);
  await expect(cards(page)).toContainText("฿28,000.00");
  await shot(page, "tab-empty");
  await page.getByRole("link", { name: "สั่งซื้อ ตู้เหล็ก" }).click();
  await expect(page.getByTestId("po-line")).toHaveCount(1);
  await expect(page.getByLabel("จำนวน *")).toHaveValue("10");
  await expect(page.getByLabel("ราคาต่อหน่วย *")).toHaveValue("100.00");

  // what is missing is said, and nothing typed is lost
  await page.getByLabel("จำนวน *").fill("6");
  await page.getByRole("button", { name: "บันทึกร่างและตรวจ" }).click();
  await alert(page, "กรุณาเลือก Supplier");
  await expect(page.getByLabel("จำนวน *")).toHaveValue("6");
  await page.getByLabel("Supplier *").selectOption({ label: supplier });
  await expect(page.getByTestId("po-totals")).toContainText("฿642.00");
  await shot(page, "form");
  await page.getByRole("button", { name: "บันทึกร่างและตรวจ" }).click();

  await expect(page.getByRole("status")).toContainText("บันทึกฉบับร่างแล้ว");
  await expect(page.getByTestId("po-issues")).toContainText("ยังไม่มีงบต้นทุนที่ยืนยัน");
  await shot(page, "draft");
  await page.getByRole("button", { name: "ยืนยันสั่งซื้อ" }).click();
  await alert(page, "ระบุเหตุผล");
  await page.getByLabel("เหตุผลที่สั่งซื้อ *").fill("ของใช้เวลาผลิตนาน");
  await page.getByRole("button", { name: "ยืนยันสั่งซื้อ" }).click();
  await expect(page.getByRole("status")).toContainText("ยืนยันสั่งซื้อแล้ว");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/PO-25\d\d-\d{4}/);
  await shot(page, "issued");
  const url = page.url().split("?")[0];

  await page.getByRole("link", { name: "พิมพ์ / PDF" }).click();
  const paper = page.locator("#print-area");
  await expect(paper).toContainText("ใบสั่งซื้อ");
  await expect(paper).toContainText("642.00 THB");
  for (const secret of ["งานจัดซื้อ E2E", "ของใช้เวลาผลิตนาน", "แผน"]) await expect(paper).not.toContainText(secret);
  await shot(page, "print");
  await page.getByRole("link", { name: "EN" }).click();
  await expect(paper).toContainText("Purchase Order");
  await page.getByRole("button", { name: /Preview/ }).click();
  await expect(page.getByRole("link", { name: /Download PDF/ }).or(page.getByRole("button", { name: /Download PDF/ })).last()).toBeVisible({ timeout: 30_000 });

  await page.goto(`${url}/edit`);
  await expect(page.getByLabel("Supplier *")).toBeDisabled();
  await expect(page.getByTestId("po-line")).toContainText("แผนเหลือให้สั่ง 10 ใบ");
  await page.getByLabel("ราคาต่อหน่วย *").fill("110");
  await page.getByRole("button", { name: "บันทึกเป็น Rev.1" }).click();
  await alert(page, "เหตุผลที่แก้");
  await page.getByLabel(/เหตุผลที่แก้/).fill("ราคาใหม่จากเจ้าเดิม");
  await page.getByRole("button", { name: "บันทึกเป็น Rev.1" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Rev.1");
  await expect(page.getByTestId("po-detail-totals")).toContainText("฿706.20");
  await expect(page.getByTestId("po-history")).toContainText("แพงกว่าแผน ฿60.00");

  await page.getByRole("button", { name: "ยกเลิกยอดค้าง" }).click();
  await page.getByLabel("รายการ *").selectOption({ index: 1 });
  await page.getByLabel("จำนวนที่ยกเลิก *").fill("7");
  await page.getByLabel("เหตุผล *").fill("ไม่ใช้แล้ว");
  await page.getByRole("button", { name: "ยืนยันยกเลิกยอดนี้" }).click();
  await alert(page, "ไม่เกิน 6");
  await page.getByLabel("จำนวนที่ยกเลิก *").fill("2");
  await shot(page, "cancel");
  await page.getByRole("button", { name: "ยืนยันยกเลิกยอดนี้" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Rev.2");
  await expect(page.getByTestId("po-detail-line")).toContainText("ยกเลิกแล้ว 2 จาก 6");

  await page.goto(`/projects/${pid}?tab=purchasing`);
  await expect(cards(page)).toContainText("฿440.00");
  await expect(cards(page)).toContainText("฿27,600.00");
  await expect(page.getByTestId("plan-cost").first()).toContainText("4 / 10 ใบ");
  await page.getByRole("button", { name: /ตามใบสั่งซื้อ/ }).click();
  await shot(page, "tab-po");
  await page.getByTestId("po-row").click();
  await page.getByRole("button", { name: "ยกเลิกทั้งใบ" }).click();
  await page.getByLabel("เหตุผล *").fill("เปลี่ยนเจ้า");
  await page.getByRole("button", { name: "ยืนยันยกเลิกทั้งใบ" }).click();
  await expect(page.getByText("ใบนี้ยกเลิกแล้ว")).toBeVisible();
  await expect(page.getByRole("link", { name: /แก้เป็น Rev/ })).toHaveCount(0);
  await page.goto(`${url}/print`);
  await expect(paper).toContainText("ยกเลิกแล้ว");
  await page.goto(`/projects/${pid}?tab=purchasing`);
  await expect(cards(page)).toContainText("฿28,000.00");
});

test("admin: another unit, a lump sum, outside the plan, and a supplier added on the way", async ({ page }) => {
  test.setTimeout(120_000);
  const { pid, supplier } = setup();
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}/purchasing/new`);
  await page.getByRole("button", { name: "+ เพิ่มใหม่" }).click();
  await page.getByLabel("ชื่อ *").fill(supplier);
  await expect(page.getByTestId("similar-suppliers")).toContainText(supplier);
  await page.getByLabel("ชื่อ *").fill(`โรงงานใหม่ ${uid().slice(0, 8)}`);
  await page.getByLabel("เลขผู้เสียภาษี").fill(String(Date.now()));
  await page.getByLabel("เลขผู้เสียภาษี").press("Enter"); // saves the supplier, not the PO
  await expect(page.getByTestId("supplier-editor")).toHaveCount(0);
  await expect(page.getByLabel("Supplier *")).not.toHaveValue("");
  await expect(page).toHaveURL(/purchasing\/new$/);

  await page.getByRole("button", { name: "เพิ่ม ตู้เหล็ก" }).click();
  if (!(await page.getByRole("button", { name: "เพิ่ม ค่าแรงติดตั้ง" }).isVisible())) await page.getByText("+ เพิ่มรายการ").click();
  await page.getByRole("button", { name: "เพิ่ม ค่าแรงติดตั้ง" }).click();
  await page.getByRole("button", { name: "+ รายการนอกแผน" }).click();
  const [box, work, extra] = [0, 1, 2].map((i) => page.getByTestId("po-line").nth(i));
  await box.getByLabel("หน่วย", { exact: true }).fill("กล่อง");
  await box.getByLabel("จำนวน *").fill("2");
  await box.getByLabel("ราคาต่อหน่วย *").fill("400");
  await work.getByLabel("คิดราคา").selectOption("amount");
  await work.getByLabel("มูลค่างาน *").fill("13500");
  await extra.getByLabel(/รายละเอียด/).fill("ค่าขนขึ้นชั้น 5");
  await extra.getByLabel("จำนวน *").fill("1");
  await extra.getByLabel("ราคาต่อหน่วย *").fill("500");
  await page.getByRole("button", { name: "บันทึกร่างและตรวจ" }).click();
  await alert(page, "รายการที่ 1: ระบุว่าเท่ากับกี่ ใบ ของแผน");
  await box.getByLabel(/2 กล่อง เท่ากับกี่ ใบ/).fill("8");
  await work.getByLabel(/ครอบคลุมกี่ คน-วัน/).fill("15");
  await page.getByRole("button", { name: "บันทึกร่างและตรวจ" }).click();
  await alert(page, "รายการที่ 3: รายการนอกแผนต้องมีเหตุผล");
  await extra.getByLabel(/เหตุผลที่ซื้อนอกแผน/).fill("ลิฟต์เสีย");
  await shot(page, "form-units");
  await page.getByRole("button", { name: "บันทึกร่างและตรวจ" }).click();
  await page.getByLabel("เหตุผลที่สั่งซื้อ *").fill("ทดสอบ");
  await page.getByRole("button", { name: "ยืนยันสั่งซื้อ" }).click();
  await expect(page.getByRole("status")).toContainText("ยืนยันสั่งซื้อแล้ว");
  await shot(page, "issued-units");
  await page.goto(`/projects/${pid}?tab=purchasing`);
  await expect(cards(page)).toContainText("฿14,800.00"); // 800 + 13,500 + 500
  await expect(cards(page)).toContainText("฿13,700.00"); // 2 x 100 + 15 x 900
  await expect(cards(page)).toContainText("฿500.00");
  await shot(page, "tab-cost");

  // another quantity in another unit: what it covers follows; another conversion is confirmed; a lump sum's value doesn't change the work
  await page.getByRole("button", { name: /ตามใบสั่งซื้อ/ }).click();
  await page.getByTestId("po-row").click();
  await page.getByRole("link", { name: "แก้เป็น Rev.1" }).click();
  await box.getByLabel("จำนวน *").fill("");
  await box.getByLabel("จำนวน *").fill("3");
  await expect(box.getByLabel(/3 กล่อง เท่ากับกี่ ใบ/)).toHaveValue("12"); // 2 boxes = 8
  await expect(box.getByRole("checkbox")).toHaveCount(0);
  await work.getByLabel("มูลค่างาน *").fill("14000");
  await expect(work.getByLabel(/ครอบคลุมกี่ คน-วัน/)).toHaveValue("15");
  await box.getByLabel(/3 กล่อง เท่ากับกี่ ใบ/).fill("9");
  await page.getByLabel(/เหตุผลที่แก้/).fill("กล่องเล็กลง");
  await page.getByRole("button", { name: "บันทึกเป็น Rev.1" }).click();
  await alert(page, "รายการที่ 1: ยืนยันว่าเปลี่ยนจำนวนที่ครอบคลุม");
  await expect(box.getByText("ยืนยันเปลี่ยนจาก 12 เป็น 9 ใบ")).toBeVisible();
  await shot(page, "form-rate");
  await box.getByRole("checkbox").check();
  await page.getByRole("button", { name: "บันทึกเป็น Rev.1" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Rev.1");
  await expect(page.getByTestId("po-detail-line").first()).toContainText("ทั้งบรรทัด = 9 ใบ");

  // the unit or the way of pricing to another one and back: still confirmed against the issued line (3 boxes = 9)
  await page.goto(`${page.url().split("?")[0]}/edit`);
  const unit = box.getByLabel("หน่วย", { exact: true }), sure = box.getByRole("checkbox"), rev2 = page.getByRole("button", { name: "บันทึกเป็น Rev.2" });
  await page.getByLabel(/เหตุผลที่แก้/).fill("แก้หน่วย");
  await unit.fill("ลัง");
  await unit.fill("กล่อง");
  await box.getByLabel(/3 กล่อง เท่ากับกี่ ใบ/).fill("9");
  await expect(sure).toHaveCount(0); // as issued: nothing to confirm
  await box.getByLabel(/3 กล่อง เท่ากับกี่ ใบ/).fill("6");
  await rev2.click();
  await alert(page, "รายการที่ 1: ยืนยันว่าเปลี่ยนจำนวนที่ครอบคลุม");
  await expect(box.getByText("ยืนยันเปลี่ยนจาก 9 เป็น 6 ใบ")).toBeVisible();
  await sure.check();
  await unit.fill("ใบ"); // the plan's own unit: another conversion, and the old confirmation is gone
  await expect(box.getByText("ยืนยันเปลี่ยนจาก 3 กล่อง = 9 ใบ เป็น 3 ใบ = 3 ใบ")).toBeVisible();
  await expect(sure).not.toBeChecked();
  await shot(page, "form-unit-changed");
  await box.getByLabel("คิดราคา").selectOption("amount");
  await box.getByLabel("มูลค่างาน *").fill("1200");
  await box.getByLabel(/ครอบคลุมกี่ ใบ/).fill("9");
  await expect(box.getByText("ยืนยันเปลี่ยนจาก 3 กล่อง = 9 ใบ เป็น เหมาทั้งงาน = 9 ใบ")).toBeVisible();
  await box.getByLabel("คิดราคา").selectOption("quantity");
  await unit.fill("กล่อง");
  await box.getByLabel("จำนวน *").fill("3");
  await box.getByLabel(/3 กล่อง เท่ากับกี่ ใบ/).fill("6");
  await rev2.click();
  await alert(page, "รายการที่ 1: ยืนยันว่าเปลี่ยนจำนวนที่ครอบคลุม");
  await sure.check();
  await rev2.click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Rev.2");
  await expect(page.getByTestId("po-detail-line").first()).toContainText("ทั้งบรรทัด = 6 ใบ");

  // after a part was cancelled the unit stays
  const [line, version] = localRead(`select l.id || ' ' || p.version from purchase_order_lines_mf l join purchase_orders_mf p on p.id = l.po_id where p.project_id = '${pid}' and l.line_no = 1`).trim().split(" ");
  localChange(`${asAdmin} select cancel_po_remaining('${line}', ${version}, '1', 'ไม่เอา', gen_random_uuid());`);
  await page.goto(`${page.url().split("?")[0]}/edit`);
  await expect(box.getByLabel("หน่วย", { exact: true })).toBeDisabled();
  await expect(box.getByLabel("คิดราคา")).toBeDisabled();
  await expect(box).toContainText("เปลี่ยนหน่วยไม่ได้");
  await shot(page, "form-cancelled");
});

test("admin: a cost that was ordered leaves the plan only with its order moved", async ({ page }) => {
  test.setTimeout(120_000);
  const { pid, supplier } = setup();
  const a = costId(pid, "ตู้เหล็ก");
  localChange(`${asAdmin}
    select save_project_costs('${pid}', '[{"source_type":"other","description":"ตู้อีกเจ้า","quantity":"5","unit":"กล่อง","unit_cost":"180","price_vat":"none"}]', 'value',
      (select jsonb_agg(jsonb_build_object('line_id', i.line_id)) from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id where q.project_id = '${pid}'), gen_random_uuid());`);
  const b = costId(pid, "ตู้อีกเจ้า");
  localChange(`${asAdmin} select save_cost_set('${pid}', null, mf_cost_revision('${pid}'), 'ตู้', '[{"cost_id":"${a}","option_no":1},{"cost_id":"${b}","option_no":2}]', 1);`);
  issued(pid, supplier, a, 4);
  const set = localRead(`select id from project_cost_sets_mf where project_id = '${pid}'`).trim();
  const counted = (id: string) => localRead(`select '${id}' in (select mf_counted_costs('${pid}')::text)`).trim();
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}/costs/compare/${set}`);
  await page.getByTestId("option-2").getByRole("button").first().click();
  const panel = page.getByTestId("move-purchases");
  await expect(panel).toContainText("ยังสั่งอยู่ 4 ใบ");
  expect(counted(a)).toBe("t");
  await expect(panel.getByLabel("ย้ายไป *").locator("option")).toHaveText(["เลือก", "ค่าแรงติดตั้ง", "ตู้อีกเจ้า", "นอกแผน"]);
  await panel.getByRole("button", { name: "ย้ายและบันทึก" }).click();
  await alert(page, "เลือกว่าจะย้าย");
  await panel.getByLabel("ย้ายไป *").selectOption({ label: "ตู้อีกเจ้า" });
  await panel.getByLabel(/เท่ากับกี่ กล่อง/).fill("2");
  await shot(page, "move");
  await panel.getByRole("button", { name: "ย้ายและบันทึก" }).click();
  await expect(page.getByTestId("option-2")).toContainText("ใช้อยู่");
  await expect(panel).toHaveCount(0);
  await page.goto(`/projects/${pid}?tab=purchasing`);
  await expect(page.getByTestId("plan-cost").filter({ hasText: "ตู้อีกเจ้า" })).toContainText("2 / 5 กล่อง");

  // removing it: outside the plan, with a reason
  await page.goto(`/projects/${pid}?tab=cost`);
  await page.getByRole("button", { name: "ตามต้นทุน" }).click();
  await page.getByRole("button", { name: "นำออก ตู้อีกเจ้า" }).click();
  await page.getByLabel(/เหตุผลที่นำต้นทุนนี้ออก/).fill("ไม่ใช้แล้ว");
  await page.getByRole("button", { name: "นำออก", exact: true }).click();
  await panel.getByLabel("ย้ายไป *").selectOption({ label: "นอกแผน" });
  await panel.getByLabel("เหตุผล *").fill("ของมาแล้ว");
  await panel.getByRole("button", { name: "ย้ายและบันทึก" }).click();
  await expect(page.getByTestId("cost-row").filter({ hasText: "ตู้อีกเจ้า" })).toHaveCount(0);
  await page.goto(`/projects/${pid}?tab=purchasing`);
  await expect(cards(page)).toContainText("฿400.00");
});

test("admin: a PO that already has a document uses its file once", async ({ page }) => {
  test.setTimeout(120_000);
  const { pid, supplier } = setup();
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=documents`);
  await page.getByLabel("ประเภทเอกสาร").selectOption("purchase_order");
  await expect(page.getByLabel("เกี่ยวกับใบเสนอราคาขาย")).toHaveCount(0);
  await page.locator("#doc-file").setInputFiles({ name: "po-supplier.pdf", mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.4 fake ${pid}`) });
  const doc = page.locator('[data-doc="po-supplier.pdf"]');
  await expect(doc).toContainText("ใบสั่งซื้อ (PO)");
  await expect(doc.getByRole("link", { name: /นำเข้า|อ่านข้อมูล/ })).toHaveCount(0);
  await expect(doc.getByRole("button", { name: "ผูกใบเสนอราคาขาย" })).toHaveCount(0);

  await page.goto(`/projects/${pid}/purchasing/new?cost=${costId(pid, "ตู้เหล็ก")}`);
  await page.getByLabel(/มีเอกสารแล้ว/).check();
  await page.getByLabel("Supplier *").selectOption({ label: supplier });
  await page.getByLabel("เลขที่ตามเอกสาร *").fill("EXT-001");
  await page.getByLabel("วันที่ตามเอกสาร *").fill("2026-12-15");
  await page.getByLabel(/ยอดรวมตามเอกสาร/).fill("1000");
  await page.getByLabel("ไฟล์เอกสาร").selectOption({ label: "po-supplier.pdf" });
  await expect(page.getByText("ยอดรวมไม่ตรงกับเอกสาร")).toBeVisible();
  await shot(page, "form-external");
  await page.getByRole("button", { name: "บันทึกร่างและตรวจ" }).click();
  await expect(page.getByTestId("po-issues")).toContainText("ไม่ตรงกับเอกสาร ฿1,000.00");
  await page.getByLabel("เหตุผลที่สั่งซื้อ *").fill("เอกสารปัดเศษ");
  await page.getByRole("button", { name: "ยืนยันสั่งซื้อ" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("EXT-001");
  await expect(page.getByRole("link", { name: "พิมพ์ / PDF" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /เปิดไฟล์/ })).toBeVisible();

  await page.goto(`/projects/${pid}?tab=documents`);
  await doc.getByRole("button", { name: "เก็บถาวร" }).click();
  await doc.getByLabel(/เหตุผลในการเก็บถาวร/).fill("x");
  await doc.getByRole("button", { name: "ยืนยันเก็บถาวร" }).click();
  await expect(doc.getByRole("alert")).toContainText("EXT-001");
});
