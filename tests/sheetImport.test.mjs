// Unit tests: spreadsheet reading (src/lib/sheet.ts) and column mapping (src/lib/importMapping.ts).
//   node --test tests/sheetImport.test.mjs
// Fixtures are fake files from tests/fixtures/make-fixtures.py (openpyxl + an Excel-style hand-built file).
import { register } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

register("./helpers/alias-hooks.mjs", import.meta.url);
import { deflateRawSync } from "node:zlib";
const { readXlsx, parseCsv, decodeText, readSpreadsheet, SheetError, MAX_ROWS, MAX_COLS, MAX_CELL_CHARS, MAX_SHEETS } = await import("../src/lib/sheet.ts");
const { suggestHeaderRow, suggestMapping, buildRows, parseNumber, colName, excelNumberText, numberHint, findDocumentTotals } = await import(
  "../src/lib/importMapping.ts"
);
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
  assert.deepEqual(sheet.rows[4], ["S-1", "ชั้นวาง <มาตรฐาน>", "0.015", "120", "FALSE"]); // number cell as Excel shows it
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
  assert.match(byRow[10].note, /ราคาต่อหน่วย "สอบถาม" อ่านเป็นตัวเลขไม่ได้/);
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

// ---- PR #7 review: numbers never silently change ----------------------------------------------------------------
test("numbers: a comma is a thousands separator only in groups of three; decimal commas are refused, not x100", () => {
  assert.equal(parseNumber("12,50"), null); // was 1250
  assert.equal(parseNumber("1,25"), null);
  assert.equal(parseNumber("1,2345"), null);
  assert.equal(parseNumber("1.234,56"), null); // European style
  assert.equal(parseNumber("12,50,000"), null);
  assert.equal(parseNumber("1,250"), "1250");
  assert.equal(parseNumber("1,234,567.89"), "1234567.89");
  assert.equal(parseNumber("(1,000)"), "-1000");
  assert.equal(parseNumber(".5"), "0.5");
  assert.equal(parseNumber("-0"), "0");
  assert.match(numberHint("12,50"), /จุดทศนิยม/);
  assert.match(numberHint("1.234,56"), /จุดทศนิยม/);
  assert.match(numberHint("1,2345"), /คั่นหลัก/);
});

test("numbers: scientific notation is expanded exactly (never through floating point, never 0)", () => {
  assert.equal(parseNumber("1.5E-2"), "0.015");
  assert.equal(parseNumber("1.2E+3"), "1200");
  assert.equal(parseNumber("2.5e-7"), "0.00000025");
  assert.equal(parseNumber("-2.5E-7"), "-0.00000025");
  assert.equal(parseNumber("1.23456789012345E+14"), "123456789012345");
  assert.equal(parseNumber("1,500E+3"), "1500000");
  assert.equal(parseNumber("1E+400"), null); // absurd exponent refused
});

test("XLSX number cells read as Excel shows them: 15 digits, binary noise removed, exponents expanded", () => {
  assert.equal(excelNumberText("0.30000000000000004"), "0.3");
  assert.equal(excelNumberText("1234.5600000000001"), "1234.56");
  assert.equal(excelNumberText("3250.5"), "3250.5");
  assert.equal(excelNumberText("1.5E-2"), "0.015");
  assert.equal(excelNumberText("1E-3"), "0.001");
  assert.equal(excelNumberText("1.2345678901234567E+20"), "123456789012346000000");
  assert.equal(excelNumberText("-4.5"), "-4.5");
  assert.equal(excelNumberText("abc"), "abc");
});

test("rows: unreadable or rounding-to-zero numbers are flagged on their row, valid ones imported exactly", () => {
  const rows = [
    ["d", "q", "p"],
    ["ราคาจุลภาค", "1", "12,50"],
    ["จำนวนเล็กมาก", "1E-4", "100"],
    ["ราคาเล็กมาก", "1", "4E-3"],
    ["แบบวิทยาศาสตร์", "2", "1.5E+3"],
    ["ใหญ่เกิน", "1", "1E+15"],
  ];
  const [comma, tinyQty, tinyPrice, sci, huge] = buildRows(rows, 0, { description: 0, quantity: 1, unit_price: 2 });
  assert.equal(comma.kind, "invalid");
  assert.match(comma.note, /"12,50" อ่านเป็นตัวเลขไม่ได้ — ดูเหมือนใช้ , เป็นจุดทศนิยม/);
  assert.match(tinyQty.note, /ปัดแล้วเป็น 0/);
  assert.match(tinyPrice.note, /ปัดแล้วเป็น 0/);
  assert.equal(sci.kind, "item");
  assert.equal(sci.item.unit_price, "1500");
  assert.match(huge.note, /ใหญ่เกินไป/);
});

// ---- PR #7 review: totals printed in the document ------------------------------------------------------------
test("document totals: read from the summary rows (label in any column, amount in the amount column or right-most)", async () => {
  const [sheet] = await readXlsx(fixture("quote-th.xlsx"));
  const map = suggestMapping(sheet.rows[3]);
  const parsed = buildRows(sheet.rows, 3, map);
  assert.deepEqual(findDocumentTotals(sheet.rows, 3, map, parsed), {
    subtotal: { value: "50002", rowNo: 12 },
    vat: { value: "3500.14", rowNo: 13 },
    total: { value: "53502.14", rowNo: 14 },
  });
  const other = [
    ["รายการ", "จำนวน", "ราคา"],
    ["รวมชุดโต๊ะ", "1", "100"], // an item that starts with "รวม" is not a total
    ["", "รวมเป็นเงิน", "1,000.00"],
    ["", "ภาษีมูลค่าเพิ่ม 7%", "70.00"],
    ["", "จำนวนเงินรวมทั้งสิ้น", "1,070.00"],
  ];
  const m2 = { description: 0, quantity: 1, unit_price: 2 };
  assert.deepEqual(findDocumentTotals(other, 0, m2, buildRows(other, 0, m2)), {
    subtotal: { value: "1000.00", rowNo: 3 },
    vat: { value: "70.00", rowNo: 4 },
    total: { value: "1070.00", rowNo: 5 },
  });
  assert.deepEqual(findDocumentTotals([["d", "p"], ["x", "1"]], 0, { description: 0, unit_price: 1 }, []), {});
});

// ---- PR #7 review: limits keep a huge or hostile file from freezing the page -----------------------------------
// minimal .xlsx writer (deflate, no CRC check needed by the reader)
function makeXlsx(sheets, { declaredSize } = {}) {
  const files = [
    ["xl/workbook.xml", `<workbook><sheets>${sheets.map((_, i) => `<sheet name="S${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`],
    ...sheets.map((xml, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet><sheetData>${xml}</sheetData></worksheet>`]),
  ];
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text);
    const comp = deflateRawSync(raw);
    const nameBuf = Buffer.from(name);
    const size = declaredSize ?? raw.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(size, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(size, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, comp);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}
const cell = (ref, v) => `<c r="${ref}"><v>${v}</v></c>`;
const strCell = (ref, s) => `<c r="${ref}" t="inlineStr"><is><t>${s}</t></is></c>`;

test("limits: formatted empty rows far down are ignored; data past the row limit is refused with a clear message", async () => {
  const ok = await readXlsx(makeXlsx([`<row r="1">${cell("A1", 1)}</row><row r="1048576" s="3" customFormat="1"/><row r="900000"><c r="B900000" s="2"/></row>`]));
  assert.equal(ok[0].rows.length, 1);
  await assert.rejects(readXlsx(makeXlsx([`<row r="1">${cell("A1", 1)}</row><row r="${MAX_ROWS + 1}">${cell(`A${MAX_ROWS + 1}`, 2)}</row>`])),
    (e) => e instanceof SheetError && /เกิน 2000 แถว/.test(e.message));
});

test("limits: columns past the limit and very long cells are cut, and the user is told", async () => {
  const far = colName(MAX_COLS + 5);
  const [sheet] = await readXlsx(makeXlsx([`<row r="1">${cell("A1", 1)}${cell(`${far}1`, 9)}${strCell("B1", "ก".repeat(MAX_CELL_CHARS + 50))}</row>`]));
  assert.equal(sheet.rows[0].length, 2);
  assert.equal(sheet.rows[0][1].length, MAX_CELL_CHARS);
  assert.ok(sheet.notes.some((n) => /เกินคอลัมน์ 60/.test(n)), sheet.notes.join());
  assert.ok(sheet.notes.some((n) => /ยาวเกิน 1000/.test(n)), sheet.notes.join());
  const csvNotes = [];
  const csv = parseCsv(`${"a,".repeat(70)}z\nx`, csvNotes);
  assert.equal(csv[0].length, MAX_COLS);
  assert.ok(csvNotes.some((n) => /เกินคอลัมน์/.test(n)));
});

test("limits: a zip bomb (tiny file, huge XML) stops while inflating, even when the zip lies about the size", async () => {
  const filler = `<row r="1">${cell("A1", 1)}</row>` + "<!--" + " ".repeat(20 * 1024 * 1024) + "-->";
  const honest = makeXlsx([filler]);
  assert.ok(honest.length < 200 * 1024, `fixture is ${honest.length} bytes`); // ~20 MB of XML in a tiny file
  await assert.rejects(readXlsx(honest), (e) => e instanceof SheetError && /มากเกินกว่าจะอ่าน/.test(e.message));
  await assert.rejects(readXlsx(makeXlsx([filler], { declaredSize: 100 })), (e) => e instanceof SheetError && /มากเกินกว่าจะอ่าน/.test(e.message));
});

test("limits: only the first sheets are read, all parts share one size budget", async () => {
  const many = Array.from({ length: MAX_SHEETS + 3 }, (_, i) => `<row r="1">${cell("A1", i)}</row>`);
  const sheets = await readXlsx(makeXlsx(many));
  assert.equal(sheets.length, MAX_SHEETS);
  assert.ok(sheets[0].notes.some((n) => /อ่านเฉพาะ 20 ชีตแรก/.test(n)));
  const big = `<row r="1">${cell("A1", 1)}</row><!--${" ".repeat(12 * 1024 * 1024)}-->`; // 12 MB each: under the part cap, over the total
  await assert.rejects(readXlsx(makeXlsx([big, big, big, big])), (e) => e instanceof SheetError);
});
