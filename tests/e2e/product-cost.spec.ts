// Product cost price is admin-only: not on screen, not in the page data, not through the API. LOCAL Supabase + invented data only.
import { test, expect, type Page } from "@playwright/test";
import { ADMIN, PASSWORD, STAFF, login } from "./helpers";
import { localChange, localRead } from "./localDb";

const CATEGORY = "e2e10000-0000-4000-8000-000000000001";
const COST = 98765.43; // easy to recognise anywhere in a response
function product() {
  const id = crypto.randomUUID();
  const name = `สินค้าต้นทุน ${id.slice(0, 8)}`;
  localChange(`insert into products_mf (id, category_id, name, model, unit, current_stock, cost_thb) values ('${id}', '${CATEGORY}', '${name}', 'M1', 'ชุด', 4, ${COST})`);
  return { id, name };
}
const row = (id: string) => localRead(`select concat_ws('|', name, current_stock, cost_thb, is_active) from products_mf where id = '${id}'`);
async function api(email: string) {
  const apikey = process.env.E2E_ANON_KEY!;
  const res = await fetch(`${process.env.E2E_API_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }),
  });
  const headers = { apikey, Authorization: `Bearer ${(await res.json()).access_token}`, "Content-Type": "application/json" };
  return (path: string, init: RequestInit = {}) => fetch(`${process.env.E2E_API_URL}/rest/v1/${path}`, { ...init, headers });
}
const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("staff: products work, and the cost never reaches the browser", async ({ page }) => {
  const p = product();
  const bodies: string[] = [];
  const pending: Promise<void>[] = [];
  page.on("response", (r) => {
    if (/html|json|x-component/.test(r.headers()["content-type"] ?? "")) pending.push(r.text().then((t) => void bodies.push(t), () => {}));
  });
  await login(page, STAFF);
  await page.goto("/products");
  await page.getByLabel("หมวดหมู่สินค้า").selectOption("all");
  await page.getByRole("link", { name: new RegExp(p.name) }).first().click();
  await expect(page.getByRole("heading", { name: p.name })).toBeVisible();
  await expect(page.getByText("ราคาต้นทุน")).toHaveCount(0);
  await page.goto(`/stock-out/new?product=${p.id}`);
  await page.waitForLoadState("networkidle");
  await Promise.all(pending);
  expect(bodies.join("")).toContain(p.name); // the capture works
  expect(bodies.join("")).not.toMatch(/cost_thb|98765/);
});

test("staff: cost is refused through the API, everything else about products still answers", async () => {
  const p = product();
  const call = await api(STAFF);
  expect((await call(`products_mf?select=cost_thb&id=eq.${p.id}`)).status).toBe(403);
  expect((await call(`products_mf?select=*&id=eq.${p.id}`)).status).toBe(403);
  expect((await call(`products_mf?select=id&cost_thb=gt.1`)).status).toBe(403);
  expect((await call(`stock_out_mf?select=id,products_mf(cost_thb)`)).status).toBe(403);
  expect((await call(`products_mf?id=eq.${p.id}`, { method: "PATCH", body: '{"cost_thb":1}' })).status).toBe(403);
  expect((await call("rpc/get_product_costs", { method: "POST", body: "{}" })).status).toBe(403);
  expect((await call("rpc/save_product", { method: "POST", body: JSON.stringify({ p_id: p.id, p: { name: "x", unit: "x", cost_thb: 1 } }) })).status).toBe(403);
  expect(await (await call(`products_mf?select=name,current_stock&id=eq.${p.id}`)).json()).toEqual([{ name: p.name, current_stock: 4 }]);
  expect(row(p.id)).toBe(`${p.name}|4|${COST}|t`);
});

test("admin: sees, edits, clears and adds a cost; stock is untouched", async ({ page }) => {
  const p = product();
  await login(page, ADMIN);
  await page.goto(`/products/${p.id}`);
  await expect(page.getByText("฿98,765.43")).toBeVisible();
  await noOverflow(page);

  await page.getByRole("link", { name: "แก้ไข", exact: true }).click();
  await expect(page.locator('[name="cost_thb"]')).toHaveValue(String(COST));
  await page.locator('[name="model"]').fill("M2");
  await page.locator('[name="cost_thb"]').fill("1200.5");
  await page.getByRole("button", { name: "บันทึกการแก้ไข" }).click();
  await expect(page).toHaveURL(new RegExp(`/products/${p.id}$`));
  await expect(page.getByText("฿1,200.50")).toBeVisible();
  expect(row(p.id)).toBe(`${p.name}|4|1200.50|t`);

  await page.goto(`/products/${p.id}/edit`);
  await page.locator('[name="cost_thb"]').fill("");
  await page.getByRole("button", { name: "บันทึกการแก้ไข" }).click();
  await expect(page).toHaveURL(new RegExp(`/products/${p.id}$`));
  expect(localRead(`select cost_thb is null from products_mf where id = '${p.id}'`)).toBe("t");

  const name = `สินค้าใหม่ ${p.id.slice(0, 8)}`;
  await page.goto("/products/new");
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="cost_thb"]').fill("55.25");
  await page.getByRole("button", { name: "บันทึกสินค้า" }).click();
  await expect(page).toHaveURL(/\/products$/);
  expect(localRead(`select concat_ws('|', unit, current_stock, cost_thb, is_active) from products_mf where name = '${name}'`)).toBe("ชิ้น|0|55.25|t");
});

test("admin: cost report and its print page add up as the database does", async ({ page }) => {
  product();
  const total = Number(localRead("select sum(cost_thb * greatest(current_stock, 0)) from products_mf where is_active and cost_thb is not null"));
  const text = `฿${total.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  await login(page, ADMIN);
  for (const path of ["/reports/cost", "/reports/cost/print"]) {
    await page.goto(path);
    await expect(page.getByText(text).first()).toBeVisible();
  }
});

test("admin: when costs cannot be loaded, the edit form does not open with an empty cost", async ({ page }) => {
  const p = product();
  await login(page, ADMIN);
  localChange("revoke execute on function get_product_costs(uuid[]) from authenticated");
  try {
    await page.goto(`/products/${p.id}/edit`);
    await expect(page.locator('[name="cost_thb"]')).toHaveCount(0);
  } finally {
    localChange("grant execute on function get_product_costs(uuid[]) to authenticated");
  }
  expect(row(p.id)).toBe(`${p.name}|4|${COST}|t`);
});

test("public warranty page still opens without signing in", async ({ page }) => {
  const code = localRead("select code from qr_codes_mf where status = 'registered' limit 1");
  await page.goto(`/warranty/${code}`);
  await expect(page.getByText(`•••• ${code.slice(-4)}`)).toBeVisible();
  await expect(page.locator("body")).not.toContainText("ลูกค้าทดสอบ"); // no customer name
});
