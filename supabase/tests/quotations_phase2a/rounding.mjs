// UI preview vs database: the same inputs must give the same line totals and document totals.
// In-memory Postgres (PGlite); imports the form's own calculation from src/lib/quotations.ts (Node >= 22.18
// strips the TypeScript types). Never connects to any Supabase project.
//
//   node supabase/tests/quotations_phase2a/rounding.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { previewTotals, lineTotal, toScaled, scaledToString } from "../../../src/lib/quotations.ts";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const ADMIN = "00000000-0000-0000-0000-00000000000a";
const CUST_A = "11111111-0000-0000-0000-000000000001";

const db = new PGlite();
await db.exec(read("tests/projects_phase1/baseline.sql"));
await db.exec(read("migrations/20261219000000_projects_phase1.sql"));
await db.exec(read("migrations/20261220000000_quotations_phase2a.sql"));
await db.exec(`select set_config('test.uid', '${ADMIN}', false); set role authenticated;`);
const [{ id: project }] = (await db.query(`insert into projects_mf (customer_id, name) values ($1, 'rounding') returning id`, [CUST_A])).rows;

// deterministic pseudo-random numbers
let seed = 20261219;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const dec = (max, dp) => (rnd() * max).toFixed(dp);

// tricky values: exact halves at the rounding digit, many decimals, thousands separators
const PRICES = ["10.005", "0.015", "1234.565", "99.995", "0.005", "1,000.125", "33.333", "0.01", "7.775"];
const QTYS = ["3", "0.0005", "1.0005", "2.5", "0.333", "7", "1.2345", "12.0015"];
const RATES = ["7", "7.5", "3.33", "10", "0", "6.995"];

const sameMoney = (a, b) => Math.round(Number(a) * 100) === Math.round(Number(b) * 100);
const fails = [];
let cases = 0;

for (let n = 0; n < 300; n++) {
  const vat_mode = pick(["exclusive", "inclusive", "none"]);
  const raw = n % 2 === 0; // even cases: unrounded strings straight to the DB; odd: what the form sends
  const items = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => {
    const quantity = rnd() < 0.4 ? pick(QTYS) : dec(50, 3);
    const unit_price = rnd() < 0.4 ? pick(PRICES) : dec(20000, 3);
    const lineMax = (toScaled(quantity, 3) * toScaled(unit_price, 2)) / 1000n;
    const discount_amount = rnd() < 0.5 ? "" : (Number(lineMax) / 100 * rnd() * 0.5).toFixed(3);
    return { item_code: "", description: "x", group_name: "", unit: "", quantity, unit_price, discount_amount };
  });
  const usable = items.filter((i) => toScaled(i.quantity, 3) > 0n);
  if (!usable.length) continue;
  const gross = usable.reduce((s, i) => s + lineTotal(i), 0);
  const header = {
    vat_mode,
    vat_rate: pick(RATES),
    discount_amount: rnd() < 0.5 ? "" : (gross * rnd() * 0.3).toFixed(3),
  };
  const send = (v, dp) => (raw ? String(v).replace(/,/g, "") || "0" : scaledToString(toScaled(v, dp), dp));
  const ui = previewTotals(header, usable);
  let res;
  try {
    res = await db.query("select save_quotation_draft(null, $1, $2, $3::jsonb, $4::jsonb) r", [
      project,
      `ชุด ${n}`,
      JSON.stringify({ doc_no: `R-${n}`, vat_mode, vat_rate: send(header.vat_rate, 2), discount_amount: send(header.discount_amount, 2) }),
      JSON.stringify(usable.map((i) => ({ ...i, quantity: send(i.quantity, 3), unit_price: send(i.unit_price, 2), discount_amount: send(i.discount_amount, 2) }))),
    ]);
  } catch (e) {
    fails.push({ n, error: e.message, items: usable, header });
    continue;
  }
  cases++;
  const id = res.rows[0].r.id;
  const q = (await db.query("select gross_amount, subtotal, vat_amount, total from quotations_mf where id = $1", [id])).rows[0];
  const lines = (await db.query("select line_total from quotation_items_mf where quotation_id = $1 order by line_no", [id])).rows;
  const lineDiff = usable.findIndex((i, k) => !sameMoney(lineTotal(i), lines[k].line_total));
  if (
    lineDiff !== -1 ||
    !sameMoney(ui.gross, q.gross_amount) ||
    !sameMoney(ui.subtotal, q.subtotal) ||
    !sameMoney(ui.vat, q.vat_amount) ||
    !sameMoney(ui.total, q.total)
  ) {
    fails.push({ n, raw, ui, db: q, lineDiff, items: usable, header });
  }
}

// a few hand-checked values
const hand = [
  [{ quantity: "3", unit_price: "10.005", discount_amount: "" }, 30.03], // price stored 10.01
  [{ quantity: "1.0005", unit_price: "100", discount_amount: "" }, 100.1], // qty stored 1.001
  [{ quantity: "0.333", unit_price: "0.015", discount_amount: "" }, 0.01], // 0.333 * 0.02 = 0.00666
  [{ quantity: "1,000", unit_price: "1,000.125", discount_amount: "0.005" }, 1000130 - 0.01],
];
for (const [i, want] of hand) if (!sameMoney(lineTotal(i), want)) fails.push({ hand: i, got: lineTotal(i), want });
if (!sameMoney(previewTotals({ vat_mode: "inclusive", vat_rate: "7", discount_amount: "" }, [{ quantity: "1", unit_price: "100", discount_amount: "" }]).subtotal, 93.46))
  fails.push({ hand: "inclusive 100 @7% -> 93.46" });

console.log(`${cases} random quotations compared (UI preview vs database), ${hand.length + 1} hand-checked values`);
if (fails.length) {
  console.log(`FAIL ${fails.length}`);
  console.log(JSON.stringify(fails.slice(0, 5), null, 1));
  process.exit(1);
}
console.log("PASS all equal");
