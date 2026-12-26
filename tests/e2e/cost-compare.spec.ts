// UI tests for Phase 3A-2 (price comparison, replacing a supplier price, effect of a sales revision).
// LOCAL Supabase + invented data only. Each run makes its own project, so re-runs don't interfere.
import { expect, type Page } from "@playwright/test";
import { ADMIN, STAFF, login, test } from "./helpers";
import { localChange, localRead } from "./localDb";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const ADMIN_ID = "e2e00000-0000-4000-8000-00000000000a";
const uid = () => crypto.randomUUID();
const asAdmin = `select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated"}', true);`;

// project + confirmed quotation (cabinet 100,000 and desks 3 x 10,000) + prices of two suppliers for the cabinet
function setup() {
  const s = { pid: uid(), old: uid(), rival: uid() };
  const supplier = (id: string, name: string, doc: string, items: string) => `
    insert into supplier_quotes_mf (id, project_id, supplier_name, doc_no, vat_mode, vat_rate, status) values ('${id}', '${s.pid}', '${name}', '${doc}', 'none', 0, 'draft');
    select mf_supplier_quote_put_items('${id}', '${items}');
    select mf_supplier_quote_recalc('${id}');
    update supplier_quotes_mf set status = 'recorded', recorded_at = now() where id = '${id}';`;
  localChange(`${asAdmin}
    insert into projects_mf (id, customer_id, name, status) values ('${s.pid}', '${CUSTOMER_A}', 'งานเทียบราคา E2E', 'in_progress');
    select confirm_quotation((save_quotation_draft(null, '${s.pid}', 'งานหลัก', '{"doc_no":"QT-${s.pid.slice(0, 8)}","vat_mode":"none","discount_amount":"0"}',
      '[{"item_code":"CB-1","description":"ชุดตู้ A","unit":"ชุด","quantity":"1","unit_price":"100000"},{"item_code":"DK-1","description":"โต๊ะทำงาน","unit":"ตัว","quantity":"3","unit_price":"10000"}]')->>'id')::uuid);
    ${supplier(s.old, "ซัพพลายเออร์ ก", "SQ-1", '[{"description":"ตู้ W1050","unit":"ใบ","quantity":"2","unit_price":"10000"},{"description":"ตู้ W1300","unit":"ใบ","quantity":"1","unit_price":"12000"}]')}
    ${supplier(s.rival, "ซัพพลายเออร์ ข", "RV-9", '[{"description":"ตู้ทั้งชุด","unit":"ชุด","quantity":"1","unit_price":"30000"}]')}`);
  return { ...s, qid: localRead(`select id from quotations_mf where project_id = '${s.pid}'`) };
}
const useOldPrice = (s: { pid: string; old: string; qid: string }) =>
  localChange(`${asAdmin} select save_project_costs('${s.pid}', (select jsonb_agg(jsonb_build_object('source_type','supplier','supplier_quote_item_id',id,'quantity',quantity::text,'import_cost','na','confirmed',true)) from supplier_quote_items_mf where supplier_quote_id = '${s.old}'),
    'value', (select jsonb_agg(jsonb_build_object('line_id', line_id)) from quotation_items_mf where quotation_id = '${s.qid}' and line_no = 1), gen_random_uuid());
    select set_cost_line_check('${s.pid}', line_id, '${s.qid}', mf_cost_revision('${s.pid}'), true, null) from quotation_items_mf where quotation_id = '${s.qid}' and line_no = 1`);
const cards = (page: Page) => page.getByTestId("cost-cards");
const line = (page: Page, name: string) => page.getByTestId("sales-line").filter({ hasText: name });
const alert = (page: Page, t: string | RegExp) => expect(page.getByRole("alert").filter({ hasText: t })).toBeVisible();
async function shot(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/compare-${test.info().project.name}-${name}.png`, fullPage: true });
}

test("staff: comparison and replacement pages are not reachable", async ({ page }) => {
  const s = setup();
  await login(page, STAFF);
  for (const path of [`costs/compare/new`, `costs/compare/${uid()}`, `costs/compare/${uid()}/edit`, `supplier-quotes/${s.old}/replace`]) {
    await page.goto(`/projects/${s.pid}/${path}`);
    await expect(page).toHaveURL(new RegExp(`/projects/${s.pid}$`));
  }
});

test("admin: compare two suppliers; only the chosen price counts", async ({ page }) => {
  test.setTimeout(180_000);
  const s = setup();
  await login(page, ADMIN);
  // before the first cost the whole value must not be shown as profit
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(cards(page)).toContainText("แสดงเมื่อมีต้นทุนรายการแรก");
  await expect(page.getByTestId("incomplete")).toHaveCount(0);
  await shot(page, "nocost");
  useOldPrice(s);
  await page.reload();
  await expect(cards(page)).toContainText("฿98,000.00"); // 130,000 - 32,000

  // the two costs of supplier A become option 1
  await page.getByRole("link", { name: "เทียบราคา", exact: true }).click();
  await page.getByRole("button", { name: "บันทึกชุดเทียบราคา" }).click();
  await alert(page, "กรุณาตั้งชื่อ");
  await page.getByLabel("ชื่อชุด *").fill("ตู้ชุด A");
  await page.getByRole("button", { name: "บันทึกชุดเทียบราคา" }).click();
  await alert(page, "กรุณาเลือกต้นทุนอย่างน้อย 1 รายการ");
  await page.getByLabel(/^ทางของ ตู้ W1050/).selectOption("1");
  await page.getByLabel(/^ทางของ ตู้ W1300/).selectOption("1");
  await expect(page.getByTestId("set-total")).toHaveText("฿32,000.00");
  await shot(page, "set-form");
  await page.getByRole("button", { name: "บันทึกชุดเทียบราคา" }).click();
  await expect(page.getByTestId("option-1")).toContainText("ใช้อยู่");

  // supplier B as option 2: starts with the same sales line, saved without being counted
  await page.getByRole("link", { name: /เพิ่มราคาอีกเจ้า/ }).click();
  await expect(page.getByRole("heading", { name: "เพิ่มทาง 2 · ตู้ชุด A" })).toBeVisible();
  await expect(page.getByTestId("line-option").filter({ hasText: "ชุดตู้ A" }).getByRole("checkbox")).toBeChecked();
  await page.getByRole("checkbox", { name: /ตู้ทั้งชุด/ }).check();
  await page.getByLabel(/^ค่านำเข้า/).selectOption("na");
  await page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/).check();
  await expect(page.getByTestId("not-counted")).toBeVisible();
  await shot(page, "option-form");
  await page.getByRole("button", { name: /^บันทึกต้นทุน/ }).click();
  const two = page.getByTestId("option-2");
  await expect(two).toContainText("ต่ำสุดในชุด");
  await expect(two.getByTestId("option-profit")).toHaveText("฿100,000.00");
  await expect(page.getByTestId("option-1").getByTestId("option-profit")).toHaveText("฿98,000.00");
  await shot(page, "options");
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(cards(page)).toContainText("฿32,000.00");
  await expect(line(page, "ชุดตู้ A")).toContainText("ต้นทุนครบแล้ว"); // an option not chosen reopens nothing
  await page.getByRole("button", { name: "ตามต้นทุน" }).click();
  await expect(page.getByTestId("cost-row").filter({ hasText: "ตู้ทั้งชุด" })).toContainText("ไม่นับในต้นทุนรวม");
  await shot(page, "bycost");

  // switch
  await page.getByTestId("cost-sets").getByRole("link").click();
  await two.getByRole("button", { name: "เลือกทาง 2" }).click();
  await expect(two).toContainText("ใช้อยู่");
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(cards(page)).toContainText("฿30,000.00");
  await expect(line(page, "ชุดตู้ A")).toContainText("รอทวน");

  // undecided: not counted, and said clearly
  await page.getByTestId("cost-sets").getByRole("link").click();
  await page.getByRole("link", { name: "แก้ไขชุด" }).click();
  await page.getByLabel("ตอนนี้ใช้ทางไหน").selectOption("");
  await page.getByRole("button", { name: "บันทึกชุดเทียบราคา" }).click();
  await expect(page.getByText("ยังไม่ได้เลือกราคา — ชุดนี้ยังไม่รวมในต้นทุน", { exact: false })).toBeVisible();
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(line(page, "ชุดตู้ A")).toContainText("รอเลือกราคา");
  await expect(line(page, "ชุดตู้ A").getByRole("button", { name: /ครบแล้ว|ไม่มีต้นทุน/ })).toHaveCount(0);
  await expect(page.getByTestId("cost-warnings")).toContainText("ตู้ชุด A — ยังไม่ได้เลือกว่าจะใช้ราคาไหน");
  await expect(cards(page)).toContainText("แสดงเมื่อเลือกราคาแล้ว");
  await shot(page, "undecided");

  // someone else chooses while this page is open
  await page.getByTestId("cost-warnings").getByRole("link", { name: "เลือกราคา" }).click();
  await expect(two).toBeVisible();
  localChange(`${asAdmin} select choose_cost_option(id, mf_cost_revision('${s.pid}'), 1) from project_cost_sets_mf where project_id = '${s.pid}'`);
  await two.getByRole("button", { name: "เลือกทาง 2" }).click();
  await alert(page, "เปลี่ยนไประหว่างที่เปิดหน้าอยู่");
  expect(localRead(`select chosen_option from project_cost_sets_mf where project_id = '${s.pid}'`)).toBe("1");
});

test("admin: a supplier's new price replaces the old one, costs move after checking", async ({ page }) => {
  test.setTimeout(180_000);
  const s = setup();
  useOldPrice(s);
  await login(page, ADMIN);
  await page.goto(`/projects/${s.pid}?tab=documents`);
  await page.getByLabel("ประเภทเอกสาร").selectOption("supplier_quote");
  await page.locator("#doc-file").setInputFiles({
    name: "new-price.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Description,Qty,Unit,Unit Price,Amount\nตู้ W1300,1,ใบ,13000,13000\nตู้ W1050,3,ใบ,9000,27000\nชั้นเสริม,1,ใบ,500,500\n,,,Grand Total,40500\n"),
  });
  await page.locator('li[data-doc="new-price.csv"]').getByRole("link", { name: "นำเข้าเป็นราคา Supplier" }).click();
  await page.locator("#imp-replaces").selectOption(s.old);
  await expect(page.getByLabel("ชื่อ Supplier *")).toHaveValue("ซัพพลายเออร์ ก");
  await expect(page.getByLabel("ชื่อ Supplier *")).toBeDisabled();
  await page.getByLabel("เลขที่เอกสารของ Supplier").fill("SQ-1"); // same number, new version
  await shot(page, "import");
  await page.getByRole("button", { name: /^บันทึกราคา Supplier \(ฉบับร่าง\) 3 รายการ/ }).click();
  await expect(page).toHaveURL(/\?imported=1$/);
  await expect(page.getByTestId("replacement")).toContainText("ฉบับเดิมยังใช้อยู่จนกว่าจะกดแทนที่");
  await expect(page.getByRole("button", { name: "ตรวจแล้ว บันทึกราคา" })).toHaveCount(0);
  await shot(page, "draft");

  await page.getByRole("link", { name: "ตรวจและแทนที่ฉบับเดิม" }).click();
  const w1050 = page.getByTestId("replace-row").filter({ hasText: "ใช้ 2 จาก 2" });
  await expect(w1050.getByRole("combobox")).toContainText("ตู้ W1050");
  await expect(w1050).toContainText("จำนวนในใบเปลี่ยน 2 → 3"); // said, not changed for the admin
  await expect(w1050.getByRole("textbox")).toHaveValue("2");
  await expect(page.getByTestId("unused")).toContainText("ชั้นเสริม");
  await page.getByRole("button", { name: "แทนที่ราคาเดิม" }).click();
  await alert(page, "ติ๊กยืนยันก่อนแทนที่");
  await w1050.getByRole("textbox").fill("4");
  await page.getByRole("button", { name: "แทนที่ราคาเดิม" }).click();
  await alert(page, "ไม่เกิน 3");
  await w1050.getByRole("textbox").fill("3");
  await expect(page.getByTestId("replace-summary")).toContainText("฿40,000.00"); // 13,000 + 27,000
  await page.getByLabel(/ตรวจการจับคู่แล้ว/).check();
  await shot(page, "replace");
  await page.getByRole("button", { name: "แทนที่ราคาเดิม" }).click();
  await expect(page.getByText("✓ แทนที่ราคาเดิมแล้ว", { exact: false })).toBeVisible();
  expect(localRead(`select string_agg(status, ',' order by status) from supplier_quotes_mf where project_id = '${s.pid}' and supplier_name = 'ซัพพลายเออร์ ก'`)).toBe("recorded,superseded");

  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(cards(page)).toContainText("฿40,000.00");
  await expect(line(page, "ชุดตู้ A")).toContainText("รอทวน");
  await page.goto(`/projects/${s.pid}/supplier-quotes/${s.old}`);
  await expect(page.getByText("ถูกแทนที่แล้ว").first()).toBeVisible();
  await expect(page.getByTestId("replacement")).toContainText("ถูกแทนที่ด้วย");
  await expect(page.getByRole("button", { name: "ยกเลิกราคานี้" })).toHaveCount(0);
  await shot(page, "old");
  await page.goto(`/projects/${s.pid}?tab=supplier`);
  await shot(page, "list");
});

test("admin: an outdated screen can't add, edit or remove costs (Codex review)", async ({ page }) => {
  test.setTimeout(150_000);
  const s = setup();
  useOldPrice(s);
  const rev = `mf_cost_revision('${s.pid}')`;
  const active = () => localRead(`select count(*) || '/' || coalesce(sum(amount_thb), 0) from project_costs_mf where project_id = '${s.pid}' and removed_at is null`);
  localChange(`${asAdmin}
    select save_project_costs('${s.pid}', '[{"source_type":"labour","description":"งานประกอบ","quantity":"1","unit_cost":"700","price_vat":"none"}]', 'central', '[]', gen_random_uuid());
    select save_cost_set('${s.pid}', null, ${rev}, 'ตู้ชุด A', (select jsonb_agg(jsonb_build_object('cost_id', id, 'option_no', case when source_type = 'labour' then 2 else 1 end)) from project_costs_mf where project_id = '${s.pid}'), 1)`);
  const set = localRead(`select id from project_cost_sets_mf where project_id = '${s.pid}'`);
  await login(page, ADMIN);

  // 1. the form says "not counted"; meanwhile someone chooses that option
  await page.goto(`/projects/${s.pid}/costs/new?source=supplier&set=${set}&option=2`);
  await page.getByRole("checkbox", { name: /ตู้ทั้งชุด/ }).check();
  await page.getByTestId("line-option").filter({ hasText: "ชุดตู้ A" }).getByRole("checkbox").check();
  await page.getByLabel(/^ค่านำเข้า/).selectOption("na");
  await page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/).check();
  await expect(page.getByTestId("not-counted")).toBeVisible();
  const before = active();
  localChange(`${asAdmin} select choose_cost_option('${set}', ${rev}, 2)`);
  await page.getByRole("button", { name: /^บันทึกต้นทุน/ }).click();
  await alert(page, "ยังไม่ได้บันทึก — โหลดยอดล่าสุดให้แล้ว");
  expect(active()).toBe(before);
  await expect(page.getByTestId("not-counted")).toHaveCount(0); // now it says it will count
  await expect(page.getByRole("checkbox", { name: /ตู้ทั้งชุด/ })).toBeChecked(); // what was entered is kept
  await expect(page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/)).not.toBeChecked(); // but must be checked again
  await shot(page, "outdated");
  await page.getByLabel(/ตรวจแล้วว่ารายการ Supplier/).check();
  await page.getByRole("button", { name: /^บันทึกต้นทุน/ }).click();
  await expect(page).toHaveURL(new RegExp(`/costs/compare/${set}$`));
  expect(active()).toBe("4/62700.00"); // 32,000 + 700 + 30,000

  // 2. the list shows the old price; meanwhile the supplier's new price takes over
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await page.getByRole("button", { name: "ตามต้นทุน" }).click();
  await page.getByRole("button", { name: "นำออก ตู้ทั้งชุด" }).click();
  const draft = uid();
  localChange(`${asAdmin}
    insert into supplier_quotes_mf (id, project_id, supplier_name, doc_no, vat_mode, vat_rate, status, supersedes_id) values ('${draft}', '${s.pid}', 'ซัพพลายเออร์ ข', 'RV-10', 'none', 0, 'draft', '${s.rival}');
    select mf_supplier_quote_put_items('${draft}', '[{"description":"ตู้ทั้งชุด","unit":"ชุด","quantity":"1","unit_price":"25000"}]');
    select mf_supplier_quote_recalc('${draft}');
    select replace_supplier_quote('${draft}', ${rev}, (select jsonb_agg(jsonb_build_object('cost_id', c.id, 'item_id', i.id, 'quantity', '1')) from project_costs_mf c, supplier_quote_items_mf i where c.project_id = '${s.pid}' and c.description = 'ตู้ทั้งชุด' and i.supplier_quote_id = '${draft}'))`);
  const row = page.getByTestId("cost-row").filter({ hasText: "ตู้ทั้งชุด" });
  await row.getByLabel(/เหตุผลที่นำต้นทุนนี้ออก/).fill("แพงไป");
  await row.getByRole("button", { name: "นำออก", exact: true }).click();
  await alert(page, "เปลี่ยนไประหว่างที่เปิดหน้าอยู่");
  expect(active()).toBe("4/57700.00"); // still there, with the new price

  // 3. editing one cost while another one changes
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await page.getByRole("button", { name: "ตามต้นทุน" }).click();
  await page.getByRole("link", { name: "แก้ไข งานประกอบ" }).click();
  await page.getByLabel("ต้นทุนต่อหน่วย (บาท) *").fill("800");
  localChange(`${asAdmin} select choose_cost_option('${set}', ${rev}, 1)`);
  await page.getByRole("button", { name: /^บันทึก/ }).click();
  await alert(page, "ยังไม่ได้บันทึก — โหลดยอดล่าสุดให้แล้ว");
  expect(active()).toBe("4/57700.00");
  await expect(page.getByLabel("ต้นทุนต่อหน่วย (บาท) *")).toHaveValue("800");
  await page.getByRole("button", { name: /^บันทึก/ }).click();
  await expect(page).toHaveURL(/costSaved=1/);
  expect(active()).toBe("4/57800.00");
});

test("admin: a sales revision shows its effect before and after it is confirmed", async ({ page }) => {
  test.setTimeout(120_000);
  const s = setup();
  useOldPrice(s);
  await login(page, ADMIN);
  await page.goto(`/projects/${s.pid}/quotes/${s.qid}`);
  await expect(page.getByTestId("revision-impact")).toHaveCount(0); // nothing to compare with
  await page.getByRole("button", { name: "สร้างฉบับแก้ไข" }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await page.locator("#item-1-qty").fill("5");
  await page.getByRole("button", { name: "ลบรายการที่ 1" }).click();
  await page.getByRole("button", { name: "บันทึกฉบับร่าง" }).click();
  await expect(page).toHaveURL(/\?saved=1/);
  const impact = page.getByTestId("revision-impact");
  await expect(impact).toContainText("ถ้ายืนยันฉบับนี้ จะเปลี่ยนอะไร");
  await expect(impact).toContainText("฿130,000.00 → ฿50,000.00");
  await expect(impact).toContainText("฿98,000.00 → ฿18,000.00");
  await expect(impact).toContainText("ต้นทุน ฿32,000.00 ยังนับรวม จนกว่าจะย้ายหรือนำออก");
  await expect(impact).toContainText("จำนวน 3 → 5 ตัว");
  await shot(page, "impact");
  await page.getByRole("button", { name: "ลูกค้ายืนยันฉบับนี้" }).click();
  await page.getByRole("region", { name: "ยืนยันใบเสนอราคา" }).getByRole("button", { name: "ยืนยัน", exact: true }).click();
  await expect(impact).toContainText("ฉบับนี้เปลี่ยนอะไร");
  await expect(impact).toContainText("฿98,000.00 → ฿18,000.00");
  await page.goto(`/projects/${s.pid}?tab=cost`);
  await expect(cards(page)).toContainText("฿18,000.00");
});
