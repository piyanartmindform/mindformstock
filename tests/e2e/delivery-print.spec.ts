// Delivery print / PDF for project-linked and legacy rounds, incl. same-name projects. LOCAL fake data only, read-only.
//   DN-TEST-0001  ลูกค้าทดสอบ A, linked to P1 "งานทดสอบ ชั้น 1"           line: โต๊ะทดสอบ P1 ×1
//   DN-TEST-0002  ลูกค้าทดสอบ A, legacy text "งานทดสอบ ชั้น 1" (no link)  line: ตู้ทดสอบ เดิม ×1
//   DN-TEST-0003  ลูกค้าทดสอบ B, linked to P3 "งานทดสอบ ชั้น 1" (same name, other customer)  line: เก้าอี้ทดสอบ P2 ×2
import { expect } from "@playwright/test";
import { ADMIN, login, test } from "./helpers";

const ROUNDS = [
  { id: "e2e70000-0000-4000-8000-000000000001", doc: "DN-TEST-0001", customer: "ลูกค้าทดสอบ A", address: "ที่อยู่ทดสอบ A", item: "โต๊ะทดสอบ P1", notItems: ["ตู้ทดสอบ เดิม", "เก้าอี้ทดสอบ P2"] },
  { id: "e2e70000-0000-4000-8000-000000000002", doc: "DN-TEST-0002", customer: "ลูกค้าทดสอบ A", address: "ที่อยู่ทดสอบ A", item: "ตู้ทดสอบ เดิม", notItems: ["โต๊ะทดสอบ P1", "เก้าอี้ทดสอบ P2"] },
  { id: "e2e70000-0000-4000-8000-000000000003", doc: "DN-TEST-0003", customer: "ลูกค้าทดสอบ B", address: "ที่อยู่ทดสอบ B", item: "เก้าอี้ทดสอบ P2", notItems: ["โต๊ะทดสอบ P1", "ตู้ทดสอบ เดิม"] },
];
const P1 = "e2e40000-0000-4000-8000-000000000001";
const P3 = "e2e40000-0000-4000-8000-000000000003";

for (const r of ROUNDS) {
  for (const doc of ["prep", "note"] as const) {
    test(`print ${doc}: ${r.doc} shows only its own customer, project and lines`, async ({ page }) => {
      await login(page, ADMIN);
      await page.goto(`/deliveries/${r.id}/print?doc=${doc}`);
      const area = page.locator("#print-area");
      await expect(area.getByText(r.doc)).toBeVisible();
      await expect(area.getByText(r.customer, { exact: true })).toBeVisible();
      await expect(area.getByText(r.address).first()).toBeVisible(); // customer block + delivery address
      await expect(area.getByText("งานทดสอบ ชั้น 1", { exact: true })).toBeVisible();
      await expect(area.getByText(r.item).first()).toBeVisible();
      for (const other of r.notItems) await expect(area.getByText(other)).toHaveCount(0);
      for (const otherAddress of ["ที่อยู่ทดสอบ A", "ที่อยู่ทดสอบ B"].filter((a) => a !== r.address)) {
        await expect(area.getByText(otherAddress)).toHaveCount(0);
      }
      // no sideways scrolling on screen
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      // print media: toolbar hidden, document still there
      await page.emulateMedia({ media: "print" });
      await expect(page.getByRole("link", { name: "EN" })).toBeHidden();
      await expect(area.getByText(r.doc)).toBeVisible();
      if (test.info().project.name === "desktop") {
        // real print output (Chromium print-to-PDF), saved for review
        await page.pdf({ path: test.info().outputPath(`${r.doc}-${doc}.pdf`), format: "A4", printBackground: true });
      }
    });
  }
}

test("English delivery note keeps the stored project name", async ({ page }) => {
  await login(page, ADMIN);
  await page.goto(`/deliveries/${ROUNDS[2].id}/print?doc=note&lang=en`);
  const area = page.locator("#print-area");
  await expect(area.getByText("Delivery Note")).toBeVisible();
  await expect(area.getByText("งานทดสอบ ชั้น 1", { exact: true })).toBeVisible();
  await expect(area.getByText("ลูกค้าทดสอบ B", { exact: true })).toBeVisible();
});

test("in-app PDF preview builds for a project-linked delivery note", async ({ page }) => {
  test.skip(test.info().project.name !== "desktop", "heavy canvas render: desktop run only");
  await login(page, ADMIN);
  await page.goto(`/deliveries/${ROUNDS[0].id}/print?doc=note`);
  await page.getByRole("button", { name: /PDF/ }).click();
  const dialog = page.getByRole("dialog", { name: "ตัวอย่างเอกสาร" });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  const img = dialog.locator("img").first();
  await expect(img).toHaveAttribute("src", /^data:image\/jpeg/);
  await page.screenshot({ path: test.info().outputPath("pdf-preview.png") });
});

test("same-name projects: each project page lists only its own rounds", async ({ page }) => {
  await login(page, ADMIN);
  await page.goto(`/projects/${P1}`);
  await expect(page.getByText("DN-TEST-0001")).toBeVisible();
  await expect(page.getByText("DN-TEST-0002")).toHaveCount(0); // legacy text with the same name is not linked
  await expect(page.getByText("DN-TEST-0003")).toHaveCount(0); // other customer's project with the same name
  await page.goto(`/projects/${P3}`);
  await expect(page.getByText("DN-TEST-0003")).toBeVisible();
  await expect(page.getByText("DN-TEST-0001")).toHaveCount(0);
  await expect(page.getByText("DN-TEST-0002")).toHaveCount(0);
});
