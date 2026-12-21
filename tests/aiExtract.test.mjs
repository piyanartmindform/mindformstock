// Unit tests: Phase 2C reader results (src/lib/aiExtract.ts) and supplier money formatting (src/lib/supplierQuotes.ts).
//   node --test tests/aiExtract.test.mjs
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

register("./helpers/alias-hooks.mjs", import.meta.url);
const { allowedAiModes, mockExtraction, aiResultToRows, isAiResult, AI_TABLE_HEADER } = await import("../src/lib/aiExtract.ts");
const { suggestHeaderRow, suggestMapping, buildRows, findDocumentTotals } = await import("../src/lib/importMapping.ts");
const { previewTotals } = await import("../src/lib/quotations.ts");
const { formatMoney, isCurrency } = await import("../src/lib/supplierQuotes.ts");

function review(result) {
  const rows = aiResultToRows(result);
  const h = suggestHeaderRow(rows);
  const map = suggestMapping(rows[h]);
  const parsed = buildRows(rows, h, map);
  return { rows, h, map, parsed, items: parsed.filter((r) => r.item).map((r) => r.item), totals: findDocumentTotals(rows, h, map, parsed) };
}

test("AI readers allowed by the app: none by default, mock never in Production, live only with a key", () => {
  assert.deepEqual(allowedAiModes({}), []);
  assert.deepEqual(allowedAiModes({ MF_AI_MODE: "mock" }), ["mock"]);
  assert.deepEqual(allowedAiModes({ MF_AI_MODE: "mock", VERCEL_ENV: "preview" }), ["mock"]);
  assert.deepEqual(allowedAiModes({ MF_AI_MODE: "mock", VERCEL_ENV: "production" }), []);
  assert.deepEqual(allowedAiModes({ MF_AI_MODE: "live" }), []); // no key, no live reader
  assert.deepEqual(allowedAiModes({ MF_AI_MODE: "live", OPENAI_API_KEY: "  " }), []);
  assert.deepEqual(allowedAiModes({ MF_AI_MODE: "live", OPENAI_API_KEY: "k", VERCEL_ENV: "production" }), ["live"]);
  assert.deepEqual(allowedAiModes({ MF_AI_MODE: "mock,live", OPENAI_API_KEY: "k", VERCEL_ENV: "production" }), ["live"]);
  assert.deepEqual(allowedAiModes({ MF_AI_MODE: "mock, live", OPENAI_API_KEY: "k" }), ["mock", "live"]);
});

test("reader table maps itself: every field found from the header, no manual setup", () => {
  const { h, map } = review(mockExtraction("sales_quote", "q.pdf"));
  assert.equal(h, 0);
  assert.deepEqual(map, { item_code: 0, description: 1, group_name: 2, unit: 3, quantity: 4, unit_price: 5, discount_amount: 6, line_total: 7 });
  assert.equal(AI_TABLE_HEADER.length, 8);
});

test("sales mock: 3 items, totals rows recognised and equal to what the system computes", () => {
  const r = mockExtraction("sales_quote", "q.pdf");
  assert.equal(r.mock, true);
  const { items, totals, parsed } = review(r);
  assert.equal(items.length, 3);
  assert.equal(parsed.filter((p) => p.kind === "invalid").length, 0);
  assert.deepEqual({ s: totals.subtotal?.value, v: totals.vat?.value, t: totals.total?.value }, { s: "35000.00", v: "2450.00", t: "37450.00" });
  const sys = previewTotals({ vat_mode: r.header.vat_mode, vat_rate: r.header.vat_rate, discount_amount: "" }, items);
  assert.deepEqual([sys.subtotal, sys.vat, sys.total], [35000, 2450, 37450]);
});

test("supplier mock: USD, no VAT, totals agree; the note says it is fake", () => {
  const r = mockExtraction("supplier_quote", "photo.png");
  assert.equal(r.header.currency, "USD");
  assert.match(r.notes[0], /ข้อมูลจำลอง/);
  assert.match(r.notes[0], /photo\.png/);
  const { items, totals } = review(r);
  assert.equal(items.length, 3);
  assert.equal(totals.total?.value, "1955.00");
  assert.equal(totals.vat, undefined);
  const sys = previewTotals({ vat_mode: "none", vat_rate: "0", discount_amount: "" }, items);
  assert.equal(sys.total, 1955);
});

test("a result with no totals gives no totals rows; bad shapes are rejected", () => {
  const rows = aiResultToRows({ header: {}, items: [{ description: "x", quantity: "1", unit_price: "2" }], totals: {} });
  assert.equal(rows.length, 2);
  assert.equal(isAiResult({ header: {}, items: [] }), true);
  assert.equal(isAiResult({ header: {} }), false);
  assert.equal(isAiResult(null), false);
});

test("money stays in its own currency", () => {
  assert.equal(formatMoney(12505, "THB"), "฿12,505.00");
  assert.equal(formatMoney("1955", "USD"), "1,955.00 USD");
  assert.equal(isCurrency("CNY"), true);
  assert.equal(isCurrency("US$"), false);
});
