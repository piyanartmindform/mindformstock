// UI tests for Phase 3A-3 (confirming the cost budget). LOCAL Supabase + invented data only.
// Each test makes its own project, so re-runs don't interfere.
import { expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, login, test } from "./helpers";
import { localChange, localRead } from "./localDb";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const ADMIN_ID = "e2e00000-0000-4000-8000-00000000000a";
const uid = () => crypto.randomUUID();
const asAdmin = `select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated"}', true);`;
const labour = (pid: string, name: string, cost: number, line: number) => `
  select save_project_costs('${pid}', '[{"source_type":"labour","description":"${name}","quantity":"1","unit_cost":"${cost}","price_vat":"none"}]', 'value',
    (select jsonb_agg(jsonb_build_object('line_id', i.line_id)) from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id where q.project_id = '${pid}' and q.status = 'confirmed' and i.line_no = ${line}), gen_random_uuid());`;
const checkAll = (pid: string) => `
  select set_cost_line_check('${pid}', i.line_id, q.id, mf_cost_revision('${pid}'), true, null) from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id where q.project_id = '${pid}' and q.status = 'confirmed';`;

// project + confirmed quotation (cabinet 100,000 and desks 3 x 10,000) + labour 50,000 and 9,000
function setup(complete = true) {
  const pid = uid();
  localChange(`${asAdmin}
    insert into projects_mf (id, customer_id, name, status) values ('${pid}', '${CUSTOMER_A}', 'งานงบต้นทุน E2E', 'in_progress');
    select confirm_quotation((save_quotation_draft(null, '${pid}', 'งานหลัก', '{"doc_no":"QT-${pid.slice(0, 8)}","vat_mode":"none","discount_amount":"0"}',
      '[{"item_code":"CB-1","description":"ชุดตู้ A","unit":"ชุด","quantity":"1","unit_price":"100000"},{"item_code":"DK-1","description":"โต๊ะทำงาน","unit":"ตัว","quantity":"3","unit_price":"10000"}]')->>'id')::uuid);
    ${labour(pid, "ผลิตตู้", 50000, 1)} ${labour(pid, "ประกอบโต๊ะ", 9000, 2)} ${complete ? checkAll(pid) : ""}`);
  return pid;
}
const box = (page: Page) => page.getByTestId("budget-box");
const alert = (page: Page, t: string | RegExp) => expect(page.getByRole("alert").filter({ hasText: t })).toBeVisible();
const budgets = (pid: string) => localRead(`select count(*) from project_cost_budgets_mf where project_id = '${pid}'`);
async function shot(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/budget-${test.info().project.name}-${name}.png`, fullPage: true });
}

test("staff: budget pages are not reachable", async ({ page }) => {
  const pid = setup();
  await login(page, STAFF);
  for (const path of ["costs/budget/new", `costs/budget/${uid()}`]) {
    await page.goto(`/projects/${pid}/${path}`);
    await expect(page).toHaveURL(new RegExp(`/projects/${pid}$`));
  }
  await expect(page.getByText("งบต้นทุน", { exact: true })).toHaveCount(0);
});

test("admin: incomplete costs can't be confirmed, and the box says what is missing", async ({ page }) => {
  const pid = setup(false);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=cost`);
  await expect(box(page)).toContainText("ยังยืนยันไม่ได้");
  await expect(page.getByTestId("budget-missing")).toContainText("ยังไม่ยืนยันว่าต้นทุนครบ 2 รายการขาย");
  await expect(box(page).getByRole("link")).toHaveCount(0);
  await shot(page, "missing");
  await page.goto(`/projects/${pid}/costs/budget/new`);
  await expect(page.getByText("ต้นทุนยังไม่ครบ จึงยังยืนยันงบไม่ได้")).toBeVisible();
  await expect(page.getByRole("button", { name: /ยืนยันงบ/ })).toHaveCount(0);
});

test("admin: confirm, change a cost, see the difference, confirm version 2 with a reason", async ({ page }) => {
  test.setTimeout(120_000);
  const pid = setup();
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=cost`);
  await expect(box(page)).toContainText("พร้อมยืนยัน");
  await box(page).getByRole("link", { name: "ตรวจและยืนยันงบ" }).click();
  await expect(page.getByTestId("budget-cards")).toContainText("฿130,000.00");
  await expect(page.getByTestId("budget-cards")).toContainText("฿59,000.00");
  await expect(page.getByTestId("budget-cards")).toContainText("฿71,000.00");
  await expect(page.getByTestId("budget-lines")).toContainText("ผลิตตู้");
  await shot(page, "review");
  await page.getByRole("button", { name: "ยืนยันงบต้นทุนฉบับ 1" }).click();
  await expect(page.getByRole("status")).toContainText("ยืนยันงบต้นทุนฉบับ 1 แล้ว");
  await expect(page.getByTestId("budget-same")).toBeVisible();
  await expect(page.getByRole("button", { name: /แก้|ลบ/ })).toHaveCount(0);
  await page.getByRole("link", { name: /กลับไปที่ต้นทุน/ }).click();
  await expect(box(page)).toContainText("ตรงกับงบ");

  // costs stay editable
  localChange(`${asAdmin} ${labour(pid, "งานสีเพิ่ม", 1500, 1)}`);
  await page.reload();
  await expect(box(page)).toContainText("ต้นทุนเปลี่ยนจากงบ");
  await expect(box(page)).toContainText("+฿1,500.00");
  await expect(page.getByTestId("budget-missing")).toContainText("ส่วนต่างอาจเปลี่ยนอีก");
  await expect(box(page).getByRole("link", { name: "ยืนยันงบฉบับใหม่" })).toHaveCount(0);
  await shot(page, "changed");
  localChange(`${asAdmin} ${checkAll(pid)}`);
  await page.reload();
  await box(page).getByRole("link", { name: "ยืนยันงบฉบับใหม่" }).click();
  await expect(page.getByTestId("budget-change")).toHaveCount(1);
  await expect(page.getByTestId("budget-change")).toContainText("งานสีเพิ่ม");
  await page.getByRole("button", { name: "ยืนยันงบต้นทุนฉบับ 2" }).click();
  await alert(page, "เหตุผลที่ยืนยันงบฉบับใหม่");
  await page.getByLabel(/เหตุผลที่ยืนยันงบฉบับใหม่/).fill("ลูกค้าขอเพิ่มงานสี");
  await page.getByRole("button", { name: "ยืนยันงบต้นทุนฉบับ 2" }).click();
  await expect(page.getByRole("status")).toContainText("ฉบับ 2");
  await expect(page.getByText("ลูกค้าขอเพิ่มงานสี")).toBeVisible();

  // version 1 is still there, unchanged
  await expect(page.getByTestId("budget-versions").getByRole("link")).toHaveCount(2);
  await page.getByTestId("budget-versions").getByRole("link", { name: /ฉบับ 1/ }).click();
  await expect(page.getByRole("heading", { name: "งบต้นทุนฉบับ 1" })).toBeVisible();
  await expect(page.getByTestId("budget-cards")).toContainText("฿59,000.00");
  await expect(page.getByTestId("budget-diff")).toContainText("+฿1,500.00");
  await shot(page, "version1");
  expect(budgets(pid)).toBe("2");
});

test("admin: an outdated page is refused; the text stays and the new data loads", async ({ page }) => {
  const pid = setup();
  localChange(`${asAdmin} update quotation_items_mf set labour_unit_price = 1000, material_unit_price = unit_price - 1000 where quotation_id in (select id from quotations_mf where project_id = '${pid}')`);
  localChange(`${asAdmin} update project_costs_mf set source_type = 'transport' where project_id = '${pid}'`); // no labour cost: a warning
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}/costs/budget/new`);
  const button = page.getByRole("button", { name: "ยืนยันงบต้นทุนฉบับ 1" });
  await expect(page.getByTestId("budget-warnings")).toBeVisible();
  await button.click();
  await alert(page, "ติ๊กยืนยัน");
  await page.getByRole("checkbox").check();
  await button.click();
  await alert(page, "กรุณาระบุหมายเหตุ");
  await page.getByLabel(/^หมายเหตุ/).fill("ใช้ช่างประจำ");
  // only a note of a cost changes: no amount, but it is part of what gets confirmed
  localChange(`${asAdmin} update project_costs_mf set note = 'แก้โดยคนอื่น' where project_id = '${pid}'`);
  await button.click();
  await alert(page, "ข้อมูลเปลี่ยนไประหว่างที่เปิดหน้าอยู่");
  await shot(page, "outdated");
  expect(budgets(pid)).toBe("0");
  await page.getByRole("button", { name: "โหลดข้อมูลล่าสุด" }).click();
  await expect(page.getByRole("checkbox")).not.toBeChecked(); // new data: look at the warnings again
  await expect(page.getByLabel(/^หมายเหตุ/)).toHaveValue("ใช้ช่างประจำ");
  await page.getByRole("checkbox").check();
  await button.click();
  await expect(page.getByRole("status")).toContainText("ฉบับ 1");
  await expect(page.getByText("เรื่องที่รับทราบตอนยืนยัน")).toBeVisible();
  expect(budgets(pid)).toBe("1");
});

test("admin: a cost on a replaced supplier price needs its own reason", async ({ page }) => {
  const pid = setup();
  const [old, next] = [uid(), uid()];
  const quote = (id: string, doc: string, price: number, supersedes: string | null) => `
    insert into supplier_quotes_mf (id, project_id, supplier_name, doc_no, vat_mode, vat_rate, status) values ('${id}', '${pid}', 'ซัพพลายเออร์ ค', '${doc}', 'none', 0, 'draft');
    select mf_supplier_quote_put_items('${id}', '[{"description":"บานตู้","unit":"ใบ","quantity":"1","unit_price":"${price}"}]');
    select mf_supplier_quote_recalc('${id}');
    ${supersedes ? `update supplier_quotes_mf set status = 'superseded' where id = '${supersedes}';` : ""}
    update supplier_quotes_mf set status = 'recorded', recorded_at = now()${supersedes ? `, supersedes_id = '${supersedes}'` : ""} where id = '${id}';`;
  localChange(`${asAdmin} ${quote(old, "SC-1", 700, null)}
    select save_project_costs('${pid}', (select jsonb_agg(jsonb_build_object('source_type','supplier','supplier_quote_item_id',id,'quantity','1','import_cost','na','confirmed',true)) from supplier_quote_items_mf where supplier_quote_id = '${old}'),
      'value', (select jsonb_agg(jsonb_build_object('line_id', i.line_id)) from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id where q.project_id = '${pid}' and i.line_no = 1), gen_random_uuid());`);
  localChange(`${asAdmin} ${quote(next, "SC-2", 800, old)} ${checkAll(pid)}`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}/costs/budget/new`);
  const button = page.getByRole("button", { name: "ยืนยันงบต้นทุนฉบับ 1" });
  await button.click();
  await alert(page, "ทุกรายการที่ยังใช้ราคา Supplier ฉบับเก่า");
  await shot(page, "keep-reason");
  await page.getByLabel(/^เหตุผลที่ใช้ราคาเดิมของ บานตู้/).fill("ยืนราคาเดิมให้งานนี้");
  await button.click();
  await expect(page.getByRole("status")).toContainText("ฉบับ 1");
  await expect(page.getByTestId("budget-lines")).toContainText("ใช้ราคาฉบับเก่า: ยืนราคาเดิมให้งานนี้");
  await shot(page, "budget");
});

test("admin: the same amounts on a new revision, with other terms: shown as changed and can be confirmed again", async ({ page }) => {
  test.setTimeout(90_000);
  const pid = setup();
  const confirmBudget = (note: string) => localChange(`${asAdmin} select confirm_project_budget('${pid}', get_budget_preview('${pid}')->>'token', ${note}, '{}', gen_random_uuid());`);
  confirmBudget("null");
  localChange(`${asAdmin} select confirm_quotation((create_quotation_revision((select id from quotations_mf where project_id = '${pid}' and status = 'confirmed'))->>'id')::uuid);`);
  localChange(`${asAdmin} update project_costs_mf set import_cost = 'included' where project_id = '${pid}' and description = 'ผลิตตู้';`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=cost`);
  await expect(box(page)).toContainText("ข้อมูลเปลี่ยนจากงบ");
  await expect(box(page)).not.toContainText("ตรงกับงบ");
  await box(page).getByRole("link", { name: "ยืนยันงบฉบับใหม่" }).click();
  await expect(page.getByTestId("budget-other")).toContainText("Rev.0 →");
  await expect(page.getByTestId("budget-change")).toHaveCount(1);
  await expect(page.getByTestId("budget-change")).toContainText("ค่านำเข้า: ไม่ใช่สินค้านำเข้า → รวมค่านำเข้าแล้ว");
  await expect(page.getByTestId("budget-change")).toContainText("฿50,000.00 (เท่าเดิม)");
  await shot(page, "same-amounts");
  await page.getByLabel(/เหตุผลที่ยืนยันงบฉบับใหม่/).fill("ใบเสนอราคาฉบับใหม่ ยอดเดิม");
  await page.getByRole("button", { name: "ยืนยันงบต้นทุนฉบับ 2" }).click();
  await expect(page.getByRole("status")).toContainText("ฉบับ 2");
  await expect(page.getByTestId("budget-same")).toBeVisible();
  expect(budgets(pid)).toBe("2");
});

test("admin: today's costs incomplete without any difference: a warning, never 'matches the budget'", async ({ page }) => {
  const pid = setup();
  localChange(`${asAdmin} select confirm_project_budget('${pid}', get_budget_preview('${pid}')->>'token', null, '{}', gen_random_uuid());`);
  const bid = localRead(`select id from project_cost_budgets_mf where project_id = '${pid}'`);
  localChange(`${asAdmin} select set_cost_line_check('${pid}', i.line_id, q.id, mf_cost_revision('${pid}'), false, null) from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id where q.project_id = '${pid}' and i.line_no = 1;`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=cost`);
  await expect(box(page)).toContainText("ต้นทุนปัจจุบันยังไม่ครบ");
  await expect(box(page).getByText("ตรงกับงบ", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("budget-missing")).toContainText("ยังไม่ยืนยันว่าต้นทุนครบ 1 รายการขาย");
  await expect(box(page).getByRole("link", { name: "ยืนยันงบฉบับใหม่" })).toHaveCount(0);
  await shot(page, "same-but-incomplete");
  await page.goto(`/projects/${pid}/costs/budget/${bid}`);
  await expect(page.getByTestId("budget-incomplete")).toBeVisible();
  await expect(page.getByTestId("budget-same")).toHaveCount(0);
  await shot(page, "budget-incomplete");
});

test("admin: no confirmed quotation any more: today's value and profit are unknown, not zero or a loss", async ({ page }) => {
  const pid = setup();
  localChange(`${asAdmin} select confirm_project_budget('${pid}', get_budget_preview('${pid}')->>'token', null, '{}', gen_random_uuid());`);
  const bid = localRead(`select id from project_cost_budgets_mf where project_id = '${pid}'`);
  localChange(`${asAdmin} select void_quotation((select id from quotations_mf where project_id = '${pid}' and status = 'confirmed'), 'ทดสอบ');`);
  await login(page, ADMIN);
  await page.goto(`/projects/${pid}?tab=cost`);
  await expect(page.getByTestId("budget-missing")).toContainText("ไม่มีใบเสนอราคาที่ยืนยันแล้ว");
  await page.goto(`/projects/${pid}/costs/budget/${bid}`);
  const total = (name: string) => page.getByTestId("budget-diff").locator("dl > div").filter({ has: page.getByText(name, { exact: true }) }).locator("dd");
  await expect(total("มูลค่างาน")).toHaveText(["฿130,000.00 → —", "—"]);
  await expect(total("ต้นทุน")).toHaveText(["฿59,000.00 → ฿59,000.00", "฿0.00"]);
  await expect(total("กำไร")).toHaveText(["฿71,000.00 → —", "—"]);
  await expect(page.getByTestId("budget-cards")).toContainText("฿71,000.00"); // the budget itself stays
  await shot(page, "no-quotation");
});
