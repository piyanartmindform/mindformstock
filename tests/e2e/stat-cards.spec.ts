// The number cards on top of the project, cost and budget pages never cut a number. LOCAL Supabase + invented data only.
import { expect } from "@playwright/test";
import { ADMIN, login, test } from "./helpers";
import { localChange } from "./localDb";

const CUSTOMER_A = "e2e20000-0000-4000-8000-000000000001";
const ADMIN_ID = "e2e00000-0000-4000-8000-00000000000a";

test("admin: amounts up to hundreds of millions are shown in full at every width", async ({ page }) => {
  test.setTimeout(120_000);
  const pid = crypto.randomUUID();
  localChange(`select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated"}', true);
    insert into projects_mf (id, customer_id, name, status) values ('${pid}', '${CUSTOMER_A}', 'งานยอดใหญ่ E2E', 'in_progress');
    select confirm_quotation((save_quotation_draft(null, '${pid}', 'งานหลัก', '{"doc_no":"QT-${pid.slice(0, 8)}","vat_mode":"none","discount_amount":"0"}',
      '[{"description":"ชุดตู้","quantity":"1","unit_price":"157006000.55"}]')->>'id')::uuid);
    select save_project_costs('${pid}', '[{"source_type":"labour","description":"ผลิต","quantity":"1","unit_cost":"41200000.25","price_vat":"none"}]', 'value',
      (select jsonb_agg(jsonb_build_object('line_id', i.line_id)) from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id where q.project_id = '${pid}'), gen_random_uuid());
    select set_cost_line_check('${pid}', i.line_id, q.id, mf_cost_revision('${pid}'), true, null) from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id where q.project_id = '${pid}'`);
  await login(page, ADMIN);
  const widths = test.info().project.name === "mobile" ? [320, 375, 430] : [768, 1024, 1200, 1280, 1440, 1920];
  const cut: string[] = [];
  for (const [path, amount] of [[`/projects/${pid}?tab=cost`, "฿157,006,000.55"], [`/projects/${pid}/costs/budget/new`, "฿115,806,000.30"], [`/projects/${pid}`, "0 รายการ"], ["/projects", ""], ["/customers", ""]]) {
    await page.goto(path);
    if (amount) await expect(page.getByTestId("stat-value").filter({ hasText: amount }).first()).toBeVisible();
    else await expect(page.getByTestId("stat-value").first()).toBeVisible();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      // cut off, or broken over two lines
      cut.push(...(await page.getByTestId("stat-value").evaluateAll((els, at) => els.filter((e) => e.scrollWidth > e.clientWidth || e.getClientRects()[0].height > 1.8 * parseFloat(getComputedStyle(e).fontSize)).map((e) => `${at}: ${e.textContent}`), `${path.replace(pid, "…")} @${width}`)));
      if (path.endsWith("tab=cost") && [375, 1200].includes(width)) await page.screenshot({ path: `test-results/stat-cards-${width}.png` });
    }
  }
  expect(cut).toEqual([]);
});
