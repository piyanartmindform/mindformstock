# Generates the FAKE files for the Smart Import tests (tests/smartImport.test.mjs, tests/e2e/smart-import.spec.ts).
#   python tests/fixtures/make-smart-fixtures.py
# All names, numbers and companies are invented. The BOQ copies only the LAYOUT of a real two-level BOQ
# (merged headers, material/labour columns, internal cost columns to the right), never its content.
from pathlib import Path

from openpyxl import Workbook

out = Path(__file__).parent / "documents"
out.mkdir(exist_ok=True)

# 1) BOQ: header on rows 11-12 (merged), A-K is the quotation, L-P are internal cost columns, sections in B,
#    codes in C, description in D, a continuation line, totals, notes and payment terms below.
wb = Workbook()
ws = wb.active
ws.title = "ชั้น 9"
ws["K1"] = "บริษัท ทดสอบสมมติ จำกัด"
ws["K2"] = "99/9 ถนนทดสอบ เขตสมมติ กรุงเทพฯ"
ws["K3"] = "เลขประจำตัวผู้เสียภาษี : 0000000000000"
ws["A4"] = "ใบเสนอราคา"
ws["B5"], ws["C5"], ws["J5"], ws["K5"] = "เรียน :", "ผู้จัดการฝ่ายจัดซื้อ (ทดสอบ)", "ใบเสนอราคาเลขที่", "QT-FAKE-BOQ-01"
ws["B6"], ws["C6"], ws["J6"], ws["K6"] = "บริษัท/หน่วยงาน", "บริษัท ลูกค้าสมมติ จำกัด", "วันที่ :", "2026-12-01"
ws["B7"], ws["C7"] = "โครงการ :", "ครุภัณฑ์ทดสอบ ชั้น 9"
ws["O8"], ws["P8"] = "Mark up", 0.15
head = {"A11": "ลำดับ", "B11": "รายการ", "E11": "จำนวน", "F11": "หน่วย", "G11": "ค่าวัสดุ", "I11": "ค่าแรงงาน",
        "K11": "รวมค่าวัสดุ และ ค่าแรงงาน", "M11": "ค่าวัสดุ", "O11": "ค่าวัสดุ",
        "G12": "ราคาต่อหน่วย", "H12": "จำนวนเงิน", "I12": "ราคาต่อหน่วย", "J12": "จำนวนเงิน",
        "M12": "ราคาต่อหน่วย", "N12": "จำนวนเงิน", "O12": "ราคาต่อหน่วย", "P12": "จำนวนเงิน"}
for k, v in head.items():
    ws[k] = v
for rng in ["A11:A12", "B11:D12", "E11:E12", "F11:F12", "G11:H11", "I11:J11", "K11:K12", "M11:N11", "O11:P11"]:
    ws.merge_cells(rng)

def item(row, code, desc, qty, unit, mat, lab, cost):
    ws.append([None, None, code, desc, qty, unit, mat, mat * qty, lab, lab * qty, (mat + lab) * qty, None,
               cost, cost * qty, round(cost * 1.15, 2), round(cost * 1.15, 2) * qty])

ws.append([1, "SS-01 ( R )"])                                                        # row 13
item(14, "SF-101", "โต๊ะสแตนเลส 150 ซม.", 1, "ชุด", 42699.5, 8756, 37130)              # 51,455.50
item(15, None, "โต๊ะสแตนเลส 90 ซม.", 2, "ชุด", 13984, 1342, 12160)                    # 30,652.00
ws.append([None, None, None, "- ขนาด 90x60x85 ซม. สแตนเลส 304"])                       # row 16 continuation
ws.append([2, "SS-02 ( L )"])                                                        # row 17
item(18, "SF-201", "ตู้แขวนผนัง", 3, "ตู้", 8462.35, 1105.15, 7358.56)                 # 28,702.50
ws.append([])
ws.append([None, None, None, "ราคารวม", None, None, None, 128070.05, None, 15742.45, 110810.00000000001])  # row 20
ws.append([None, None, None, "ภาษีมูลค่าเพิ่ม (VAT 7%)", None, None, None, None, None, None, 7756.700000000001])
ws.append([None, None, None, "ราคารวมภาษีมูลค่าเพิ่ม", None, None, None, None, None, None, 118566.7])
ws.append([])
ws.append(["หมายเหตุ", "- วัสดุตามที่ระบุในแบบ (ข้อความทดสอบ)"])
ws.append(["เงื่อนไขการชำระเงิน"])
ws.append([None, "งวดที่ 1 (30%): เมื่อสั่งซื้อ"])
ws.append([None, "งวดที่ 2 (70%): เมื่อส่งมอบ"])
ws.append(["ผู้เสนอราคา", None, None, None, None, None, None, "ผู้อนุมัติ"])
wb.save(out / "boq-2row.xlsx")

# 2) Lump-sum lines, line discounts in % and baht, a bill discount, prices including VAT (CSV)
csv = """รายการ,จำนวน,หน่วย,ราคา/หน่วย,ส่วนลด (%),ส่วนลด,จำนวนเงิน
งานตกแต่งภายใน,,,,,,
ค่าออกแบบ,เหมา,,,,,15000
โต๊ะประชุม 10 ที่นั่ง,2,ตัว,24500,10%,,44100
เก้าอี้สำนักงาน,10,ตัว,3200,,500,31500
ค่าขนส่งและติดตั้ง,1,งาน,,,,8000
,,,,,,
,,,รวมเป็นเงิน,,,98600.00
,,,ส่วนลดพิเศษ 5%,,,4930.00
,,,ยอดหลังหักส่วนลด,,,93670.00
,,,ภาษีมูลค่าเพิ่ม 7% (รวมในราคาแล้ว),,,6127.94
,,,รวมทั้งสิ้น,,,93670.00
"""
(out / "lump-percent.csv").write_text(csv, encoding="utf-8")

# 3) Supplier quote (USD) with one-row material / labour headers, no VAT
sup = """Item,Description,Qty,Unit,Material/Unit,Labour/Unit,Amount
F-01,Steel frame 160,10,set,120.50,15.00,1355.00
F-02,Desk top laminate,10,pc,80.25,0,802.50
,Total,,,,,2157.50
"""
(out / "supplier-split.csv").write_text(sup, encoding="utf-8")

# 4) Rounding: unit prices with 3 decimals, line amounts and totals summed unrounded like Excel shows them
rnd = """รายการ,จำนวน,ราคาต่อหน่วย,จำนวนเงิน
แผ่นไม้อัด,3,333.333,999.999
บานพับ,7,12.345,86.415
,,รวม,1086.41
,,VAT 7%,76.05
,,รวมทั้งสิ้น,1162.46
"""
(out / "rounding.csv").write_text(rnd, encoding="utf-8")
# 5) A schedule-style sheet written by a tool that prefixes every XML element (<x:row>, <x:c>) and uses absolute
#    relationship targets; "กลุ่มวัสดุ" is a text column, "มูลค่าก่อน VAT" is the line amount; one template row of 0s,
#    one amount that does not divide by its quantity, and two amounts with 3 decimals summed unrounded.
import re, zipfile, io
wb = Workbook()
ws = wb.active
ws.title = "รายการ"
ws.append(["งวด", "รหัส", "รายการ", "จำนวน", "หน่วย", "กลุ่มวัสดุ", "มูลค่าก่อน VAT", "VAT 7%", "มูลค่ารวม VAT"])
ws.append([1, "A-01", "ผนังตกแต่ง", 2, "ชุด", "งานผนัง", 1000, 70, 1070])           # row 2
ws.append([1, "A-02", "ฝ้าเพดาน", 3, "ตร.ม.", "งานฝ้า", 100, 7, 107])              # row 3: 100 / 3 not exact
ws.append([2, "A-03", "บัวพื้น", 1, "งาน", "งานพื้น", 100.004, 7, 107.004])          # row 4
ws.append([2, "A-04", "บัวผนัง", 1, "งาน", "งานพื้น", 100.004, 7, 107.004])          # row 5
ws.append([None, None, None, None, None, None, 0, 0, 0])                            # row 6: template row
ws.append([None, None, "รวม", None, None, None, 1300.01, None, None])                 # row 7
buf = io.BytesIO()
wb.save(buf)
src = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
with zipfile.ZipFile(out / "prefixed.xlsx", "w", zipfile.ZIP_DEFLATED) as z:
    for n in src.namelist():
        data = src.read(n).decode("utf-8") if n.endswith((".xml", ".rels")) else src.read(n)
        if n in ("xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/sharedStrings.xml"):
            data = re.sub(r"<(/?)(?!\?|!)([A-Za-z_][\w.-]*)(?=[\s>/])", r"<\1x:\2", data)
            data = re.sub(r"xmlns=", "xmlns:x=", data, count=1)
        if n == "xl/_rels/workbook.xml.rels":
            data = re.sub(r'Target="(?!/)', 'Target="/xl/', data)
        z.writestr(n, data)
print("written")
