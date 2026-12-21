// INVENTED quotations for the Phase 2D reader comparison. Every company, person, item and number here is made up.
// Each case describes what is PRINTED on the document; the expected reader output ("truth") is derived from it.
// Layout features covered: Thai/English, sections, multi-line descriptions, material/labour columns, % and baht line
// discounts, bill discount, VAT exclusive/inclusive/none, lump sums, a line without a price, a document whose own
// arithmetic is wrong (the reader must copy it, not fix it), Buddhist-era date, 2-page document, photo-like scans.

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const money = (n) => r2(n).toFixed(2);

const I = (description, quantity, unit, price, o = {}) => ({ description, quantity, unit, price, ...o });
const S = (title) => ({ section: title });

function lines(spec) {
  let group = null;
  const out = [];
  for (const l of spec) {
    if (l.section) {
      group = l.section;
      continue;
    }
    const unitPrice = l.split ? l.split[0] + l.split[1] : l.price;
    const gross = unitPrice === null ? null : r2(l.quantity * unitPrice);
    const disc = l.pct ? r2((gross * l.pct) / 100) : l.disc ?? 0;
    const total = l.printedTotal ?? (gross === null ? null : r2(gross - disc));
    out.push({ ...l, group, unitPrice, gross, disc, total });
  }
  return out;
}

function make(c) {
  const ls = lines(c.lines);
  const gross = r2(ls.reduce((s, l) => s + (l.total ?? 0), 0));
  const billDisc = c.billPct ? r2((gross * c.billPct) / 100) : c.billDisc ?? 0;
  const after = r2(gross - billDisc);
  let subtotal, vat, total;
  if (c.vat === "exclusive") {
    subtotal = after;
    vat = r2((after * c.rate) / 100);
    total = r2(subtotal + vat);
  } else if (c.vat === "inclusive") {
    total = after;
    subtotal = r2((after * 100) / (100 + c.rate));
    vat = r2(total - subtotal);
  } else {
    subtotal = after;
    vat = 0;
    total = after;
  }
  const printed = { gross, billDisc, after, subtotal, vat, total, ...(c.printedTotals ?? {}) };
  const split = ls.some((l) => l.split);
  const truth = {
    header: { doc_no: c.docNo, vat_mode: c.vat, vat_rate: c.vat === "none" ? null : String(c.rate), currency: c.currency ?? "THB" },
    items: ls.map((l) => ({
      description: l.description,
      group_name: l.group,
      quantity: String(l.quantity),
      unit: l.unit,
      unit_price: l.split || l.unitPrice === null ? null : money(l.unitPrice),
      material_unit_price: l.split ? money(l.split[0]) : null,
      labour_unit_price: l.split ? money(l.split[1]) : null,
      discount_percent: l.pct ? String(l.pct) : null,
      discount_amount: !l.pct && l.disc ? money(l.disc) : null,
      line_total: l.total === null ? null : money(l.total),
    })),
    totals: {
      gross: billDisc ? money(printed.gross) : null,
      discount: billDisc ? money(printed.billDisc) : null,
      discount_percent: c.billPct ? String(c.billPct) : null,
      subtotal: c.vat === "none" && !billDisc ? null : money(billDisc && c.vat === "none" ? printed.after : printed.subtotal),
      vat: c.vat === "none" ? null : money(printed.vat),
      total: money(printed.total),
    },
  };
  // a "none" document with a bill discount prints its after-discount amount as the total too
  if (c.vat === "none" && billDisc) truth.totals.subtotal = null;
  return { ...c, ls, split, printed, truth };
}

export const CASES = [
  make({
    id: "01-basic-th", title: "ใบเสนอราคา", issuer: "บริษัท ทดสอบเฟอร์นิเจอร์ จำกัด", docNo: "QT-EV-0101", date: "1 ธันวาคม 2569",
    vat: "exclusive", rate: 7,
    lines: [I("โต๊ะทำงานขาเหล็ก 120x60 ซม.", 4, "ตัว", 4500), I("เก้าอี้สำนักงานพนักพิงสูง", 4, "ตัว", 3290), I("ตู้เอกสารบานเลื่อน", 2, "ใบ", 5850.5)],
  }),
  make({
    id: "02-split-th", title: "ใบเสนอราคา (ค่าวัสดุ / ค่าแรง)", issuer: "หจก. ทดสอบตกแต่งภายใน", docNo: "QT-EV-0202", date: "3 ธ.ค. 2569",
    vat: "exclusive", rate: 7,
    lines: [
      S("งานฝ้าเพดาน"),
      I("ฝ้าเพดานยิปซัมบอร์ด หนา 9 มม.\nโครงคร่าวซีลาย ฉาบรอยต่อเรียบ", 48, "ตร.ม.", null, { split: [285, 120] }),
      I("ช่องเซอร์วิสฝ้า 60x60 ซม.", 3, "ชุด", null, { split: [850, 250] }),
      S("งานผนัง"),
      I("ผนังเบา สมาร์ทบอร์ด 2 ด้าน", 22.5, "ตร.ม.", null, { split: [690, 310] }),
      I("ทาสีผนังภายใน 2 เที่ยว", 60, "ตร.ม.", null, { split: [55, 45] }),
    ],
  }),
  make({
    id: "03-discounts", title: "ใบเสนอราคา", issuer: "บริษัท ทดสอบออฟฟิศซัพพลาย จำกัด", docNo: "QT-EV-0303", date: "5 ธันวาคม 2569",
    vat: "exclusive", rate: 7, billPct: 5,
    lines: [
      I("ชุดโต๊ะประชุม 10 ที่นั่ง", 1, "ชุด", 38500, { pct: 10 }),
      I("เก้าอี้ประชุมหุ้มหนัง", 10, "ตัว", 2150, { disc: 1500 }),
      I("จอแสดงผล 65 นิ้ว พร้อมขาแขวน", 1, "ชุด", 27900),
      I("ค่าติดตั้งและเดินสาย", 1, "งาน", 3500),
    ],
  }),
  make({
    id: "04-vat-inclusive", title: "ใบเสนอราคา (ราคารวมภาษีมูลค่าเพิ่มแล้ว)", issuer: "ร้าน ทดสอบวัสดุก่อสร้าง", docNo: "QT-EV-0404", date: "8 ธ.ค. 2569",
    vat: "inclusive", rate: 7,
    lines: [I("กระเบื้องพื้น 60x60 ซม. เกรด A", 35, "กล่อง", 459), I("กาวซีเมนต์ปูกระเบื้อง 20 กก.", 18, "ถุง", 189), I("ยาแนว สีเทาอ่อน", 12, "ถุง", 75)],
  }),
  make({
    id: "05-no-vat-lump", title: "ใบเสนอราคา", issuer: "นายทดสอบ ช่างรับเหมา", docNo: "QT-EV-0505", date: "10 ธันวาคม 2569",
    vat: "none", rate: 0,
    lines: [I("รื้อถอนพื้นไม้เดิม พร้อมขนทิ้ง", 1, "เหมา", 12000), I("ปรับระดับพื้น", 1, "เหมา", 8500), I("ค่าขนส่งวัสดุ", 2, "เที่ยว", 1200)],
  }),
  make({
    id: "06-long-2pages", title: "ใบเสนอราคา", issuer: "บริษัท ทดสอบอุปกรณ์สำนักงาน จำกัด", docNo: "QT-EV-0606", date: "12 ธันวาคม 2569",
    vat: "exclusive", rate: 7,
    lines: Array.from({ length: 46 }, (_, i) =>
      I(`ชั้นวางเหล็กปรับระดับ รุ่น TS-${String(i + 1).padStart(2, "0")} ${3 + (i % 4)} ชั้น`, 1 + (i % 5), "ชุด", 1250 + i * 85.25),
    ),
  }),
  make({
    id: "07-supplier-usd", title: "QUOTATION", issuer: "Example Trading Co., Ltd. (invented)", docNo: "PI-EV-0707", date: "2026-12-02",
    vat: "none", rate: 0, currency: "USD", english: true,
    lines: [I("Steel desk frame 160 cm, black", 40, "set", 86.5), I("Melamine desktop 160x80, oak", 40, "pc", 42.75), I("Cable tray, 120 cm", 40, "pc", 6.2), I("Sea freight to Laem Chabang", 1, "lot", 650)],
  }),
  make({
    id: "08-supplier-split-en", title: "QUOTATION", issuer: "Sample Interiors Supply (invented)", docNo: "SQ-EV-0808", date: "2026-12-04",
    vat: "exclusive", rate: 7, english: true, billDisc: 2000,
    lines: [
      S("A. Partition"),
      I("Glass partition 10 mm, aluminium frame", 18, "sq.m", null, { split: [2650, 450] }),
      I("Glass door 90x210 cm with closer", 2, "set", null, { split: [9800, 1200] }),
      S("B. Flooring"),
      I("Vinyl plank 5 mm", 75, "sq.m", null, { split: [520, 90] }),
    ],
  }),
  make({
    id: "09-photo-split-th", title: "ใบเสนอราคา (ค่าวัสดุ / ค่าแรง)", issuer: "หจก. ทดสอบตกแต่งภายใน", docNo: "QT-EV-0909", date: "14 ธ.ค. 2569",
    vat: "exclusive", rate: 7, photo: true,
    lines: [
      S("งานไฟฟ้า"),
      I("เดินสายไฟ THW 2.5 ตร.มม. ร้อยท่อ", 120, "ม.", null, { split: [38, 22] }),
      I("ปลั๊กกราวด์คู่ พร้อมบ็อกซ์", 16, "จุด", null, { split: [240, 160] }),
      I("โคมดาวน์ไลท์ LED 12W", 24, "ชุด", null, { split: [310, 90] }),
    ],
  }),
  make({
    id: "10-photo-supplier-th", title: "ใบเสนอราคา", issuer: "บริษัท ทดสอบค้าส่ง จำกัด", docNo: "SQ-EV-1010", date: "15 ธันวาคม 2569",
    vat: "exclusive", rate: 7, photo: true,
    lines: [I("แผ่นไม้ปาร์ติเกิล 18 มม. 4x8 ฟุต", 60, "แผ่น", 535), I("ขอบ PVC 1 มม. ม้วน 100 ม.", 6, "ม้วน", 890, { pct: 5 }), I("บานพับถ้วย 35 มม.", 200, "ตัว", 18.5)],
  }),
  make({
    id: "11-doc-arith-wrong", title: "ใบเสนอราคา", issuer: "บริษัท ทดสอบเครื่องเรือน จำกัด", docNo: "QT-EV-1111", date: "16 ธันวาคม 2569",
    vat: "exclusive", rate: 7,
    // line 2 prints 21,000.00 although 6 x 3,600.00 = 21,600.00; totals printed from the wrong line
    lines: [I("ตู้ล็อกเกอร์ 12 ช่อง", 3, "ตู้", 7900), I("ม้านั่งยาว ไม้ยาง", 6, "ตัว", 3600, { printedTotal: 21000 }), I("ป้ายชื่อล็อกเกอร์", 36, "ชิ้น", 35)],
  }),
  make({
    id: "12-missing-price", title: "ใบเสนอราคา", issuer: "บริษัท ทดสอบระบบแสงสว่าง จำกัด", docNo: "QT-EV-1212", date: "18 ธ.ค. 2569",
    vat: "exclusive", rate: 7,
    lines: [I("โคมไฟแขวน รุ่น ทดสอบ-A", 8, "ชุด", 4200), I("หลอดไฟสำรอง (แถมฟรี ไม่คิดราคา)", 8, "หลอด", null), I("ค่าติดตั้งโคมไฟ", 8, "จุด", 350)],
  }),
];
