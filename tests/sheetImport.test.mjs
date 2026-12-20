// Unit tests: spreadsheet reading (src/lib/sheet.ts) and column mapping (src/lib/importMapping.ts).
//   node --test tests/sheetImport.test.mjs
// Fixtures are fake files from tests/fixtures/make-fixtures.py (openpyxl + an Excel-style hand-built file).
import { register } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

register("./helpers/alias-hooks.mjs", import.meta.url);
const { readXlsx, parseCsv, decodeText, readSpreadsheet, SheetError } = await import("../src/lib/sheet.ts");
const { suggestHeaderRow, suggestMapping, buildRows, parseNumber, colName } = await import("../src/lib/importMapping.ts");
const { previewTotals } = await import("../src/lib/quotations.ts");

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/documents/${name}`, import.meta.url)));

test("XLSX from openpyxl: sheets, inline strings, numbers, empty rows kept in place", async () => {
  const sheets = await readXlsx(fixture("quote-th.xlsx"));
  assert.deepEqual(sheets.map((s) => s.name), ["ใบเสนอราคา", "หมายเหตุ"]);
  const rows = sheets[0].rows;
  assert.equal(rows[0][0], "บริษัท ตัวอย่างทดสอบ จำกัด");
  assert.deepEqual(rows[2], []); // blank row 3 stays, so row numbers match Excel
  assert.deepEqual(rows[3], ["ลำดับ", "รหัสสินค้า", "รายการ", "จำนวน", "หน่วย", "ราคา/หน่วย", "จำนวนเงิน"]);
  assert.deepEqual(rows[5], ["1", "D-160", "โต๊ะทำงาน 160 ซม. (สีขาว)", "4", "ตัว", "8500", "34000"]);
  assert.equal(rows[6][2], 'เก้าอี้ "Ergo" & พนักพิง');
  assert.equal(rows[6][5], "3250.5");
  assert.equal(rows[8][6], ""); // formula without a cached value
  assert.equal(sheets[1].rows[0][0], "ยืนราคา 30 วัน");
});

test("XLSX like Excel writes it: shared strings, rich text, entities, cached formulas, sparse cells", async () => {
  const [sheet] = await readXlsx(fixture("excel-style.xlsx"));
  assert.equal(sheet.name, "รายการ & ราคา");
  assert.deepEqual(sheet.rows[0], []); // data starts on row 2
  assert.deepEqual(sheet.rows[1], ["รหัส", "รายละเอียด", "จำนวน", "ราคาต่อหน่วย", "ส่วนลด"]);
  assert.deepEqual(sheet.rows[2], ["", "ตู้ เหล็ก & ไม้", "2", "4500", ""]); // rich text joined, phonetic run dropped
  assert.deepEqual(sheet.rows[3], []);
  assert.deepEqual(sheet.rows[4], ["S-1", "ชั้นวาง <มาตรฐาน>", "1.5E-2", "120", "FALSE"]);
});

test("not an xlsx / broken zip gives a clear Thai error", async () => {
  await assert.rejects(readXlsx(fixture("drawing.pdf")), (e) => e instanceof SheetError && /\.xlsx/.test(e.message));
  const broken = fixture("quote-th.xlsx").slice(0, 2000);
  await assert.rejects(readXlsx(broken), SheetError);
});

test("CSV: BOM, quoted commas, escaped quotes, CRLF; Windows-874 Thai with semicolons", async () => {
  const [utf] = await readSpreadsheet("csv", fixture("quote-utf8.csv").buffer);
  assert.deepEqual(utf.rows[0], ["Code", "Description", "Qty", "Unit", "Unit Price", "Amount"]);
  assert.deepEqual(utf.rows[1], ["D-160", "โต๊ะทำงาน 160 ซม., สีขาว", "4", "ตัว", "8,500.00", "34,000.00"]);
  assert.equal(utf.rows[2][1], 'เก้าอี้ "Ergo"');
  assert.equal(utf.rows.length, 4);
  const thai = parseCsv(decodeText(fixture("quote-cp874.csv")));
  assert.deepEqual(thai, [["รายการ", "จำนวน", "ราคา"], ["ตู้เอกสาร", "2", "4500"]]);
  assert.deepEqual(parseCsv("a\tb\n1\t2"), [["a", "b"], ["1", "2"]]);
});

test("numbers: separators, baht sign, parentheses, scientific; text is refused", () => {
  assert.equal(parseNumber("1,234.50"), "1234.50");
  assert.equal(parseNumber("฿ 8,500"), "8500");
  assert.equal(parseNumber("1 234.5 บาท"), "1234.5");
  assert.equal(parseNumber("(500)"), "-500");
  assert.equal(parseNumber("1.5E-2"), "0.015");
  assert.equal(parseNumber(""), "");
  assert.equal(parseNumber("สอบถาม"), null);
  assert.equal(parseNumber("2 ชุด"), null);
});

test("suggested header row and mapping for the Thai layout (title rows above the table)", async () => {
  const [sheet] = await readXlsx(fixture("quote-th.xlsx"));
  const h = suggestHeaderRow(sheet.rows);
  assert.equal(h, 3);
  const m = suggestMapping(sheet.rows[h]);
  assert.deepEqual(m, { line_total: 6, unit_price: 5, quantity: 3, unit: 4, item_code: 1, description: 2 });
  assert.equal(colName(0), "A");
  assert.equal(colName(27), "AB");
});

test("rows -> items: heading rows become groups, summary rows skipped, bad price reported, totals compared", async () => {
  const [sheet] = await readXlsx(fixture("quote-th.xlsx"));
  const rows = buildRows(sheet.rows, 3, suggestMapping(sheet.rows[3]));
  const byRow = Object.fromEntries(rows.map((r) => [r.rowNo, r]));
  assert.equal(byRow[5].kind, "heading");
  assert.equal(byRow[6].item.group_name, "งานเฟอร์นิเจอร์");
  assert.equal(byRow[6].note, null); // 4 x 8500 = 34000 matches the file
  assert.equal(byRow[7].note, null); // 4 x 3250.5 = 13002 exactly
  assert.equal(byRow[9].item.group_name, "งานติดตั้ง");
  assert.equal(byRow[10].kind, "invalid");
  assert.match(byRow[10].note, /ราคาต่อหน่วยไม่ใช่ตัวเลข/);
  for (const n of [12, 13, 14]) assert.equal(byRow[n].kind, "summary");
  const items = rows.filter((r) => r.item).map((r) => r.item);
  assert.equal(items.length, 3);
  const t = previewTotals({ vat_mode: "exclusive", vat_rate: "7", discount_amount: "" }, items);
  assert.equal(t.subtotal, 50002);
  assert.equal(t.vat, 3500.14); // same VAT as the file's own summary row
});

test("rows -> items: user-chosen mapping without quantity uses 1; line discount; discount above value refused", () => {
  const rows = [["Item", "Price", "Less"], ["บริการ A", "1000", "100"], ["บริการ B", "50", "60"], ["", "10", ""]];
  const out = buildRows(rows, 0, { description: 0, unit_price: 1, discount_amount: 2 });
  const checked = buildRows([["d", "q", "p", "amt"], ["x", "3", "10.005", "30.00"]], 0, { description: 0, quantity: 1, unit_price: 2, line_total: 3 });
  assert.match(checked[0].note, /30\.00 ไม่ตรงกับที่คำนวณได้ 30\.03/); // price stored as 10.01
  assert.match(checked[0].note, /ราคามีทศนิยมเกิน 2 ตำแหน่ง/);
  assert.equal(out[0].item.quantity, "1");
  assert.equal(out[0].item.discount_amount, "100");
  assert.equal(out[1].kind, "invalid");
  assert.match(out[1].note, /ส่วนลดมากกว่ามูลค่ารายการ/);
  assert.equal(out[2].kind, "invalid");
  assert.match(out[2].note, /ไม่มีรายละเอียด/);
});
