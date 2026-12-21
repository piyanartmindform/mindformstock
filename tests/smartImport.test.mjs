// Unit tests: Smart Import (two-level headers, column range, material/labour, % discounts, lump sums, continuation
// lines, totals explained without changing any number, saved mapping specs).
//   node --test tests/smartImport.test.mjs
// Fixtures are FAKE files from tests/fixtures/make-smart-fixtures.py.
import { register } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

register("./helpers/alias-hooks.mjs", import.meta.url);
const { readSpreadsheet } = await import("../src/lib/sheet.ts");
const M = await import("../src/lib/importMapping.ts");
const { previewTotals, toScaled, splitUnitPrice, lineTotal } = await import("../src/lib/quotations.ts");

const load = async (name) => {
  const b = readFileSync(new URL(`./fixtures/documents/${name}`, import.meta.url));
  const [sheet] = await readSpreadsheet(name.endsWith(".csv") ? "csv" : "xlsx", b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  return sheet;
};
const letters = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, M.colName(v)]));
const sat = (v) => toScaled(String(v), 2);
function run(sheet, overrides) {
  const { table, mapping, cutAfter } = M.suggestTable(sheet.rows, sheet.merges ?? []);
  const opts = { headerRows: table.headerRows, colFrom: table.colFrom, colTo: table.colTo, overrides };
  const rows = M.buildRows(sheet.rows, table.headerRow, mapping, opts);
  const totals = M.findDocumentTotals(sheet.rows, table.headerRow, mapping, rows, opts);
  return { table, mapping, cutAfter, rows, totals, items: rows.filter((r) => r.item).map((r) => r.item), by: Object.fromEntries(rows.map((r) => [r.rowNo, r])) };
}

test("BOQ: merged cells read, two header rows, A-K only (cost columns cut), material/labour mapped", async () => {
  const sheet = await load("boq-2row.xlsx");
  assert.ok(sheet.merges.some((m) => m.r1 === 10 && m.c1 === 1 && m.r2 === 11 && m.c2 === 3)); // B11:D12
  const { table, mapping, cutAfter } = run(sheet);
  assert.deepEqual(table, { headerRow: 10, headerRows: 2, colFrom: 0, colTo: 10, rowTo: null });
  assert.equal(cutAfter, 10);
  assert.deepEqual(letters(mapping), {
    description: "D", item_code: "C", quantity: "E", unit: "F", material_unit_price: "G", material_amount: "H",
    labour_unit_price: "I", labour_amount: "J", line_total: "K",
  });
  assert.equal(M.combinedHeader(sheet.rows, sheet.merges, table)[6], "ค่าวัสดุ › ราคาต่อหน่วย");
});

test("BOQ: sections become groups, continuation joins the item above, totals match the file exactly", async () => {
  const { by, items, totals } = run(await load("boq-2row.xlsx"));
  assert.equal(by[13].kind, "heading");
  assert.equal(by[14].item.group_name, "SS-01 ( R )");
  assert.deepEqual([by[14].item.material_unit_price, by[14].item.labour_unit_price, by[14].item.unit_price], ["42699.50", "8756.00", "51455.50"]);
  assert.equal(by[14].item.item_code, "SF-101");
  assert.equal(by[15].item.description, "โต๊ะสแตนเลส 90 ซม.\n- ขนาด 90x60x85 ซม. สแตนเลส 304");
  assert.equal(by[16].kind, "continuation");
  assert.equal(by[18].item.group_name, "SS-02 ( L )");
  for (const n of [14, 15, 18]) assert.equal(by[n].note, null, `row ${n}: ${by[n].note}`);
  for (const n of [24, 25, 26, 27, 28]) assert.equal(by[n].kind, "ignored"); // notes / payment terms after the total
  assert.equal(items.length, 3);
  const t = previewTotals({ vat_mode: "exclusive", vat_rate: "7", discount_amount: "" }, items);
  assert.deepEqual([t.subtotal, t.vat, t.total], [110810, 7756.7, 118566.7]);
  assert.deepEqual([totals.subtotal.value, totals.vat.value, totals.total.value], ["110810", "7756.7", "118566.7"]); // float noise removed
  for (const it of items) assert.equal(splitUnitPrice(it), it.unit_price);
});

test("row overrides: a continuation can become a heading, any row can be skipped; the guess is kept", async () => {
  const sheet = await load("boq-2row.xlsx");
  const { by, items } = run(sheet, { 16: "heading", 18: "skip" });
  assert.equal(by[16].kind, "heading");
  assert.equal(by[16].detected, "continuation");
  assert.equal(by[15].item.description, "โต๊ะสแตนเลส 90 ซม.");
  assert.equal(by[18].kind, "ignored");
  assert.equal(items.length, 2);
});

test("lump sums, % and baht line discounts, bill discount and VAT-inclusive totals", async () => {
  const sheet = await load("lump-percent.csv");
  const { by, items, totals, mapping } = run(sheet);
  assert.equal(M.colName(mapping.discount_percent), "E");
  assert.equal(M.colName(mapping.discount_amount), "F");
  assert.equal(by[2].kind, "heading");
  assert.deepEqual([by[3].item.quantity, by[3].item.unit_price, by[3].item.unit], ["1", "15000", "เหมา"]);
  assert.match(by[3].note, /ราคาเหมารวม/);
  assert.equal(by[4].item.discount_amount, "4900.00"); // 10% of 49,000
  assert.match(by[4].note, /ส่วนลด 10% = 4,900\.00/);
  assert.equal(lineTotal(by[4].item), 44100); // matches the file, no warning about the amount
  assert.doesNotMatch(by[4].note, /ไม่ตรง/);
  assert.equal(by[5].item.discount_amount, "500");
  assert.equal(by[6].item.unit_price, "8000");
  assert.deepEqual(totals.discount, { value: "4930.00", rowNo: 9, percent: "5" });
  assert.equal(totals.gross.value, "98600.00");
  assert.equal(totals.subtotal.value, "93670.00");
  const disc = M.percentOf(sat(98600), "5");
  assert.equal(disc, sat(4930));
  const t = previewTotals({ vat_mode: "inclusive", vat_rate: "7", discount_amount: "4930.00" }, items);
  assert.deepEqual([t.gross, t.total, t.vat], [98600, 93670, 6127.94]);
});

test("supplier layout: one-row material/labour headers, labour 0 kept as a split", async () => {
  const { items, mapping } = run(await load("supplier-split.csv"));
  assert.deepEqual(letters(mapping), { material_unit_price: "E", labour_unit_price: "F", line_total: "G", quantity: "C", unit: "D", description: "B" });
  assert.deepEqual(items.map((i) => [i.unit_price, i.material_unit_price, i.labour_unit_price]), [["135.50", "120.50", "15.00"], ["80.25", "80.25", "0.00"]]);
});

test("rounding: prices with 3 decimals are rounded once and the difference is explained, never adjusted", async () => {
  const { rows, by, items, totals } = run(await load("rounding.csv"));
  assert.equal(by[2].item.unit_price, "333.333"); // stored rounded by the DB (333.33); never changed to fit
  assert.match(by[2].note, /จำนวนเงินในไฟล์ 1,000\.00 ไม่ตรงกับที่คำนวณได้ 999\.99 — ราคาในไฟล์มีทศนิยมเกิน 2 ตำแหน่ง/);
  assert.equal(by[2].diff, sat("-0.01"));
  const t = previewTotals({ vat_mode: "exclusive", vat_rate: "7", discount_amount: "" }, items);
  const ours = { gross: sat(t.gross), subtotal: sat(t.subtotal), vat: sat(t.vat), total: sat(t.total) };
  const doc = { subtotal: sat(totals.subtotal.value), vat: sat(totals.vat.value), total: sat(totals.total.value) };
  assert.equal(ours.subtotal - doc.subtotal, sat("0.03"));
  const why = M.explainTotals(rows, new Set(), { vatMode: "exclusive", vatRate: "7", ours, doc, discount: BigInt(0) });
  assert.ok(why.subtotal.some((s) => /แถว 2, 3/.test(s)), why.subtotal.join(" / "));
  assert.ok(why.subtotal.some((s) => /ยังไม่ปัดเศษ/.test(s)), why.subtotal.join(" / "));
  assert.ok(why.total.some((s) => /ยอดก่อน VAT/.test(s)));
  assert.equal(why.vat, undefined); // VAT itself matches
});

test("totals explained: a skipped row, a bill discount, VAT mode", () => {
  const rows = [["รายการ", "จำนวน", "ราคา", "จำนวนเงิน"], ["A", "1", "100", "100"], ["B", "2", "สอบถาม", "300"], ["", "", "รวม", "400"]];
  const map = { description: 0, quantity: 1, unit_price: 2, line_total: 3 };
  const parsed = M.buildRows(rows, 0, map);
  const ours = { gross: sat(100), subtotal: sat(100), vat: sat(7), total: sat(107) };
  const why = M.explainTotals(parsed, new Set(), { vatMode: "exclusive", vatRate: "7", ours, doc: { subtotal: sat(400) }, discount: BigInt(0) });
  assert.match(why.subtotal[0], /เท่ากับแถว 3 ที่ไม่ได้นำเข้า/);
  const excluded = M.explainTotals(parsed, new Set([2]), { vatMode: "exclusive", vatRate: "7", ours: { gross: 0n, subtotal: 0n, vat: 0n, total: 0n }, doc: { subtotal: sat(100) }, discount: 0n });
  assert.match(excluded.subtotal[0], /แถว 2 ที่ไม่ได้นำเข้า \(ผู้ใช้เลือกไม่นำเข้า\)/);
  const inclusive = M.explainTotals(parsed, new Set(), { vatMode: "exclusive", vatRate: "7", ours, doc: { subtotal: sat(107) }, discount: 0n });
  assert.ok(inclusive.subtotal.some((s) => /รวม VAT แล้ว/.test(s)));
  const truncated = M.explainTotals([], new Set(), {
    vatMode: "exclusive", vatRate: "7", ours: { gross: sat("100.50"), subtotal: sat("100.50"), vat: sat("7.04"), total: sat("107.54") }, doc: { vat: sat("7.03") }, discount: 0n,
  });
  assert.match(truncated.vat[0], /ตัดเศษ/);
});

test("material + labour that disagrees with the unit price column is refused with both numbers", () => {
  const rows = [["d", "q", "p", "m", "l"], ["x", "1", "100.00", "60.00", "39.99"]];
  const [r] = M.buildRows(rows, 0, { description: 0, quantity: 1, unit_price: 2, material_unit_price: 3, labour_unit_price: 4 });
  assert.equal(r.kind, "invalid");
  assert.match(r.note, /ราคาต่อหน่วยในไฟล์ 100\.00 ไม่เท่ากับค่าวัสดุ \+ ค่าแรง \(60\.00 \+ 39\.99 = 99\.99\)/);
  const [ok] = M.buildRows([["d", "q", "m", "l"], ["x", "2", "60", ""]], 0, { description: 0, quantity: 1, material_unit_price: 2, labour_unit_price: 3 });
  assert.deepEqual([ok.item.material_unit_price, ok.item.labour_unit_price, ok.item.unit_price], ["60.00", "0.00", "60.00"]);
});

test("amount only with a quantity: unit price derived only when it divides exactly", () => {
  const map = { description: 0, quantity: 1, line_total: 2 };
  const [even, odd] = M.buildRows([["d", "q", "amt"], ["x", "4", "1000"], ["y", "3", "100"]], 0, map);
  assert.equal(even.item.unit_price, "250.00");
  assert.equal(odd.kind, "invalid");
  assert.match(odd.note, /หารด้วยจำนวน 3 ไม่ลงตัว/);
});

test("saved mapping spec: letters only, round-trips, fingerprint finds the header even when it moved", async () => {
  const sheet = await load("boq-2row.xlsx");
  const { table, mapping } = M.suggestTable(sheet.rows, sheet.merges);
  const spec = M.toSpec(table, mapping);
  assert.deepEqual(spec, {
    header_start: 11, header_rows: 2, col_from: "A", col_to: "K",
    fields: { material_unit_price: "G", material_amount: "H", labour_unit_price: "I", labour_amount: "J", quantity: "E", unit: "F", description: "D", line_total: "K", item_code: "C" },
    options: { line_discount: "amount" },
  });
  const text = JSON.stringify(spec);
  for (const secret of ["ลูกค้า", "QT-FAKE", "42699", "โต๊ะ", "ทดสอบ"]) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(M.fromSpec(spec), { table, mapping });
  const hash = await M.sha256Hex(M.headerFingerprint(sheet.rows, sheet.merges, table));
  assert.match(hash, /^[0-9a-f]{64}$/);
  // two extra lines above the table: still recognised, at the new position
  const shifted = [[], [], ...sheet.rows];
  const merges = sheet.merges.map((m) => ({ ...m, r1: m.r1 + 2, r2: m.r2 + 2 }));
  const found = await M.matchSavedMapping(shifted, merges, [{ header_hash: hash, spec }]);
  assert.equal(found.table.headerRow, 12);
  assert.deepEqual(found.mapping, mapping);
  assert.equal(await M.matchSavedMapping((await load("rounding.csv")).rows, [], [{ header_hash: hash, spec }]), null);
});

test("older layouts behave as before (one header row, heading rows in the description column)", async () => {
  const [sheet] = await readSpreadsheet("xlsx", (() => { const b = readFileSync(new URL("./fixtures/documents/quote-th.xlsx", import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); })());
  const { table, mapping, by } = run(sheet);
  assert.deepEqual([table.headerRow, table.headerRows], [3, 1]);
  assert.deepEqual(mapping, { line_total: 6, unit_price: 5, quantity: 3, unit: 4, item_code: 1, description: 2 });
  assert.equal(by[8].kind, "heading"); // "งานติดตั้ง" after an item is still a heading, not a continuation
  assert.equal(by[9].item.group_name, "งานติดตั้ง");
});

test("prefixed XML (<x:row>), absolute targets, category columns, template zeros, skipped row + unrounded sum explained", async () => {
  const sheet = await load("prefixed.xlsx");
  assert.equal(sheet.rows[0][2], "รายการ");
  const { mapping, rows, by, items, totals } = run(sheet);
  // "กลุ่มวัสดุ" is a category, not a material price; "มูลค่าก่อน VAT" is the line amount, not "มูลค่ารวม VAT"
  assert.deepEqual(letters(mapping), { description: "C", item_code: "B", quantity: "D", unit: "E", group_name: "F", line_total: "G" });
  assert.equal(by[6].kind, "ignored"); // a row of 0s is not an error
  assert.equal(by[3].kind, "invalid");
  assert.match(by[3].note, /หารด้วยจำนวน 3 ไม่ลงตัว/);
  assert.equal(items.length, 3);
  assert.equal(totals.subtotal.value, "1300.01");
  const t = previewTotals({ vat_mode: "none", vat_rate: "0", discount_amount: "0" }, items);
  const ours = sat(t.subtotal.toFixed(2));
  assert.equal(ours, sat("1200.00")); // never adjusted to the file
  const why = M.explainTotals(rows, new Set(), {
    vatMode: "none",
    vatRate: "0",
    ours: { gross: ours, subtotal: ours, vat: 0n, total: ours },
    doc: { subtotal: sat("1300.01") },
    discount: 0n,
  });
  assert.match(why.subtotal[0], /แถว 3 .*นอกจากแถวเหล่านี้ยังต่าง -0\.01/);
  assert.match(why.subtotal[1], /หลังหักแถวที่ไม่ได้นำเข้า: ในไฟล์รวมยอดจากตัวเลขที่ยังไม่ปัดเศษ/);
});

test("review #1: Excel percentage cells read as Excel shows them (0.1 -> 10%), line and bill discounts follow", async () => {
  const sheet = await load("percent-format.xlsx");
  assert.equal(sheet.rows[1][3], "10%");
  assert.equal(sheet.rows[2][3], "12.5%");
  assert.equal(sheet.rows[5][3], "5%"); // custom format 0" "%
  assert.equal(sheet.rows[1][2], "1000"); // plain numbers unchanged
  const { mapping, by, items, totals } = run(sheet);
  assert.equal(M.colName(mapping.discount_percent), "D");
  assert.equal(by[2].item.discount_amount, "200.00");
  assert.equal(by[3].item.discount_amount, "100.00");
  assert.equal(by[2].diff, undefined); // 2 × 1000 − 10% = 1800 as in the file
  assert.equal(items.length, 3);
  assert.deepEqual(totals.discount, { value: "225", rowNo: 6, percent: "5" });
  assert.equal(totals.gross.value, "4500");
  assert.equal(totals.subtotal.value, "4275");
  assert.equal(totals.total.value, "4574.25");
  const disc = M.percentOf(sat("4500"), totals.discount.percent);
  const t = previewTotals({ vat_mode: "exclusive", vat_rate: "7", discount_amount: (Number(disc) / 100).toFixed(2) }, items);
  assert.deepEqual([t.gross, t.subtotal, t.vat, t.total], [4500, 4275, 299.25, 4574.25]);
});

test("review #3: document totals stay inside this table (last row, and never past its grand total)", () => {
  const rows = [
    ["รายการ", "จำนวน", "ราคาต่อหน่วย", "จำนวนเงิน"],
    ["งาน ก", "1", "100", "100"],
    ["", "", "รวม", "100"],
    ["", "", "รวมทั้งสิ้น", "107"],
    [],
    ["ตารางอื่น (ทดสอบ)"],
    ["", "", "ส่วนลด 10%", "50"],
    ["", "", "ภาษีมูลค่าเพิ่ม", "35"],
  ];
  const map = { description: 0, quantity: 1, unit_price: 2, line_total: 3 };
  // a grand total ends the search: the other table's discount and VAT are not used
  let parsed = M.buildRows(rows, 0, map);
  let d = M.findDocumentTotals(rows, 0, map, parsed);
  assert.deepEqual([d.subtotal?.rowNo, d.total?.rowNo, d.discount, d.vat], [3, 4, undefined, undefined]);
  // no grand total: the chosen last row is the end
  const noTotal = rows.filter((_, i) => i !== 3);
  const opts = { rowTo: 2 }; // 0-based: header, item, "รวม"
  parsed = M.buildRows(noTotal, 0, map, opts);
  d = M.findDocumentTotals(noTotal, 0, map, parsed, opts);
  assert.deepEqual([d.subtotal?.rowNo, d.discount, d.vat, d.total], [3, undefined, undefined, undefined]);
  // without the last row the later table would leak in (what the fix prevents)
  const leak = M.findDocumentTotals(noTotal, 0, map, M.buildRows(noTotal, 0, map));
  assert.ok(leak.discount && leak.vat);
});
