// Behaviour that depends on the framework itself: route protection, sign-in links, and fresh data on the public
// warranty page. LOCAL Supabase + invented data only.
import { expect } from "@playwright/test";
import { ADMIN, login, test } from "./helpers";
import { localChange } from "./localDb";

test("a visitor is sent to the login page; a signed-in user is sent away from it", async ({ page }) => {
  for (const path of ["/", "/products", "/stock-out/new", "/settings/users"]) {
    await page.goto(path);
    expect(new URL(page.url()).pathname).toBe("/login");
  }
  await login(page, ADMIN);
  await page.goto("/login");
  expect(new URL(page.url()).pathname).toBe("/");
});

test("a sign-in link only leads back into this app", async ({ browser, baseURL }) => {
  const key = process.env.E2E_SERVICE_KEY!;
  const follow = async (next: string) => {
    const res = await fetch(`${process.env.E2E_API_URL}/auth/v1/admin/generate_link`, {
      method: "POST", headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: "magiclink", email: ADMIN }),
    });
    const { hashed_token } = await res.json();
    const context = await browser.newContext();
    const r = await context.request.get(`${baseURL}/auth/confirm?${new URLSearchParams({ token_hash: hashed_token, type: "magiclink", next })}`, { maxRedirects: 0 });
    const signedIn = (await context.cookies()).some((c) => c.name.includes("auth-token"));
    await context.close();
    return { to: new URL(r.headers().location, baseURL).href, signedIn };
  };
  // the dev server may answer as localhost or 127.0.0.1; what matters is that it is this app
  const own = /^http:\/\/(127\.0\.0\.1|localhost):\d+/;
  const inside = await follow("/products?q=1");
  expect(inside.signedIn).toBe(true);
  expect(inside.to.replace(own, "")).toBe("/products?q=1");
  for (const next of ["https://evil.example/x", "//evil.example/x", "/\\evil.example", "javascript:alert(1)"]) {
    expect((await follow(next)).to.replace(own, ""), next).toBe("/");
  }
});

test("the public warranty page shows a change at once, not a remembered answer", async ({ page }) => {
  const code = `MF-E2E-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  localChange(`insert into qr_codes_mf (code, qr_number, batch_id, status) select '${code}', coalesce(max(qr_number), 0) + 1, 'E2E', 'unused' from qr_codes_mf`);
  await page.goto(`/warranty/${code}?lang=en`);
  await expect(page.getByText("Warranty active")).toHaveCount(0);
  localChange(`update qr_codes_mf set status = 'registered', product_id = 'e2e30000-0000-4000-8000-000000000001', purchase_date = current_date, warranty_months = 12, warranty_expires_at = now() + interval '1 year', registered_at = now() where code = '${code}'`);
  await page.goto(`/warranty/${code}?lang=en`);
  await expect(page.getByText("Warranty active")).toBeVisible();
});

test("the public page says 'not registered' for every QR before registration, never 'no warranty'", async ({ page }) => {
  for (const status of ["unused", "in_stock", "sold"]) {
    const code = `MF-E2E-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const product = status === "unused" ? "null" : "'e2e30000-0000-4000-8000-000000000001'";
    localChange(`insert into qr_codes_mf (code, qr_number, batch_id, status, product_id) select '${code}', coalesce(max(qr_number), 0) + 1, 'E2E', '${status}', ${product} from qr_codes_mf`);
    await page.goto(`/warranty/${code}?lang=th`);
    await expect(page.getByRole("heading", { name: "ยังไม่ได้ลงทะเบียนประกัน" }), status).toBeVisible();
    await page.goto(`/warranty/${code}?lang=en`);
    await expect(page.getByRole("heading", { name: "Warranty not registered" }), status).toBeVisible();
    await expect(page.getByText("No warranty coverage"), status).toHaveCount(0);
  }
});
