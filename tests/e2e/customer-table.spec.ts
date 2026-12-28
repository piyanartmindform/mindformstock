// The columns of the customer list never cover each other, whatever the window width. LOCAL Supabase + invented data only.
import { expect } from "@playwright/test";
import { STAFF, login, test } from "./helpers";
import { localChange } from "./localDb";

test("customer list: no column runs into the next one at any width", async ({ page }) => {
  test.setTimeout(90_000);
  const name = `ลูกค้าทดสอบ ตาราง ${crypto.randomUUID().slice(0, 8)}`;
  localChange(`insert into customers_mf (name, customer_type, contact_person, phone) values ('${name}', 'individual', 'คุณทดสอบ นามสกุลยาวมาก', '081-234-5678')`);
  await login(page, STAFF);
  await page.goto(`/customers?q=${encodeURIComponent(name)}`);
  const row = page.getByRole("link", { name: new RegExp(name) });
  await expect(row).toBeVisible();
  const overlaps: string[] = [];
  for (const width of test.info().project.name === "mobile" ? [320, 375, 430] : [768, 900, 1023, 1024, 1100, 1200, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    overlaps.push(...(await row.evaluate((el, w) => {
      // every piece of visible text (and the badge), as drawn on the screen
      const box = (e: Element) => { const r = document.createRange(); r.selectNodeContents(e); return e.matches("p") ? e.getBoundingClientRect() : r.getBoundingClientRect(); };
      const parts = [...el.querySelectorAll("p, span")].filter((e) => !e.hasAttribute("aria-hidden") && e.getClientRects().length).map((e) => ({ t: e.textContent, r: box(e) }));
      const out: string[] = [];
      parts.forEach((a, i) => parts.slice(i + 1).forEach((b) => {
        if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 1) out.push(`${w}: "${a.t}" / "${b.t}"`);
      }));
      const edge = el.getBoundingClientRect().right;
      parts.filter((p) => p.r.right > edge).forEach((p) => out.push(`${w}: "${p.t}" outside`));
      const nameWidth = parts[0].r.width;
      if (nameWidth < 110) out.push(`${w}: name only ${Math.round(nameWidth)}px`);
      return out;
    }, width)));
    if ([768, 1024].includes(width)) await page.screenshot({ path: `test-results/customer-table-${width}.png` });
  }
  expect(overlaps).toEqual([]);
});
