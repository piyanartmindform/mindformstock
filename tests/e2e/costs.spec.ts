// UI tests for Phase 3A-1 (cost mapping and estimated profit). LOCAL Supabase + invented data only.
// Each run makes its own project, quotation, supplier prices and product, so re-runs don't interfere.
import { expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, login, test } from "./helpers";
import { localChange, localRead } from "./localDb";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const ADMIN_ID = "e2e00000-0000-4000-8000-00000000000a";
const uid = () => crypto.randomUUID();
const asAdmin = `select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated"}', true);`;

type Setup = { pid: string; qid: string; product: string; supplier: string };
// project + confirmed quotation (3 lines, 9,500 discount) + one recorded supplier price in THB and one in USD + a product
function setup(): Setup {
  const s = { pid: uid(), product: uid(), supplier: uid() };
  const usd = uid();
  localChange(`${asAdmin}
    insert into projects_mf (id, customer_id, name, status) values ('${s.pid}', '${CUSTOMER_A}', 'งานต้นทุน E2E', 'in_progress');
    insert into products_mf (id, category_id, name, model, unit, current_stock, cost_thb) values ('${s.product}', 'e2e10000-0000-4000-8000-000000000001', 'ขาโต๊ะ E2E ${s.product.slice(0, 6)}', 'L1', 'ชุด', 5, 7400);
    select confirm_quotation((save_quotation_draft(null, '${s.pid}', 'งานหลัก', '{"doc_no":"QT-${s.pid.slice(0, 8)}","vat_mode":"exclusive","vat_rate":"7","discount_amount":"9500"}',
      '[{"item_code":"SF4.3-3FL","description":"ชุดตู้ A","unit":"ชุด","quantity":"1","unit_price":"100000","material_unit_price":"90000","labour_unit_price":"10000"},
        {"item_code":"SF4.4-3FL","description":"ชุดตู้ B","unit":"ชุด","quantity":"1","unit_price":"60000"},
        {"item_code":"C-01","description":"โต๊ะทำงาน","unit":"ตัว","quantity":"3","unit_price":"10000"}]')->>'id')::uuid);
    insert into supplier_quotes_mf (id, project_id, supplier_name, doc_no, vat_rate, status) values ('${s.supplier}', '${s.pid}', 'ซัพพลายเออร์ทดสอบ', 'SQ-1', 7, 'draft');
    select mf_supplier_quote_put_items('${s.supplier}', '[{"group_name":"SF4.3","description":"ตู้ W1050","unit":"ใบ","quantity":"2","unit_price":"10000"},{"group_name":"SF4.3","description":"ตู้ W1300","unit":"ใบ","quantity":"1","unit_price":"12000"},{"group_name":"SP4.4","description":"ตู้ W1000","unit":"ใบ","quantity":"4","unit_price":"9000"}]');
    select mf_supplier_quote_recalc('${s.supplier}');
    insert into supplier_quotes_mf (id, project_id, supplier_name, currency, vat_mode, vat_rate, status) values ('${usd}', '${s.pid}', 'Fake Overseas', 'USD', 'none', 0, 'draft');
    select mf_supplier_quote_put_items('${usd}', '[{"description":"Table top","unit":"pcs","quantity":"3","unit_price":"50"}]');
    select mf_supplier_quote_recalc('${usd}');
    update supplier_quotes_mf set status = 'recorded', recorded_at = now() where id in ('${s.supplier}', '${usd}')`);
  return { ...s, qid: localRead(`select id from quotations_mf where project_id = '${s.pid}'`) };
}
const total = (pid: string) => Number(localRead(`select coalesce(sum(amount_thb), 0) from project_costs_mf where project_id = '${pid}' and removed_at is null`));
const cards = (page: Page) => page.getByTestId("cost-cards");
const line = (page: Page, name: string) => page.getByTestId("sales-line").filter({ hasText: name });
const save = (page: Page) => page.getByRole("button", { name: /^บันทึกต้นทุน/ }).click();
const alert = (page: Page, t: string | RegExp) => expect(page.getByRole("alert").filter({ hasText: t })).toBeVisible();
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("staff: no cost tab, page or data", async ({ page }) => {
  const s = setup();
  await login(page, STAFF);
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(page.getByRole("link", { name: "ต้นทุนและกำไร" })).toHaveCount(0);
  await expect(page.getByTestId("cost-cards")).toHaveCount(0);
  await page.goto(`/projects/${s.pid}/costs/new`);
  await expect(page).toHaveURL(new RegExp(`/projects/${s.pid}$`));
});

test("admin: supplier, labour, stock and overhead costs -> profit; no double use; completeness", async ({ page }) => {
  test.setTimeout(180_000);
  const s = setup();
  await login(page, ADMIN);
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(cards(page)).toContainText("฿180,500.00"); // 190,000 - 9,500
  await expect(cards(page)).toContainText("0/3 รายการ");
  await noOverflow(page);

  // several supplier lines -> one sales line. The look-alike code is only a hint: nothing is ticked for the admin
  await page.getByRole("link", { name: "+ เพิ่มต้นทุน", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "เพิ่มต้นทุน" })).toBeVisible();
  await page.getByRole("checkbox", { name: /ตู้ W1050/ }).check();
  await page.getByRole("checkbox", { name: /ตู้ W1300/ }).check();
  const optA = page.getByTestId("line-option").filter({ hasText: "ชุดตู้ A" });
  await expect(optA).toContainText("รหัสใกล้เคียง");
  await expect(optA.getByRole("checkbox")).not.toBeChecked();
  await page.getByLabel(/^ค่านำเข้า/).selectOption("na");
  await save(page);
  await alert(page, "กรุณาเลือกรายการขาย");
  await optA.getByRole("checkbox").check();
  await save(page);
  await alert(page, "ตรวจการจับคู่ แล้วติ๊กยืนยัน");
  await page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/).check();
  await expect(page.getByTestId("preview-total")).toHaveText("฿32,000.00");
  await page.getByLabel(/จำนวนที่ใช้/).first().fill("1"); // any change asks for the confirmation again
  await expect(page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/)).not.toBeChecked();
  await page.getByLabel(/จำนวนที่ใช้/).first().fill("2");
  await expect(page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/)).toBeChecked(); // exactly what was confirmed
  await noOverflow(page);
  await save(page);
  await expect(page.getByText("✓ บันทึกต้นทุนแล้ว")).toBeVisible();
  expect(total(s.pid)).toBe(32000);

  // a supplier code that differs from the BOQ (SP4.4 / SF4.4): matched by hand; used lines are locked
  await page.getByRole("link", { name: /เพิ่มต้นทุนให้ SF4.4-3FL/ }).click();
  await expect(page.getByRole("checkbox", { name: /ตู้ W1050/ })).toBeDisabled();
  await page.getByRole("checkbox", { name: /ตู้ W1000/ }).check();
  await expect(page.getByTestId("line-option").filter({ hasText: "ชุดตู้ B" }).getByRole("checkbox")).toBeChecked(); // came from that line's own button
  await expect(page.getByText("รหัสใกล้เคียง", { exact: true })).toHaveCount(0);
  await page.getByLabel(/^ค่านำเข้า/).selectOption("na");
  await page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/).check();
  await save(page);
  await expect(page.getByText("✓ บันทึกต้นทุนแล้ว")).toBeVisible();
  expect(total(s.pid)).toBe(68000);

  // foreign currency
  await page.goto(`/projects/${s.pid}/costs/new?source=supplier`);
  await page.getByRole("checkbox", { name: /Table top/ }).check();
  await page.getByTestId("line-option").filter({ hasText: "โต๊ะทำงาน" }).getByRole("checkbox").check();
  await save(page);
  await alert(page, "อัตราแลกเปลี่ยน USD");
  await page.getByLabel("1 USD = กี่บาท *").fill("33.5");
  await page.getByLabel("อัตราของวันที่ *").fill("2026-12-22");
  await page.getByLabel(/^ค่านำเข้า/).selectOption("missing");
  await page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/).check();
  await expect(page.getByTestId("preview-total")).toHaveText("฿5,025.00");
  await save(page);
  await expect(page.getByTestId("cost-warnings")).toContainText("Table top — ยังไม่รวมค่านำเข้า");

  // stock: the stored cost is only a reference; VAT and import cost must be stated and confirmed
  await page.goto(`/projects/${s.pid}/costs/new?source=stock`);
  await page.getByLabel("สินค้า *").selectOption(s.product);
  await expect(page.getByTestId("stock-reference")).toContainText("฿7,400.00");
  await expect(page.getByLabel("ต้นทุนต่อหน่วย (บาท) *")).toHaveValue("");
  await page.getByRole("button", { name: "ใช้ราคานี้" }).click();
  await expect(page.getByLabel("ต้นทุนต่อหน่วย (บาท) *")).toHaveValue("7400");
  await page.getByLabel("ต้นทุนต่อหน่วย (บาท) *").fill("7490");
  await page.getByLabel("จำนวน *").fill("3");
  await page.getByTestId("line-option").filter({ hasText: "โต๊ะทำงาน" }).getByRole("checkbox").check();
  await save(page);
  await alert(page, "รวม VAT หรือไม่");
  await page.getByLabel("ราคานี้รวม VAT หรือไม่ *").selectOption("included");
  await save(page);
  await alert(page, "ค่านำเข้า");
  await page.getByLabel(/^ค่านำเข้า/).selectOption("included");
  await save(page);
  await alert(page, "ติ๊กยืนยัน");
  await page.getByLabel(/ยืนยันราคาทุน VAT และค่านำเข้า/).check();
  await expect(page.getByTestId("preview-total")).toHaveText("฿21,000.00"); // 3 x 7,490 / 1.07
  await noOverflow(page);
  await save(page);
  await expect(page.getByTestId("cost-warnings")).toContainText("มีทั้งของจากสต็อกและจาก Supplier");
  expect(localRead(`select cost_thb || '/' || current_stock from products_mf where id = '${s.product}'`)).toBe("7400.00/5"); // product untouched

  // labour over two lines (one cost, many sales lines), then overhead; a double click saves once
  await page.goto(`/projects/${s.pid}/costs/new?source=labour`);
  await page.getByLabel("รายละเอียด *").fill("ทีมติดตั้ง");
  await page.getByLabel("จำนวน *").fill("10");
  await page.getByLabel("ต้นทุนต่อหน่วย (บาท) *").fill("1000");
  await page.getByLabel("ราคานี้รวม VAT หรือไม่ *").selectOption("none");
  await page.getByTestId("line-option").filter({ hasText: "ชุดตู้ A" }).getByRole("checkbox").check();
  await page.getByTestId("line-option").filter({ hasText: "ชุดตู้ B" }).getByRole("checkbox").check();
  await expect(page.getByTestId("cost-preview")).toContainText("฿6,250.00"); // 100,000 : 60,000
  await expect(page.getByTestId("cost-preview")).toContainText("฿3,750.00");
  await page.getByRole("button", { name: /^บันทึกต้นทุน/ }).dblclick();
  await expect(page.getByText("✓ บันทึกต้นทุนแล้ว")).toBeVisible();
  await page.goto(`/projects/${s.pid}/costs/new?source=transport`);
  await page.getByLabel("รายละเอียด *").fill("รถ 6 ล้อ");
  await page.getByLabel("ต้นทุนต่อหน่วย (บาท) *").fill("5000");
  await page.getByLabel("ราคานี้รวม VAT หรือไม่ *").selectOption("none");
  await page.getByLabel("ส่วนกลางของโปรเจกต์").check();
  await save(page);
  await expect(page.getByText("ค่าใช้จ่ายส่วนกลางของโปรเจกต์")).toBeVisible();
  // 68,000 + 5,025 + 21,000 + 10,000 + 5,000 = 109,025
  expect(total(s.pid)).toBe(109025);
  await expect(cards(page)).toContainText("฿109,025.00");
  await expect(cards(page)).toContainText("฿71,475.00");
  await expect(page.getByTestId("incomplete")).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: `test-results/costs-${test.info().project.name}-main.png`, fullPage: true });

  // edit (state the import cost), complete every line -> no longer "incomplete"
  await page.getByRole("button", { name: "ตามต้นทุน" }).click();
  await noOverflow(page);
  await page.screenshot({ path: `test-results/costs-${test.info().project.name}-bycost.png`, fullPage: true });
  await page.getByRole("link", { name: "แก้ไข Table top" }).click();
  await expect(page.getByLabel("1 USD = กี่บาท *")).toHaveValue("33.5");
  await page.getByLabel(/^ค่านำเข้า/).selectOption("separate");
  await page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/).check();
  await page.screenshot({ path: `test-results/costs-${test.info().project.name}-form.png`, fullPage: true });
  await save(page);
  await expect(page.getByText("✓ บันทึกต้นทุนแล้ว")).toBeVisible();
  for (const n of ["ชุดตู้ A", "ชุดตู้ B", "โต๊ะทำงาน"]) {
    await line(page, n).getByRole("button", { name: /^ต้นทุนครบแล้ว/ }).click();
    await expect(line(page, n).getByRole("button", { name: "ยังไม่ครบ" })).toBeVisible();
  }
  await expect(cards(page)).toContainText("3/3 รายการ");
  // overhead was added too: it has its own confirmation
  await expect(page.getByTestId("incomplete")).toBeVisible();
  await page.getByTestId("central-pending").getByRole("button", { name: "ส่วนกลางครบแล้ว" }).click();
  await expect(page.getByTestId("central-pending")).toHaveCount(0);
  await expect(page.getByTestId("incomplete")).toHaveCount(0);

  // a supplier price in use can't be cancelled
  await page.goto(`/projects/${s.pid}/supplier-quotes/${s.supplier}`);
  await page.getByRole("button", { name: "ยกเลิกราคานี้" }).click();
  await page.getByLabel(/เหตุผล/).fill("ทดสอบ");
  await page.locator("form[aria-label='ยกเลิกราคา Supplier'] button[type=submit]").click();
  await alert(page, "มีต้นทุนของโปรเจกต์ใช้ราคานี้อยู่");

  // remove with a reason; the supplier line is free again
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await page.getByRole("button", { name: "ตามต้นทุน" }).click();
  await page.getByRole("button", { name: "นำออก ตู้ W1300" }).click();
  const row = page.getByTestId("cost-row").filter({ hasText: "ตู้ W1300" });
  await row.getByRole("button", { name: "นำออก", exact: true }).click();
  await alert(page, "กรุณาระบุเหตุผล");
  await row.getByLabel(/เหตุผลที่นำต้นทุนนี้ออก/).fill("ลูกค้าเปลี่ยนแบบ");
  await row.getByRole("button", { name: "นำออก", exact: true }).click();
  await expect(row).toHaveCount(0);
  expect(total(s.pid)).toBe(97025);
  // the line still has other costs, but "complete" was said about the old ones: ask again (Codex review)
  await page.getByRole("button", { name: "ตามรายการขาย" }).click();
  await expect(line(page, "ชุดตู้ A")).toContainText("รอทวน");
  await expect(line(page, "ชุดตู้ A")).toContainText("ต้นทุนเปลี่ยนหลังยืนยัน");
  await expect(line(page, "ชุดตู้ B")).toContainText("ต้นทุนครบแล้ว");
  await expect(cards(page)).toContainText("2/3 รายการ");
  await expect(page.getByTestId("incomplete")).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: `test-results/costs-${test.info().project.name}-recheck.png`, fullPage: true });
  // someone else changes a cost while this page is open: confirming from here is refused
  localChange(`${asAdmin} select save_project_costs('${s.pid}', '[{"source_type":"transport","description":"รถเพิ่ม","quantity":"1","unit_cost":"100","price_vat":"none"}]', 'central', '[]', gen_random_uuid())`);
  await line(page, "ชุดตู้ A").getByRole("button", { name: /^ต้นทุนครบแล้ว/ }).click();
  await alert(page, "ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่");
  await page.reload();
  await expect(page.getByTestId("central-pending")).toBeVisible();
  await line(page, "ชุดตู้ A").getByRole("button", { name: /^ต้นทุนครบแล้ว/ }).click();
  await expect(cards(page)).toContainText("3/3 รายการ");
  await page.goto(`/projects/${s.pid}/costs/new?source=supplier`);
  await expect(page.getByRole("checkbox", { name: /ตู้ W1300/ })).toBeEnabled();
});

test("admin: a new quotation revision keeps costs on their lines, asks for a re-check, and shows leftovers", async ({ page }) => {
  test.setTimeout(120_000);
  const s = setup();
  localChange(`${asAdmin}
    select save_project_costs('${s.pid}', '[{"source_type":"labour","description":"งาน A","quantity":"1","unit_cost":"1000","price_vat":"none"}]', 'equal', (select jsonb_agg(jsonb_build_object('line_id', line_id)) from quotation_items_mf where quotation_id = '${s.qid}' and line_no = 1), gen_random_uuid());
    select save_project_costs('${s.pid}', '[{"source_type":"other","description":"ของ C","quantity":"1","unit_cost":"500","price_vat":"none"}]', 'equal', (select jsonb_agg(jsonb_build_object('line_id', line_id)) from quotation_items_mf where quotation_id = '${s.qid}' and line_no = 3), gen_random_uuid());
    select set_cost_line_check('${s.pid}', line_id, '${s.qid}', mf_cost_revision('${s.pid}'), true, null) from quotation_items_mf where quotation_id = '${s.qid}' and line_no in (1, 3)`);
  await login(page, ADMIN);
  await page.goto(`/projects/${s.pid}/quotes/${s.qid}`);
  await page.getByRole("button", { name: "สร้างฉบับแก้ไข" }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await page.locator("#item-0-qty").fill("2");
  await page.getByRole("button", { name: "ลบรายการที่ 3" }).click();
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page).toHaveURL(/\?saved=1/);
  await page.getByRole("button", { name: "ลูกค้ายืนยันฉบับนี้" }).click();
  await page.getByRole("region", { name: "ยืนยันใบเสนอราคา" }).getByRole("button", { name: "ยืนยัน", exact: true }).click();
  await expect(page.getByText("บันทึกว่าลูกค้ายืนยันฉบับนี้แล้ว")).toBeVisible();

  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(line(page, "ชุดตู้ A")).toContainText("รอทวน");
  await expect(line(page, "ชุดตู้ A")).toContainText("จำนวน 1 → 2");
  await expect(line(page, "ชุดตู้ B")).toContainText("ยังไม่มีต้นทุน");
  await expect(page.getByText("ต้นทุนค้างจากรายการขายที่ถูกตัดออก (ยังนับรวม)")).toBeVisible();
  await expect(cards(page)).toContainText("฿1,500.00"); // the leftover still counts
  await noOverflow(page);
  // move the leftover to a current line
  await page.getByTestId("cost-warnings").getByRole("link", { name: "เปิดต้นทุน" }).click();
  await expect(page.getByTestId("line-option").filter({ hasText: "ถูกตัดออกจากฉบับปัจจุบัน" }).getByRole("checkbox")).toBeChecked();
  await page.getByTestId("line-option").filter({ hasText: "ถูกตัดออกจากฉบับปัจจุบัน" }).getByRole("checkbox").uncheck();
  await page.getByTestId("line-option").filter({ hasText: "ชุดตู้ B" }).getByRole("checkbox").check();
  await save(page);
  await expect(page.getByText("✓ บันทึกต้นทุนแล้ว")).toBeVisible();
  await expect(page.getByText("ต้นทุนค้างจากรายการขายที่ถูกตัดออก")).toHaveCount(0);
  await line(page, "ชุดตู้ A").getByRole("button", { name: /^ต้นทุนครบแล้ว/ }).click();
  await expect(line(page, "ชุดตู้ A")).toContainText("ต้นทุนครบแล้ว");
  // a line that really has no cost needs a reason
  localChange(`${asAdmin} select remove_project_cost(id, 'ทดสอบ') from project_costs_mf where project_id = '${s.pid}' and description = 'ของ C'`);
  await page.reload();
  await line(page, "ชุดตู้ B").getByRole("button", { name: /^ไม่มีต้นทุน/ }).click();
  await line(page, "ชุดตู้ B").getByLabel(/เพราะอะไร/).fill("ของแถม");
  await line(page, "ชุดตู้ B").getByRole("button", { name: "ยืนยันว่าไม่มีต้นทุน" }).click();
  await expect(line(page, "ชุดตู้ B")).toContainText("ไม่มีต้นทุน: ของแถม");
  await expect(cards(page)).toContainText("2/2 รายการ");
});

test("admin: no confirmed quotation -> clear empty state, no profit figure", async ({ page }) => {
  await login(page, ADMIN);
  const pid = uid();
  localChange(`insert into projects_mf (id, customer_id, name, status) values ('${pid}', '${CUSTOMER_A}', 'งานต้นทุนว่าง E2E', 'preparing')`);
  await page.goto(`/projects/${pid}?tab=cost`);
  await expect(page.getByText("ยังไม่มีใบเสนอราคาที่ลูกค้ายืนยัน จึงยังจับคู่")).toBeVisible();
  await expect(cards(page)).toContainText("รอใบเสนอราคาที่ยืนยัน");
  await page.goto(`/projects/${pid}/costs/new`);
  await expect(page.getByText("ยังไม่มีราคา Supplier ที่ตรวจและบันทึกแล้ว")).toBeVisible();
  await noOverflow(page);
});
