// Renders the INVENTED quotations in cases.mjs to PDF (and photo-like JPEG for the "photo" cases) with Chromium, so
// Thai text is shaped exactly as in a real document. Output: test-results/ai-eval/docs/ (git-ignored).
//   node scripts/ai-eval/make-docs.mjs
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { CASES, money } from "./cases.mjs";

const OUT = new URL("../../test-results/ai-eval/docs/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const fmt = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n) => (Number.isInteger(n) ? String(n) : String(n));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");

function html(c) {
  const en = !!c.english;
  const L = en
    ? { no: "No.", desc: "Description", qty: "Qty", unit: "Unit", price: "Unit price", disc: "Discount", amount: "Amount", mat: "Material", lab: "Labour", per: "Unit price", amt: "Amount", total: "Total",
        gross: "Total", billDisc: "Discount", after: "Total after discount", sub: "Sub total", vat: `VAT ${c.rate}%`, grand: "Grand total", to: "To", date: "Date", docNo: "No." }
    : { no: "ลำดับ", desc: "รายการ", qty: "จำนวน", unit: "หน่วย", price: "ราคาต่อหน่วย", disc: "ส่วนลด", amount: "จำนวนเงิน", mat: "ค่าวัสดุ", lab: "ค่าแรงงาน", per: "ราคาต่อหน่วย", amt: "จำนวนเงิน", total: "รวมค่าวัสดุและค่าแรง",
        gross: "รวมเป็นเงิน", billDisc: c.billPct ? `ส่วนลดพิเศษ ${c.billPct}%` : "ส่วนลดพิเศษ", after: "ยอดหลังหักส่วนลด", sub: c.vat === "inclusive" ? "ราคาก่อนภาษีมูลค่าเพิ่ม" : "รวมเป็นเงิน", vat: `ภาษีมูลค่าเพิ่ม ${c.rate}%`,
        grand: c.vat === "inclusive" ? "รวมทั้งสิ้น (รวมภาษีมูลค่าเพิ่มแล้ว)" : "รวมทั้งสิ้น", to: "เรียน", date: "วันที่", docNo: "เลขที่" };
  const hasDisc = c.ls.some((l) => l.pct || l.disc);
  const head = c.split
    ? `<tr><th rowspan=2>${L.no}</th><th rowspan=2>${L.desc}</th><th rowspan=2>${L.qty}</th><th rowspan=2>${L.unit}</th><th colspan=2>${L.mat}</th><th colspan=2>${L.lab}</th><th rowspan=2>${L.total}</th></tr>
       <tr><th>${L.per}</th><th>${L.amt}</th><th>${L.per}</th><th>${L.amt}</th></tr>`
    : `<tr><th>${L.no}</th><th>${L.desc}</th><th>${L.qty}</th><th>${L.unit}</th><th>${L.price}</th>${hasDisc ? `<th>${L.disc}</th>` : ""}<th>${L.amount}</th></tr>`;
  const cols = c.split ? 9 : hasDisc ? 7 : 6;
  let n = 0, group = null, body = "";
  for (const l of c.ls) {
    if (l.group !== group) {
      group = l.group;
      if (group) body += `<tr class=sec><td></td><td colspan=${cols - 1}><b>${esc(group)}</b></td></tr>`;
    }
    n++;
    const p = (v) => (v === null ? "-" : fmt(v));
    if (c.split)
      body += `<tr><td class=c>${n}</td><td>${esc(l.description)}</td><td class=r>${qty(l.quantity)}</td><td class=c>${esc(l.unit)}</td>
        <td class=r>${fmt(l.split[0])}</td><td class=r>${fmt(l.split[0] * l.quantity)}</td><td class=r>${fmt(l.split[1])}</td><td class=r>${fmt(l.split[1] * l.quantity)}</td><td class=r>${fmt(l.total)}</td></tr>`;
    else
      body += `<tr><td class=c>${n}</td><td>${esc(l.description)}</td><td class=r>${qty(l.quantity)}</td><td class=c>${esc(l.unit)}</td><td class=r>${p(l.unitPrice)}</td>
        ${hasDisc ? `<td class=r>${l.pct ? `${l.pct}%` : l.disc ? fmt(l.disc) : ""}</td>` : ""}<td class=r>${p(l.total)}</td></tr>`;
  }
  const P = c.printed;
  const tot = [];
  if (P.billDisc) tot.push([L.gross, P.gross], [L.billDisc, P.billDisc], [L.after, P.after]);
  else if (c.vat === "exclusive") tot.push([L.sub, P.subtotal]);
  if (c.vat === "inclusive") tot.push([L.sub, P.subtotal], [L.vat, P.vat], [L.grand, P.total]);
  else if (c.vat === "exclusive") tot.push([L.vat, P.vat], [L.grand, P.total]);
  else tot.push([L.grand, P.total]);
  const cur = c.currency && c.currency !== "THB" ? ` (${c.currency})` : en ? "" : " (บาท)";
  return `<!doctype html><html><head><meta charset=utf-8><style>
    body{font-family:"Leelawadee UI","Tahoma",sans-serif;font-size:12px;margin:28px 34px;color:#111}
    h1{font-size:20px;text-align:center;margin:6px 0 12px} .top{display:flex;justify-content:space-between;gap:20px}
    table{width:100%;border-collapse:collapse;margin-top:12px} th,td{border:1px solid #444;padding:4px 6px;vertical-align:top}
    th{background:#eee} .r{text-align:right;white-space:nowrap} .c{text-align:center} tr.sec td{background:#f6f6f6}
    .tot{width:52%;margin-left:auto} .tot td{border:none;border-bottom:1px solid #ccc} .sign{margin-top:36px;display:flex;justify-content:space-between}
    ${c.photo ? "html{background:#d9d4c7} body{background:#fbfaf6;box-shadow:0 0 12px #777;transform:rotate(-1.1deg);filter:blur(0.35px) contrast(1.08)}" : ""}
  </style></head><body>
    <div class=top><div><b>${esc(c.issuer)}</b><br>${en ? "99 Example Road, Sample City (invented)" : "99/9 ถนนทดสอบ แขวงสมมติ เขตตัวอย่าง กรุงเทพฯ (ข้อมูลสมมติ)"}<br>${en ? "Tax ID" : "เลขประจำตัวผู้เสียภาษี"} 0000000000000</div>
      <div>${L.docNo} <b>${c.docNo}</b><br>${L.date} ${c.date}</div></div>
    <h1>${esc(c.title)}</h1>
    <div>${L.to}: ${en ? "Sample Customer Co., Ltd. (invented), Mr. Test Person, Tel. 000-000-0000" : "บริษัท ลูกค้าสมมติ จำกัด คุณทดสอบ ตัวอย่าง โทร 000-000-0000"}</div>
    <table><thead>${head}</thead><tbody>${body}</tbody></table>
    <table class=tot>${tot.map(([k, v]) => `<tr><td>${k}${cur}</td><td class=r><b>${fmt(v)}</b></td></tr>`).join("")}</table>
    <p>${en ? "Payment: 50% deposit, balance on delivery. Valid 30 days." : "เงื่อนไข: มัดจำ 50% ส่วนที่เหลือชำระเมื่อส่งมอบงาน ยืนราคา 30 วัน"}</p>
    <div class=sign><div>${en ? "Accepted by" : "ผู้อนุมัติสั่งซื้อ"} ....................</div><div>${en ? "Authorized signature" : "ผู้เสนอราคา"} ....................</div></div>
  </body></html>`;
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 1270 }, deviceScaleFactor: 1.6 });
for (const c of CASES) {
  await page.setContent(html(c), { waitUntil: "load" });
  if (c.photo) {
    const h = await page.evaluate(() => Math.ceil(document.body.getBoundingClientRect().bottom) + 40);
    const buf = await page.screenshot({ type: "jpeg", quality: 72, clip: { x: 0, y: 0, width: 900, height: h } });
    writeFileSync(new URL(`${c.id}.jpg`, OUT), buf);
  } else {
    writeFileSync(new URL(`${c.id}.pdf`, OUT), await page.pdf({ format: "A4", printBackground: true, margin: { top: "10mm", bottom: "10mm" } }));
  }
  writeFileSync(new URL(`${c.id}.truth.json`, OUT), JSON.stringify(c.truth, null, 2));
}
await browser.close();
console.log(`${CASES.length} invented documents in test-results/ai-eval/docs/`);
void money;
