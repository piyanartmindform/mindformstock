// Phase 2D reader comparison: the INVENTED documents from make-docs.mjs, read by each model through the app's own
// request/response code (src/lib/aiOpenAI.ts), scored against what is printed on them. REAL API CALLS, REAL COST.
//
//   node scripts/ai-eval/make-docs.mjs
//   node scripts/ai-eval/run.mjs [--budget 1.00] [--models gpt-6.1-terra,gpt-5.6-luna] [--cases 02-split-th,11-doc-arith-wrong]
//
// Key: OPENAI_API_KEY from .env.local, the owner's TEST key (separate from Production); never printed or written.
// Hard budget: before every call the worst-case cost of that call must fit under what is left; the run stops
// otherwise. Output (invented data only): test-results/ai-eval/out/*.json and test-results/ai-eval/report.md.
import { register } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";

register("../../tests/helpers/alias-hooks.mjs", import.meta.url);
const ai = await import("../../src/lib/aiOpenAI.ts");
const { aiResultToRows } = await import("../../src/lib/aiExtract.ts");
const { suggestHeaderRow, suggestMapping, buildRows, findDocumentTotals } = await import("../../src/lib/importMapping.ts");
const { CASES: ALL_CASES } = await import("./cases.mjs");

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const ONLY = arg("cases", "").split(",").filter(Boolean);
const CASES = ONLY.length ? ALL_CASES.filter((c) => ONLY.includes(c.id)) : ALL_CASES;
const BUDGET = Number(arg("budget", "1.00"));
const DRY = process.argv.includes("--dry");
// --rescore: score the answers saved by the last real run again, no call
const RESCORE = process.argv.includes("--rescore");
const MODELS = arg("models", "gpt-6.1-terra,gpt-5.6-luna").split(",");
if (!(BUDGET > 0 && BUDGET <= 1)) throw new Error("budget must be > 0 and <= 1.00 USD (owner approval D4)");
for (const m of MODELS) if (!ai.MODEL_PRICES[m]) throw new Error(`no price for ${m}`);

const envFile = new URL("../../.env.local", import.meta.url);
const key = existsSync(envFile)
  ? (readFileSync(envFile, "utf8").match(/^OPENAI_API_KEY=(.*)$/m)?.[1] ?? "").trim().replace(/^["']|["']$/g, "")
  : "";
if (!key && !DRY && !RESCORE) throw new Error("OPENAI_API_KEY (the TEST key) is not set in .env.local");
const env = { OPENAI_API_KEY: key, OPENAI_BASE_URL: "https://api.openai.com/v1" };

const DOCS = new URL("../../test-results/ai-eval/docs/", import.meta.url);
const OUT = new URL("../../test-results/ai-eval/out/", import.meta.url);
mkdirSync(OUT, { recursive: true });

// ---- scoring ----------------------------------------------------------------------------------------------------
const NUMS = ["quantity", "unit_price", "material_unit_price", "labour_unit_price", "discount_amount", "discount_percent", "line_total"];
const dec = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).replace(/,/g, "").trim();
  if (/^[-–—]$/.test(s)) return null; // a printed dash copied as text = no figure
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s).toFixed(4) : `bad:${s}`;
};
const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
function cmpNum(truth, got, bucket, tally) {
  const t = dec(truth), g = dec(got);
  const b = (tally[bucket] ??= { ok: 0, n: 0, invented: 0, missed: 0, wrong: 0 });
  if (t === null && g === null) return;
  b.n++;
  if (t === g) b.ok++;
  else if (t === null) b.invented++;
  else if (g === null) b.missed++;
  else b.wrong++;
}
function score(c, res) {
  const t = c.truth;
  const tally = {};
  const items = res?.items ?? [];
  const issues = [];
  for (let i = 0; i < t.items.length; i++) {
    const a = t.items[i], b = items[i] ?? {};
    for (const k of NUMS) {
      const bucket = k === "material_unit_price" || k === "labour_unit_price" ? "material_labour" : k === "quantity" ? "quantity" : k.startsWith("discount") ? "discount" : "price_amount";
      const before = JSON.stringify(tally[bucket] ?? {});
      cmpNum(a[k], b[k], bucket, tally);
      if (JSON.stringify(tally[bucket]) !== before && dec(a[k]) !== dec(b[k])) issues.push(`line ${i + 1} ${k}: printed ${a[k] ?? "—"} / read ${b[k] ?? "—"}`);
    }
    const d = (tally.thai_text ??= { ok: 0, n: 0 });
    d.n++;
    if (norm(a.description) === norm(b.description)) d.ok++;
    else issues.push(`line ${i + 1} description: "${norm(b.description).slice(0, 60)}"`);
    const g = (tally.section ??= { ok: 0, n: 0 });
    if (a.group_name) {
      g.n++;
      if (norm(a.group_name) === norm(b.group_name)) g.ok++;
    }
  }
  if (items.length !== t.items.length) issues.push(`lines: printed ${t.items.length} / read ${items.length}`);
  for (const k of ["gross", "discount", "discount_percent", "subtotal", "vat", "total"]) {
    const before = JSON.stringify(tally.totals ?? {});
    cmpNum(t.totals[k], res?.totals?.[k], k === "vat" ? "vat" : "totals", tally);
    if (JSON.stringify(tally[k === "vat" ? "vat" : "totals"] ?? {}) !== before && dec(t.totals[k]) !== dec(res?.totals?.[k]))
      issues.push(`total ${k}: printed ${t.totals[k] ?? "—"} / read ${res?.totals?.[k] ?? "—"}`);
  }
  const v = (tally.vat ??= { ok: 0, n: 0, invented: 0, missed: 0, wrong: 0 });
  v.n++;
  if (res?.header?.vat_mode === t.header.vat_mode) v.ok++;
  else {
    v.wrong++;
    issues.push(`vat_mode: ${t.header.vat_mode} / read ${res?.header?.vat_mode}`);
  }
  cmpNum(t.header.vat_rate, res?.header?.vat_rate, "vat", tally);
  // privacy: the invented customer must not appear in the output
  const leak = /ลูกค้าสมมติ|Sample Customer|Test Person|ทดสอบ ตัวอย่าง|000-000-0000/.test(JSON.stringify(res ?? {}));
  // through the app's own review: does every printed total match what the system computes, and is any row flagged?
  let review = null;
  if (res) {
    const rows = aiResultToRows(res);
    const h = suggestHeaderRow(rows);
    const map = suggestMapping(rows[h]);
    const parsed = buildRows(rows, h, map);
    const tot = findDocumentTotals(rows, h, map, parsed);
    review = { items: parsed.filter((p) => p.item).length, flagged: parsed.filter((p) => p.kind === "invalid" || p.diff !== undefined).map((p) => p.rowNo), totalFound: tot.total?.value ?? null };
  }
  return { tally, issues, leak, review };
}

// ---- run --------------------------------------------------------------------------------------------------------
let spent = 0;
const runs = [];
outer: for (const c of CASES) {
  const kind = c.photo ? "image" : "pdf";
  const file = new URL(`${c.id}.${c.photo ? "jpg" : "pdf"}`, DOCS);
  const bytes = readFileSync(file);
  const pages = kind === "pdf" ? ai.countPdfPages(bytes) : 1;
  if (pages < 1) throw new Error(`${c.id}: page count unknown, not sent (same rule as the app)`);
  for (const model of MODELS) {
    const reserve = ai.reserveUsd(model, kind, pages);
    if (spent + reserve > BUDGET) {
      console.log(`STOP: ${c.id}/${model} could cost up to $${reserve.toFixed(4)}; spent $${spent.toFixed(4)} of $${BUDGET}`);
      break outer;
    }
    const req = ai.buildRequest({ model, kind, mime: kind === "pdf" ? "application/pdf" : "image/jpeg", base64: bytes.toString("base64"), docType: c.id.includes("supplier") ? "supplier_quote" : "sales_quote" });
    const t0 = Date.now();
    // --dry: no call; the expected answer is scored against itself (checks the scoring, costs nothing)
    const saved = new URL(`${c.id}.${model}.json`, OUT);
    const out = RESCORE
      ? JSON.parse(readFileSync(saved, "utf8"))
      : DRY
      ? { ok: true, result: ai.toAiResult({ ...c.truth, header: { ...c.truth.header }, items: c.truth.items.map((i) => ({ item_code: null, uncertain: null, ...i })), notes: [] }), usage: { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }, cost: 0 }
      : await ai.readWithOpenAI(req, env);
    const ms = RESCORE ? out.ms : Date.now() - t0;
    const cost = out.cost ?? reserve; // unknown usage: count the worst case
    spent += cost;
    const s = out.ok ? score(c, out.result) : null;
    runs.push({ case: c.id, model, ok: out.ok, error: out.ok ? null : out.error, ms, cost, usage: out.usage, pages, score: s });
    writeFileSync(new URL(`${c.id}.${model}.json`, OUT), JSON.stringify({ ok: out.ok, error: out.ok ? null : out.error, usage: out.usage, cost, ms, result: out.ok ? out.result : null, score: s }, null, 2));
    console.log(`${c.id.padEnd(22)} ${model.padEnd(14)} ${out.ok ? "ok " : "ERR"} ${String(ms).padStart(6)} ms  $${cost.toFixed(4)}  ${out.ok ? `${s.issues.length} issue(s)` : out.error}`);
  }
}

// ---- report -----------------------------------------------------------------------------------------------------
const BUCKETS = [
  ["price_amount", "ราคา/จำนวนเงินรายการ"], ["quantity", "จำนวน"], ["material_labour", "ค่าวัสดุ/ค่าแรง"], ["discount", "ส่วนลด"],
  ["vat", "VAT (โหมด อัตรา ยอด)"], ["totals", "ยอดรวม (ก่อนส่วนลด/ส่วนลดท้ายบิล/ก่อน VAT/สุทธิ)"], ["thai_text", "รายละเอียดรายการตรงทุกตัวอักษร"], ["section", "หมวดงาน"],
];
const lines = [`# Phase 2D — เทียบโมเดล (เอกสารสมมติ ${CASES.length} ฉบับ)`, "", `วันที่ ${new Date().toISOString().slice(0, 10)} · งบ $${BUDGET.toFixed(2)} · ใช้จริง $${spent.toFixed(4)}`, ""];
lines.push("| หัวข้อ | " + MODELS.join(" | ") + " |", "|---|" + MODELS.map(() => "---|").join(""));
const agg = (model, bucket) => {
  const a = { ok: 0, n: 0, invented: 0, missed: 0, wrong: 0 };
  for (const r of runs.filter((r) => r.model === model && r.ok)) for (const k of Object.keys(a)) a[k] += r.score.tally[bucket]?.[k] ?? 0;
  return a;
};
for (const [b, label] of BUCKETS)
  lines.push(`| ${label} | ` + MODELS.map((m) => { const a = agg(m, b); return a.n ? `${((a.ok / a.n) * 100).toFixed(1)}% (${a.ok}/${a.n})${a.invented ? ` · เติมเอง ${a.invented}` : ""}${a.wrong ? ` · ผิด ${a.wrong}` : ""}${a.missed ? ` · ว่าง ${a.missed}` : ""}` : "—"; }).join(" | ") + " |");
const per = (m, f) => runs.filter((r) => r.model === m).map(f);
lines.push(
  `| เอกสารที่ทุกตัวเลขถูก | ` + MODELS.map((m) => `${per(m, (r) => r.ok && r.score.issues.filter((i) => !i.includes("description")).length === 0).filter(Boolean).length}/${per(m, () => 1).length}`).join(" | ") + " |",
  `| อ่านไม่สำเร็จ | ` + MODELS.map((m) => per(m, (r) => !r.ok).filter(Boolean).length).join(" | ") + " |",
  `| ข้อมูลลูกค้าหลุดในผล | ` + MODELS.map((m) => per(m, (r) => r.ok && r.score.leak).filter(Boolean).length).join(" | ") + " |",
  `| ค่าใช้จ่ายเฉลี่ย/ฉบับ | ` + MODELS.map((m) => { const c = per(m, (r) => r.cost); return c.length ? `$${(c.reduce((a, b) => a + b, 0) / c.length).toFixed(4)}` : "—"; }).join(" | ") + " |",
  `| เวลาเฉลี่ย/ฉบับ | ` + MODELS.map((m) => { const c = per(m, (r) => r.ms); return c.length ? `${(c.reduce((a, b) => a + b, 0) / c.length / 1000).toFixed(1)} วิ` : "—"; }).join(" | ") + " |",
  "",
  "ถูก = ตรงกับที่พิมพ์ในเอกสารทุกหลัก · เติมเอง = เอกสารไม่ได้พิมพ์ค่านั้นแต่ผลมีตัวเลข · ว่าง = เอกสารพิมพ์แต่ผลว่าง",
  "",
  "## รายฉบับ",
  "",
  "| เอกสาร | โมเดล | ผล | เวลา | $ | ระบบตรวจ (แถวที่แจ้ง) | จุดที่ไม่ตรง |",
  "|---|---|---|---|---|---|---|",
);
for (const r of runs)
  lines.push(`| ${r.case} | ${r.model} | ${r.ok ? "อ่านได้" : "ล้มเหลว"} | ${(r.ms / 1000).toFixed(1)} วิ | ${r.cost.toFixed(4)} | ${r.ok ? (r.score.review.flagged.length ? `แจ้ง ${r.score.review.flagged.join(", ")}` : "ไม่มี") : "—"} | ${r.ok ? r.score.issues.slice(0, 6).join("; ").replace(/\|/g, "/") || "—" : r.error} |`);
writeFileSync(new URL("../../test-results/ai-eval/report.md", import.meta.url), lines.join("\n") + "\n");
console.log(`\nspent $${spent.toFixed(4)} of $${BUDGET} · report: test-results/ai-eval/report.md`);
