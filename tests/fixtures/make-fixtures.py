# Generates the FAKE test files used by tests/sheetImport.test.mjs and tests/e2e/documents.spec.ts.
#   python tests/fixtures/make-fixtures.py
# Needs openpyxl (an independent XLSX writer, so the reader is not only tested against its own output).
# All names, numbers and companies are invented.
import struct
import zlib
from pathlib import Path

from openpyxl import Workbook

out = Path(__file__).parent / "documents"
out.mkdir(exist_ok=True)

# 1) A typical Thai quotation layout: title rows, header on row 4, a section heading, items, summary rows
wb = Workbook()
ws = wb.active
ws.title = "ใบเสนอราคา"
ws["A1"] = "บริษัท ตัวอย่างทดสอบ จำกัด"
ws["A2"] = "ใบเสนอราคา เลขที่ QT-FAKE-001"
ws.append([])
ws.append(["ลำดับ", "รหัสสินค้า", "รายการ", "จำนวน", "หน่วย", "ราคา/หน่วย", "จำนวนเงิน"])
ws.append([None, None, "งานเฟอร์นิเจอร์"])
ws.append([1, "D-160", "โต๊ะทำงาน 160 ซม. (สีขาว)", 4, "ตัว", 8500, 34000])
ws.append([2, "C-01", 'เก้าอี้ "Ergo" & พนักพิง', 4, "ตัว", 3250.5, 13002])
ws.append([None, None, "งานติดตั้ง"])
ws.append([3, None, "ค่าติดตั้งและขนส่ง", 1, "งาน", 3000, "=D9*F9"])  # formula: no cached value in openpyxl
ws.append([4, "X-9", "รายการราคาผิด", 2, "ชุด", "สอบถาม", None])
ws.append([])
ws.append([None, None, "รวม", None, None, None, 50002])
ws.append([None, None, "VAT 7%", None, None, None, 3500.14])
ws.append([None, None, "รวมทั้งสิ้น", None, None, None, 53502.14])
notes = wb.create_sheet("หมายเหตุ")
notes["A1"] = "ยืนราคา 30 วัน"
wb.save(out / "quote-th.xlsx")

# 1b) Excel-style internals that openpyxl doesn't produce: shared strings (incl. rich-text runs, a phonetic run,
#     entities, xml:space), formulas WITH cached values, sparse rows/cells, absolute rel target, a boolean
import zipfile

ss = [
    "รหัส", "รายละเอียด", "จำนวน", "ราคาต่อหน่วย", "ส่วนลด",
    '<r><rPr><b/></rPr><t>ตู้</t></r><r><t xml:space="preserve"> เหล็ก &amp; ไม้</t></r><rPh sb="0" eb="1"><t>IGNORED</t></rPh>',
    "S-1", "ชั้นวาง &lt;มาตรฐาน&gt;",
]
sst = "".join(f"<si>{x}</si>" if x.startswith("<r>") else f"<si><t>{x}</t></si>" for x in ss)
sheet = (
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
    '<row r="2" spans="1:5"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" t="s"><v>2</v></c><c r="D2" t="s"><v>3</v></c><c r="E2" t="s"><v>4</v></c></row>'
    '<row r="3"><c r="B3" t="s" s="1"><v>5</v></c><c r="C3"><v>2</v></c><c r="D3"><f>1000*4.5</f><v>4500</v></c><c r="E3"/></row>'
    '<row r="5"><c r="A5" t="s"><v>6</v></c><c r="B5" t="s"><v>7</v></c><c r="C5"><v>1.5E-2</v></c><c r="D5" t="str"><f>"120"</f><v>120</v></c><c r="E5" t="b"><v>0</v></c></row>'
    "</sheetData></worksheet>"
)
with zipfile.ZipFile(out / "excel-style.xlsx", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
    z.writestr("xl/workbook.xml", '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="รายการ &amp; ราคา" sheetId="1" r:id="rId7"/></sheets></workbook>')
    z.writestr("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId7" Type="worksheet" Target="/xl/worksheets/data.xml"/></Relationships>')
    z.writestr("xl/sharedStrings.xml", f'<sst count="{len(ss)}">{sst}</sst>')
    z.writestr("xl/worksheets/data.xml", sheet)

# 2) The same items as CSV, UTF-8 with BOM, a quoted comma, no title rows
csv_rows = [
    "Code,Description,Qty,Unit,Unit Price,Amount",
    'D-160,"โต๊ะทำงาน 160 ซม., สีขาว",4,ตัว,"8,500.00","34,000.00"',
    'C-01,"เก้าอี้ ""Ergo""",4,ตัว,3250.50,13002.00',
    ",ค่าติดตั้ง,1,งาน,3000,3000",
]
(out / "quote-utf8.csv").write_bytes(b"\xef\xbb\xbf" + "\r\n".join(csv_rows).encode("utf-8") + b"\r\n")

# 3) Thai CSV saved by older Excel (Windows-874), semicolon separated
(out / "quote-cp874.csv").write_bytes("รายการ;จำนวน;ราคา\r\nตู้เอกสาร;2;4500\r\n".encode("cp874"))

# 4) A tiny valid PDF and PNG (stored only), and a text file pretending to be a PDF
(out / "drawing.pdf").write_bytes(
    b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n"
    b"trailer<</Root 1 0 R>>\n%%EOF\n"
)


def png(w, h, rgb):
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


(out / "site-photo.png").write_bytes(png(8, 8, (43, 158, 212)))
(out / "not-really.pdf").write_text("this is plain text, not a PDF\n", encoding="utf-8")
print("fixtures written to", out)
