// Unit tests: Phase 2D real reader (src/lib/aiOpenAI.ts) with RECORDED/INVENTED responses — no network, no cost.
//   node --test tests/aiOpenAI.test.mjs
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { readFileSync } from "node:fs";

register("./helpers/alias-hooks.mjs", import.meta.url);
const ai = await import("../src/lib/aiOpenAI.ts");
const { aiResultToRows, aiDoubts } = await import("../src/lib/aiExtract.ts");
const { suggestHeaderRow, suggestMapping, buildRows, findDocumentTotals } = await import("../src/lib/importMapping.ts");
const { previewTotals } = await import("../src/lib/quotations.ts");

function review(result) {
  const rows = aiResultToRows(result);
  const h = suggestHeaderRow(rows);
  const map = suggestMapping(rows[h]);
  const parsed = buildRows(rows, h, map);
  return { rows, h, map, parsed, items: parsed.filter((r) => r.item).map((r) => r.item), totals: findDocumentTotals(rows, h, map, parsed) };
}
const usage = (i, o, c = 0) => ({ input_tokens: i, output_tokens: o, total_tokens: i + o, input_tokens_details: { cached_tokens: c }, output_tokens_details: { reasoning_tokens: 0 } });
const reply = (obj, u = usage(9000, 3000)) => ({
  status: "completed",
  output: [{ type: "reasoning", summary: [] }, { type: "message", content: [{ type: "output_text", text: JSON.stringify(obj) }] }],
  usage: u,
});
const item = (o) => ({ item_code: null, group_name: null, unit: null, quantity: null, unit_price: null, material_unit_price: null, labour_unit_price: null, discount_amount: null, discount_percent: null, line_total: null, uncertain: null, ...o });
const header = (o = {}) => ({ doc_no: null, doc_date: null, valid_until: null, supplier_name: null, currency: "THB", vat_mode: "exclusive", vat_rate: "7", ...o });
const totals = (o = {}) => ({ gross: null, discount: null, discount_percent: null, subtotal: null, vat: null, total: null, ...o });

// Invented quotation: Thai, sections, multi-line description, material/labour split, % line discount, bill discount,
// VAT 7%. Every figure below is made up and consistent.
//   1) ฝ้าเพดาน 20 ตร.ม. x (วัสดุ 350 + แรง 150 = 500)          = 10,000.00
//   2) ผนังกั้นห้อง 2 ชุด x 12,500.00 ลด 10%                      = 22,500.00
//   3) ค่าขนส่ง เหมา 1 งาน 1,500.00                               =  1,500.00
//   gross 34,000.00 · ส่วนลดท้ายบิล 5% 1,700.00 · after 32,300.00 · VAT 2,261.00 · total 34,561.00
const THAI_SPLIT = {
  header: header({ doc_no: "QT-TEST-001", doc_date: "2026-12-01" }),
  items: [
    item({ group_name: "งานฝ้า", description: "ฝ้าเพดานยิปซัม 9 มม.\nโครงซีลาย", unit: "ตร.ม.", quantity: "20", material_unit_price: "350.00", labour_unit_price: "150.00", line_total: "10000.00" }),
    item({ group_name: "งานผนัง", description: "ผนังกั้นห้อง", unit: "ชุด", quantity: "2", unit_price: "12500.00", discount_percent: "10", line_total: "22500.00" }),
    item({ group_name: "อื่น ๆ", description: "ค่าขนส่ง (เหมา)", unit: "งาน", quantity: "1", unit_price: "1,500.00", line_total: "1500.00" }),
  ],
  totals: totals({ gross: "34000.00", discount: "1700.00", discount_percent: "5", subtotal: "32300.00", vat: "2261.00", total: "34561.00" }),
  notes: [],
};

test("prices: cost from usage (cached input cheaper), reserve is the worst case and grows with pages", () => {
  assert.equal(ai.costUsd("gpt-6.1-terra", { input_tokens: 1_000_000, output_tokens: 0, cached_tokens: 0 }), 1);
  assert.equal(ai.costUsd("gpt-6.1-terra", { input_tokens: 0, output_tokens: 1_000_000, cached_tokens: 0 }), 5);
  assert.equal(ai.costUsd("gpt-6.1-terra", { input_tokens: 1_000_000, output_tokens: 0, cached_tokens: 1_000_000 }), 0.05);
  assert.equal(ai.costUsd("gpt-5.6-luna", { input_tokens: 9000, output_tokens: 4000, cached_tokens: 0 }), 0.0066);
  const r2 = ai.reserveUsd("gpt-6.1-terra", "pdf", 2), r10 = ai.reserveUsd("gpt-6.1-terra", "pdf", 10);
  assert.ok(r2 < r10 && r10 < 0.2, `${r2} ${r10}`);
  assert.ok(ai.reserveUsd("gpt-6.1-terra", "pdf", 2) >= ai.costUsd("gpt-6.1-terra", { input_tokens: 9000, output_tokens: 16000, cached_tokens: 0 }));
  assert.ok(ai.reserveUsd("gpt-5.6-luna", "image", 1) < ai.reserveUsd("gpt-6.1-terra", "image", 1));
});

test("model: default gpt-6.1-terra; OPENAI_MODEL picks another priced model; an unpriced model is refused", () => {
  assert.equal(ai.readerModel({}), "gpt-6.1-terra");
  assert.equal(ai.readerModel({ OPENAI_MODEL: "gpt-5.6-luna" }), "gpt-5.6-luna");
  assert.equal(ai.readerModel({ OPENAI_MODEL: "gpt-unknown" }), null);
});

test("PDF pages: the page tree's count, confirmed by the page objects, also in compressed object streams", () => {
  const enc = (t) => new TextEncoder().encode(t);
  const pdf = (count, leaves) => enc("%PDF-1.7\n1 0 obj << /Type /Pages /Kids [] /Count " + count + " >>\nendobj\n" + Array.from({ length: leaves }, () => "<< /Type /Page /Parent 1 0 R >>\n").join(""));
  assert.equal(ai.countPdfPages(pdf(3, 3)), 3);
  // an edited file keeps older page objects: more objects than the tree says -> the tree's count
  assert.equal(ai.countPdfPages(pdf(2, 5)), 2);
  // pages inside a compressed object stream (Chrome/Word/MuPDF style) are counted too
  const inner = deflateSync(Buffer.from("<< /Type /Page /Parent 2 0 R >> << /Type /Page /Parent 2 0 R >> << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>"));
  const objstm = Buffer.concat([Buffer.from("%PDF-1.7\n5 0 obj\n<< /Type /ObjStm /N 3 /First 10 /Filter /FlateDecode /Length " + inner.length + " >>\nstream\n"), inner, Buffer.from("\nendstream\nendobj\n")]);
  assert.equal(ai.countPdfPages(objstm), 2);
  // real files written by MuPDF (object streams) and by a plain writer
  assert.equal(ai.countPdfPages(readFileSync("tests/fixtures/documents/objstm-2pages.pdf")), 2);
  assert.equal(ai.countPdfPages(readFileSync("tests/fixtures/documents/supplier-quote-3pages.pdf")), 3);
});

test("PDF pages UNKNOWN (0, the file is then not sent): hidden, unreadable, missing or not a PDF", () => {
  const enc = (t) => new TextEncoder().encode(t);
  // the tree says 4 pages but only 2 page objects can be seen: the rest are somewhere this reader can't open
  assert.equal(ai.countPdfPages(enc("%PDF-1.7\n<< /Type /Pages /Count 4 >>\n<< /Type /Page >>\n<< /Type /Page >>\n")), 0);
  // page objects but no page tree count
  assert.equal(ai.countPdfPages(enc("%PDF-1.7 /Type/Page/Parent")), 0);
  // an empty page tree (tests/fixtures/documents/drawing.pdf)
  assert.equal(ai.countPdfPages(readFileSync("tests/fixtures/documents/drawing.pdf")), 0);
  // an object stream that can't be opened: broken data, a predictor (DecodeParms), another filter
  const stream = (dict, data) => Buffer.concat([Buffer.from("%PDF-1.7\n1 0 obj << /Type /Pages /Count 1 >>\n<< /Type /Page >>\n5 0 obj\n" + dict + "\nstream\n"), data, Buffer.from("\nendstream\nendobj\n")]);
  assert.equal(ai.countPdfPages(stream("<< /Type /ObjStm /Filter /FlateDecode >>", Buffer.from("not zlib"))), 0);
  assert.equal(ai.countPdfPages(stream("<< /Type /ObjStm /Filter /FlateDecode /DecodeParms << /Predictor 12 >> >>", deflateSync(Buffer.from("x")))), 0);
  assert.equal(ai.countPdfPages(stream("<< /Type /ObjStm /Filter /LZWDecode >>", Buffer.from("x"))), 0);
  // a stream with no end, and something that is not a PDF at all
  assert.equal(ai.countPdfPages(enc("%PDF-1.7\n<< /Type /Pages /Count 1 >>\n<< /Type /Page >>\n5 0 obj\n<< /Type /ObjStm >>\nstream\nabc")), 0);
  assert.equal(ai.countPdfPages(readFileSync("tests/fixtures/documents/not-really.pdf")), 0);
  // ordinary content streams (fonts, images, page text) are skipped, not a reason to stop
  assert.equal(ai.countPdfPages(stream("<< /Length 3 /Filter /DCTDecode >>", Buffer.from("jpg"))), 1);
});

test("cost shown to the admin: usual range per page from measured reads, always below the reserve", () => {
  for (const m of Object.keys(ai.MODEL_PRICES)) {
    const t = ai.typicalUsdPerPage(m);
    assert.ok(t.low > 0 && t.low < t.high, m);
    assert.ok(t.high < ai.reserveUsd(m, "pdf", 1), m);
  }
  // the measured short-page reads (scripts/ai-eval, 21 Dec 2026) fall inside or under the range
  assert.ok(ai.costUsd("gpt-6.1-terra", { input_tokens: 2604, output_tokens: 367, cached_tokens: 0 }) <= ai.typicalUsdPerPage("gpt-6.1-terra").low * 1.01);
  // a dense 2-page read measured at USD 0.026 is inside 2 pages' range
  const terra = ai.typicalUsdPerPage("gpt-6.1-terra");
  assert.ok(0.026 >= terra.low * 2 && 0.026 <= terra.high * 2);
});

test("request: store=false, strict JSON schema, low reasoning, output cap, only the file + fixed text", () => {
  const r = ai.buildRequest({ model: "gpt-6.1-terra", kind: "pdf", mime: "application/pdf", base64: "QUJD", docType: "sales_quote" });
  assert.equal(r.store, false);
  assert.equal(r.text.format.type, "json_schema");
  assert.equal(r.text.format.strict, true);
  assert.deepEqual(r.reasoning, { effort: "low" });
  assert.equal(r.max_output_tokens, ai.MAX_OUTPUT_TOKENS);
  const [file, text] = r.input[0].content;
  assert.equal(file.type, "input_file");
  assert.equal(file.file_data, "data:application/pdf;base64,QUJD");
  assert.equal(file.filename, "document.pdf"); // never the real name (it may hold a customer name)
  // even a caller that passes the real name can't get it into the request
  const named = ai.buildRequest({ model: "gpt-6.1-terra", kind: "pdf", mime: "application/pdf", fileName: "Quote ACME-Customer.pdf", base64: "QUJD", docType: "sales_quote" });
  assert.deepEqual(named, r);
  assert.equal(text.type, "input_text");
  assert.match(r.instructions, /NEVER calculate/);
  assert.match(r.instructions, /Do not guess/);
  const img = ai.buildRequest({ model: "gpt-5.6-luna", kind: "image", mime: "image/png", base64: "QUJD", docType: "supplier_quote" });
  assert.deepEqual(img.input[0].content[0], { type: "input_image", image_url: "data:image/png;base64,QUJD", detail: "high" });
  assert.match(img.input[0].content[1].text, /supplier/);
});

test("schema is valid for strict mode: every object lists all its properties as required, no extras allowed", () => {
  const walk = (s, path) => {
    if (s.type === "object" || (Array.isArray(s.type) && s.type.includes("object"))) {
      assert.equal(s.additionalProperties, false, path);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), path);
      for (const [k, v] of Object.entries(s.properties)) walk(v, `${path}.${k}`);
    }
    if (s.items) walk(s.items, `${path}[]`);
  };
  walk(ai.RESULT_SCHEMA, "$");
  // no field for customer data
  assert.doesNotMatch(JSON.stringify(ai.RESULT_SCHEMA.properties.header.properties), /customer|address|phone|tax/i);
});

test("Thai quotation with material/labour, % line discount, bill discount and VAT: every total matches, no row flagged", () => {
  const out = ai.parseResponse("gpt-6.1-terra", 200, reply(THAI_SPLIT));
  assert.equal(out.ok, true);
  assert.equal(out.cost, ai.costUsd("gpt-6.1-terra", { input_tokens: 9000, output_tokens: 3000, cached_tokens: 0 }));
  assert.equal(out.result.items[2].unit_price, "1500.00"); // thousands separator removed, digits unchanged
  const { map, parsed, items, totals: t } = review(out.result);
  assert.ok(map.material_unit_price !== undefined && map.labour_unit_price !== undefined, JSON.stringify(map));
  assert.ok(map.discount_percent !== undefined, JSON.stringify(map));
  assert.equal(items.length, 3);
  assert.deepEqual(parsed.filter((p) => p.kind === "invalid" || p.diff !== undefined), []);
  assert.equal(items[0].material_unit_price, "350.00");
  assert.equal(items[0].labour_unit_price, "150.00");
  assert.equal(items[0].unit_price, "500.00");
  assert.match(items[0].description, /ฝ้าเพดานยิปซัม 9 มม\.\nโครงซีลาย/);
  assert.equal(items[0].group_name, "งานฝ้า");
  assert.deepEqual(
    { g: t.gross?.value, d: t.discount?.value, p: t.discount?.percent, s: t.subtotal?.value, v: t.vat?.value, tt: t.total?.value },
    { g: "34000.00", d: "1700.00", p: "5", s: "32300.00", v: "2261.00", tt: "34561.00" },
  );
  const sys = previewTotals({ vat_mode: "exclusive", vat_rate: "7", discount_amount: "1700.00" }, items);
  assert.deepEqual([sys.subtotal, sys.vat, sys.total], [32300, 2261, 34561]);
});

test("a wrong printed figure is kept as printed and flagged on its row — never corrected", () => {
  const bad = structuredClone(THAI_SPLIT);
  bad.items[1].line_total = "25000.00"; // printed without the 10% discount
  const out = ai.parseResponse("gpt-6.1-terra", 200, reply(bad));
  assert.equal(out.result.items[1].line_total, "25000.00");
  const { parsed } = review(out.result);
  const row = parsed.find((p) => p.rowNo === 3);
  assert.ok(row.diff !== undefined && row.note, String(row.note));
});

test("a value the reader could not read stays empty and is listed as a doubt with its row", () => {
  const r = structuredClone(THAI_SPLIT);
  r.items[1].unit_price = null;
  r.items[1].uncertain = "ราคาต่อหน่วยอ่านไม่ชัด";
  const out = ai.parseResponse("gpt-6.1-terra", 200, reply(r));
  assert.equal(out.result.items[1].unit_price, "");
  assert.deepEqual(aiDoubts(out.result), [{ rowNo: 3, text: "ราคาต่อหน่วยอ่านไม่ชัด" }]);
  // the review never accepts that row silently: the price worked back from the amount does not give the printed amount
  const row = review(out.result).parsed.find((p) => p.rowNo === 3);
  assert.ok(row.kind === "invalid" || row.diff !== undefined, String(row.note));
});

test("VAT-inclusive and no-VAT documents keep their mode; a non-number stays text for the review to flag", () => {
  const inc = ai.parseResponse("gpt-5.6-luna", 200, reply({ ...THAI_SPLIT, header: header({ vat_mode: "inclusive" }) }));
  assert.equal(inc.result.header.vat_mode, "inclusive");
  const none = ai.parseResponse("gpt-5.6-luna", 200, reply({ ...THAI_SPLIT, header: header({ vat_mode: "none", vat_rate: null }) }));
  assert.equal(none.result.header.vat_mode, "none");
  const odd = structuredClone(THAI_SPLIT);
  odd.items[0].quantity = "2O"; // letter O read instead of zero
  const out = ai.parseResponse("gpt-5.6-luna", 200, reply(odd));
  assert.equal(out.result.items[0].quantity, "2O");
  assert.equal(review(out.result).parsed.find((p) => p.rowNo === 2).kind, "invalid");
});

test("failures: HTTP error, incomplete, refusal, bad JSON, no usage — each a clear message; usage kept for cost", () => {
  const e429 = ai.parseResponse("gpt-6.1-terra", 429, { error: { message: "Rate limit" } });
  assert.equal(e429.ok, false);
  assert.match(e429.error, /429/);
  // refused before any work: no cost (not the reserve)
  for (const s of [400, 401, 413, 429]) assert.equal(ai.parseResponse("gpt-6.1-terra", s, { error: { message: "x" } }).cost, 0);
  const inc = ai.parseResponse("gpt-6.1-terra", 200, { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [], usage: usage(5000, 16000) });
  assert.equal(inc.ok, false);
  assert.match(inc.error, /ยาวเกินไป/);
  assert.equal(inc.cost, ai.costUsd("gpt-6.1-terra", { input_tokens: 5000, output_tokens: 16000, cached_tokens: 0 }));
  const ref = ai.parseResponse("gpt-6.1-terra", 200, { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }], usage: usage(10, 1) });
  assert.match(ref.error, /ปฏิเสธ/);
  const junk = ai.parseResponse("gpt-6.1-terra", 200, { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "{oops" }] }], usage: usage(10, 1) });
  assert.match(junk.error, /JSON/);
  const nouse = ai.parseResponse("gpt-6.1-terra", 200, { ...reply(THAI_SPLIT), usage: undefined });
  assert.equal(nouse.ok, false);
});

test("HTTP 5xx: without usage the cost is unknown (null -> the reserve stays counted); with usage it is the real cost", () => {
  for (const s of [500, 502, 503, 504, 529])
    for (const body of [null, {}, { error: { message: "x" } }, { usage: null }]) {
      const r = ai.parseResponse("gpt-6.1-terra", s, body);
      assert.deepEqual([r.ok, r.usage, r.cost], [false, null, null], `${s}`);
    }
  const known = ai.parseResponse("gpt-6.1-terra", 500, { error: { message: "x" }, usage: usage(2604, 367) });
  assert.equal(known.cost, 0.004439);
});

test("errors: nothing the provider wrote reaches the message (stored and shown)", async () => {
  const LEAK = "LEAK-sk-proj-abc org-123 ACME";
  const bodies = [
    ...[400, 401, 403, 404, 413, 429, 500, 503].map((s) => [s, { error: { message: LEAK, code: LEAK, type: LEAK, param: LEAK } }]),
    [200, { status: "incomplete", incomplete_details: { reason: LEAK }, output: [], usage: usage(10, 1) }],
    [200, { status: "failed", error: { message: LEAK, code: LEAK }, output: [], usage: usage(10, 1) }],
    [200, { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: LEAK }] }], usage: usage(10, 1) }],
    [200, { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: LEAK }] }], usage: usage(10, 1) }],
  ];
  for (const [s, body] of bodies) {
    const r = ai.parseResponse("gpt-6.1-terra", s, body);
    assert.equal(r.ok, false);
    assert.ok(r.error.length > 0);
    assert.doesNotMatch(JSON.stringify(r), /LEAK|sk-|org-|ACME/, `HTTP ${s}`);
  }
  // a network failure's own text (host, address) is not passed on either
  const req = ai.buildRequest({ model: "gpt-6.1-terra", kind: "pdf", mime: "application/pdf", base64: "QUJD", docType: "sales_quote" });
  const down = await ai.readWithOpenAI(req, { OPENAI_API_KEY: "k" }, async () => { throw new TypeError(LEAK); });
  assert.doesNotMatch(JSON.stringify(down), /LEAK/);
});

test("call: one POST to <base>/responses with the key, no retry; network error and timeout reported", async () => {
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(reply(THAI_SPLIT)), { status: 200 });
  };
  const req = ai.buildRequest({ model: "gpt-6.1-terra", kind: "pdf", mime: "application/pdf", base64: "QUJD", docType: "sales_quote" });
  const ok = await ai.readWithOpenAI(req, { OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: "http://127.0.0.1:9/v1/" }, fake);
  assert.equal(ok.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:9/v1/responses");
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-key");
  assert.equal(JSON.parse(calls[0].init.body).store, false);
  const down = await ai.readWithOpenAI(req, { OPENAI_API_KEY: "k" }, async () => {
    throw new TypeError("fetch failed");
  });
  assert.deepEqual([down.ok, down.cost], [false, null]);
  const slow = await ai.readWithOpenAI(req, { OPENAI_API_KEY: "k" }, async () => {
    const e = new Error("aborted");
    e.name = "AbortError";
    throw e;
  });
  assert.match(slow.error, /หมดเวลา/);
  // no answer: unknown whether billed -> null, so the database keeps the reserve counted
  assert.equal(slow.cost, null);
});

test("commercial terms are kept apart from reading problems; a result without terms still reads", () => {
  const r = ai.parseResponse("gpt-6.1-terra", 200, reply({ ...THAI_SPLIT, notes: ["มุมล่างขวาเลือน"], terms: ["มัดจำ 50%", "  ", "ยืนราคา 30 วัน"] }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.result.notes, ["มุมล่างขวาเลือน"]);
  assert.deepEqual(r.result.terms, ["มัดจำ 50%", "ยืนราคา 30 วัน"]);
  assert.deepEqual(ai.toAiResult(THAI_SPLIT).terms, []);
  assert.ok(ai.RESULT_SCHEMA.required.includes("terms"));
  assert.match(ai.INSTRUCTIONS, /not problems: put them in "terms"/);
  // the reader still reports figures on the document that disagree (it lost this when "notes" was narrowed too far)
  assert.match(ai.INSTRUCTIONS, /printed figures that do not agree/);
});
