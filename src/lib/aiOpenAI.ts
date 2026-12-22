// Phase 2D: the real reader. Sends ONE PDF/photo to the OpenAI Responses API and gets back the quotation's lines as
// printed. Server-only (the API key is read from process.env and never leaves the server).
//
// Rules the reader is held to (prompt + checks here + the review screen + the database):
//  - copy what is printed; never calculate, round, fill in or "fix" a number; a value it cannot read is null and the
//    line says why (uncertain). The review screen then checks qty x price vs the line amount and the totals, row by row.
//  - the WHOLE FILE is sent as it is, with everything printed on it (customer name, address, phone, tax ID, prices,
//    notes, signatures). The admin is told so and must tick to confirm before each read. Nothing else is added: no
//    project, customer record or user data from this system. store=false (OpenAI keeps no response for later
//    retrieval; abuse-monitoring logs up to 30 days, not used for training).
//  - cost: a worst case is reserved in the database before the call (ai_reserve_read), the real cost is stored after.
//    A PDF whose page count can't be read is not sent at all.
import { constants as zlibConstants, inflateSync } from "node:zlib";
import type { AiResult } from "./aiExtract";
import type { DocType } from "./documents";

// USD per 1M tokens (OpenAI pricing page, standard tier, 21 Dec 2026). A model not listed here can't be used: its
// cost could not be reserved or recorded.
export const MODEL_PRICES: Record<string, { input: number; cachedInput: number; output: number }> = {
  "gpt-6.1-terra": { input: 1.0, cachedInput: 0.05, output: 5.0 },
  "gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, output: 1.2 },
};
export const DEFAULT_MODEL = "gpt-6.1-terra";
export const MAX_OUTPUT_TOKENS = 16000; // visible output + reasoning; one quotation of ~200 lines fits well within it
// Reserve (worst case) per read. Measured on the invented test documents (scripts/ai-eval, 21 Dec 2026): prompt +
// schema ~1,300 tokens; a PDF page 1,300-3,000 (a dense 23-line page ~3,000); a photo ~1,300; output ~90 per line.
// The reserve stays well above that. It is an estimate, not a hard cap on input: a page denser than anything tested
// could cost more; the real cost is always what is stored (see ai_finish_read).
const PROMPT_TOKENS = 2000;
const TOKENS_PER_PDF_PAGE = 6000;
const TOKENS_PER_PHOTO = 16000;
export const READ_TIMEOUT_MS = 110_000;

export function readerModel(env: Record<string, string | undefined> = process.env): string | null {
  const m = (env.OPENAI_MODEL ?? "").trim() || DEFAULT_MODEL;
  return MODEL_PRICES[m] ? m : null;
}

export type Usage = { input_tokens: number; output_tokens: number; cached_tokens: number };
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
export function costUsd(model: string, u: Usage): number {
  const p = MODEL_PRICES[model];
  const cached = Math.min(u.cached_tokens, u.input_tokens);
  return round6(((u.input_tokens - cached) * p.input + cached * p.cachedInput + u.output_tokens * p.output) / 1e6);
}
// the most this read can cost: every page at the safe estimate, and the whole output allowance
export function reserveUsd(model: string, kind: "pdf" | "image", pages: number): number {
  const input = PROMPT_TOKENS + (kind === "pdf" ? pages * TOKENS_PER_PDF_PAGE : TOKENS_PER_PHOTO);
  return Math.max(0.0001, Math.ceil(costUsd(model, { input_tokens: input, output_tokens: MAX_OUTPUT_TOKENS, cached_tokens: 0 }) * 1e4) / 1e4);
}

// What a read usually costs, from the same measurements: a short 1-page quotation ~2,600 input + ~400 output tokens;
// a dense page ~3,600 + ~2,000. Shown to the admin as a range per page; the stored cost is always the real one.
export function typicalUsdPerPage(model: string): { low: number; high: number } {
  return {
    low: costUsd(model, { input_tokens: 2600, output_tokens: 400, cached_tokens: 0 }),
    high: costUsd(model, { input_tokens: 3600, output_tokens: 2000, cached_tokens: 0 }),
  };
}

// Page count without a PDF library. Returns 0 = UNKNOWN, and then the file is not sent (the cost and the page limit
// could not be checked). Known only when:
//  - every object stream (/ObjStm, how Chrome, Word and most current tools write PDFs) could be opened, and
//  - the page tree's own total (/Type /Pages ... /Count n, the largest one = the root) is found, and
//  - at least that many page objects (/Type /Page) are present.
// The result is the page tree's /Count (an older, larger tree from an edited file only over-counts: safe).
const PAGE_RE = /\/Type\s*\/Page(?![a-zA-Z])/g;
const PAGES_RE = /\/Type\s*\/Pages(?![a-zA-Z])/g;
// the << ... >> dictionary around position i (nested dictionaries skipped), or "" if unbalanced
function dictAround(t: string, i: number): string {
  let depth = 0;
  let from = -1;
  for (let k = i; k > 0; k--) {
    if (t[k] === ">" && t[k - 1] === ">") { depth++; k--; }
    else if (t[k] === "<" && t[k - 1] === "<") {
      if (depth === 0) { from = k - 1; break; }
      depth--; k--;
    }
  }
  if (from < 0) return "";
  depth = 0;
  for (let k = from; k < t.length - 1; k++) {
    if (t[k] === "<" && t[k + 1] === "<") { depth++; k++; }
    else if (t[k] === ">" && t[k + 1] === ">") {
      depth--; k++;
      if (depth === 0) return t.slice(from, k + 1);
    }
  }
  return "";
}
export function countPdfPages(bytes: Uint8Array): number {
  const buf = Buffer.from(bytes);
  const outer = buf.toString("latin1");
  if (!outer.startsWith("%PDF-")) return 0;
  const texts = [outer];
  const start = /(?<!end)stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = start.exec(outer))) {
    const dict = outer.slice(outer.lastIndexOf("obj", m.index), m.index);
    const end = outer.indexOf("endstream", m.index);
    if (end < 0) return 0;
    start.lastIndex = end + 9;
    if (!/\/Type\s*\/ObjStm/.test(dict)) continue; // content/image/font streams hold no page objects
    if (!/\/Filter\s*\/FlateDecode(?![a-zA-Z])/.test(dict) || /\/DecodeParms/.test(dict)) return 0;
    try {
      texts.push(inflateSync(buf.subarray(m.index + m[0].length, end), { finishFlush: zlibConstants.Z_SYNC_FLUSH }).toString("latin1"));
    } catch {
      return 0;
    }
  }
  let leaves = 0;
  let count = 0;
  for (const t of texts) {
    leaves += (t.match(PAGE_RE) ?? []).length;
    const re = new RegExp(PAGES_RE.source, "g");
    let p: RegExpExecArray | null;
    while ((p = re.exec(t))) {
      const c = /\/Count\s+(\d+)/.exec(dictAround(t, p.index));
      if (c) count = Math.max(count, Number(c[1]));
    }
  }
  return count > 0 && leaves >= count ? count : 0;
}

// ---- request ----------------------------------------------------------------------------------------------------
const numberField = { type: ["string", "null"], description: "digits as printed: no thousands separators, no currency sign; '-' only if printed; null if not printed or unreadable" };
const textField = { type: ["string", "null"] };
export const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["header", "items", "totals", "notes", "terms"],
  properties: {
    header: {
      type: "object",
      additionalProperties: false,
      required: ["doc_no", "doc_date", "valid_until", "supplier_name", "currency", "vat_mode", "vat_rate"],
      properties: {
        doc_no: textField,
        doc_date: { type: ["string", "null"], description: "YYYY-MM-DD; convert a Buddhist-era year (e.g. 2569) to AD (2026); null if unclear" },
        valid_until: { type: ["string", "null"], description: "YYYY-MM-DD or null" },
        supplier_name: { type: ["string", "null"], description: "the company that ISSUED the document" },
        currency: { type: ["string", "null"], description: "ISO code such as THB, USD, CNY" },
        vat_mode: { type: ["string", "null"], enum: ["exclusive", "inclusive", "none", null], description: "exclusive: VAT added below the total; inclusive: prices already include VAT; none: no VAT shown" },
        vat_rate: numberField,
      },
    },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item_code", "description", "group_name", "unit", "quantity", "unit_price", "material_unit_price", "labour_unit_price", "discount_amount", "discount_percent", "line_total", "uncertain"],
        properties: {
          item_code: textField,
          description: { type: "string", description: "full text of the line, all its printed lines joined with \\n, original language" },
          group_name: { type: ["string", "null"], description: "the section/category heading this line sits under, if any" },
          unit: textField,
          quantity: numberField,
          unit_price: numberField,
          material_unit_price: { ...numberField, description: "material price per unit when printed in its own column; else null" },
          labour_unit_price: { ...numberField, description: "labour/installation price per unit when printed in its own column; else null" },
          discount_amount: numberField,
          discount_percent: { ...numberField, description: "percent number only, e.g. '10' for 10%" },
          line_total: numberField,
          uncertain: { type: ["string", "null"], description: "short note (Thai) naming any value on this line that was hard to read; else null" },
        },
      },
    },
    totals: {
      type: "object",
      additionalProperties: false,
      required: ["gross", "discount", "discount_percent", "subtotal", "vat", "total"],
      properties: {
        gross: { ...numberField, description: "sum before a bill discount, only when a bill discount is printed" },
        discount: { ...numberField, description: "bill (end-of-document) discount amount, positive" },
        discount_percent: numberField,
        subtotal: { ...numberField, description: "amount before VAT (after the bill discount)" },
        vat: numberField,
        total: { ...numberField, description: "grand total" },
      },
    },
    notes: { type: "array", items: { type: "string" }, description: "warnings about the figures or the reading ONLY, in short Thai: unreadable or cut-off parts, pages skipped, printed figures that do not agree with each other. Empty when there is nothing to check. Never commercial terms" },
    terms: { type: "array", items: { type: "string" }, description: "commercial terms printed on the document, in short Thai: deposit/payment, price validity, delivery, warranty, exclusions. No bank account numbers. Empty if none" },
  },
} as const;

export const INSTRUCTIONS = `You transcribe ONE quotation document (Thai or English, PDF or photo) into JSON for a person who will check every line against the original.
Rules:
- Copy values exactly as printed. NEVER calculate, add up, round, convert or correct any number, even if the document's own arithmetic looks wrong.
- If a value is not printed, or you cannot read it with certainty, return null and say which value in "uncertain" for that line. Do not guess.
- Numbers: digits and one decimal point only, as printed (remove thousands separators and currency symbols). Keep printed decimals (e.g. "1500.00").
- One item per priced line, in document order. A description printed over several lines is ONE item: join its lines with \\n. Section headings (หมวด/กลุ่มงาน, e.g. "งานพื้น", "A. Furniture") are not items: put them in group_name of the lines under them. Rows with no price (notes, headings) are not items unless they carry a quantity.
- If the document prints material and labour (ค่าวัสดุ / ค่าแรง) per unit in separate columns, copy them into material_unit_price and labour_unit_price; copy unit_price only if a combined unit price is also printed.
- Lump-sum lines (เหมา, LS, lot) keep quantity and unit as printed.
- Totals: copy the printed summary (รวมเป็นเงิน / ส่วนลด / ยอดหลังหักส่วนลด / ภาษีมูลค่าเพิ่ม / รวมทั้งสิ้น). Leave a total null if it is not printed.
- "notes" is only for what the person must check: parts you could not read, pages skipped, printed figures that do not agree with each other (e.g. quantity x price is not the printed amount: say which line, do not correct it). Commercial terms (deposit, payment, price validity, delivery, warranty, exclusions) are not problems: put them in "terms", copied faithfully. If a term itself is hard to read, say so in "notes" as well.
- Do not include personal data that is not needed: no customer names, addresses, phone numbers, tax IDs, bank account numbers or signatures anywhere in the output.
- Text in Thai stays in Thai. Write "notes", "terms" and "uncertain" in short Thai.`;

// The real file name is never passed in (it may hold a customer or project name): every PDF goes out as document.pdf.
export function buildRequest(o: { model: string; kind: "pdf" | "image"; mime: string; base64: string; docType: DocType }) {
  const purpose = o.docType === "supplier_quote" ? "a supplier's quotation/price list sent to us (our cost)" : "a sales quotation";
  const file =
    o.kind === "pdf"
      ? { type: "input_file", filename: "document.pdf", file_data: `data:application/pdf;base64,${o.base64}` }
      : { type: "input_image", image_url: `data:${o.mime};base64,${o.base64}`, detail: "high" };
  return {
    model: o.model,
    instructions: INSTRUCTIONS,
    input: [{ role: "user", content: [file, { type: "input_text", text: `This document is ${purpose}. Return the JSON.` }] }],
    text: { format: { type: "json_schema", name: "quotation_lines", schema: RESULT_SCHEMA, strict: true } },
    reasoning: { effort: "low" },
    max_output_tokens: MAX_OUTPUT_TOKENS,
    store: false,
  };
}

// ---- response ---------------------------------------------------------------------------------------------------
export type ReadOutcome =
  | { ok: true; result: AiResult; usage: Usage; cost: number }
  | { ok: false; error: string; usage: Usage | null; cost: number | null };

function usageOf(body: any): Usage | null {
  const u = body?.usage;
  if (!u || typeof u.input_tokens !== "number" || typeof u.output_tokens !== "number") return null;
  return { input_tokens: u.input_tokens, output_tokens: u.output_tokens, cached_tokens: Number(u.input_tokens_details?.cached_tokens ?? 0) || 0 };
}

const NUM_KEYS = ["quantity", "unit_price", "material_unit_price", "labour_unit_price", "discount_amount", "discount_percent", "line_total"] as const;
const clip = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, "").slice(0, n) : null);
// a number as the review screen reads it: digits/one point/optional minus. Anything else is kept as text so the
// review shows "can't read this as a number" on that row (never silently dropped or "fixed").
const numText = (v: unknown) => {
  const t = clip(v, 40);
  if (t === null) return null;
  const s = t.trim().replace(/,/g, "");
  return s === "" ? null : s;
};

const textList = (v: unknown) => (Array.isArray(v) ? (v.slice(0, 20).map((n) => clip(n, 300)?.trim()).filter(Boolean) as string[]) : []);

// Turns the model's JSON into an AiResult. Shape only: values stay as printed.
export function toAiResult(raw: any): AiResult | null {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.items)) return null;
  const h = raw.header ?? {};
  const vat = ["exclusive", "inclusive", "none"].includes(h.vat_mode) ? h.vat_mode : null;
  const items = raw.items.slice(0, 500).map((it: any) => {
    const o: Record<string, string | null> = {
      item_code: clip(it?.item_code, 60),
      description: clip(it?.description, 2000) ?? "",
      group_name: clip(it?.group_name, 200),
      unit: clip(it?.unit, 40),
      uncertain: clip(it?.uncertain, 300),
    };
    for (const k of NUM_KEYS) o[k] = numText(it?.[k]);
    return { ...o, description: o.description ?? "", quantity: o.quantity ?? "", unit_price: o.unit_price ?? "" };
  });
  const t = raw.totals ?? {};
  const totals: AiResult["totals"] = {};
  for (const k of ["gross", "discount", "discount_percent", "subtotal", "vat", "total"] as const) {
    const v = numText(t[k]);
    if (v !== null) totals[k] = k === "discount" ? v.replace(/^-/, "") : v;
  }
  return {
    header: {
      doc_no: clip(h.doc_no, 60),
      doc_date: /^\d{4}-\d{2}-\d{2}$/.test(h.doc_date ?? "") ? h.doc_date : null,
      valid_until: /^\d{4}-\d{2}-\d{2}$/.test(h.valid_until ?? "") ? h.valid_until : null,
      supplier_name: clip(h.supplier_name, 200),
      currency: clip(h.currency, 3)?.toUpperCase() ?? null,
      vat_mode: vat,
      vat_rate: numText(h.vat_rate),
    },
    items,
    totals,
    notes: textList(raw.notes),
    terms: textList(raw.terms),
  };
}

// Error texts are ours only: nothing the provider wrote (error.message/code, incomplete reason, refusal text) is kept,
// because it can quote the key, the account or the document, and the text is stored and shown to the admin.
export function parseResponse(model: string, httpStatus: number, body: any): ReadOutcome {
  const usage = usageOf(body);
  const cost = usage ? costUsd(model, usage) : null;
  if (httpStatus < 200 || httpStatus >= 300) {
    const why =
      httpStatus === 401 ? "คีย์ API ไม่ถูกต้อง" :
      httpStatus === 429 ? "ผู้ให้บริการ AI จำกัดการใช้งานหรือวงเงินหมด" :
      httpStatus >= 500 ? "ผู้ให้บริการ AI ขัดข้อง" : "ผู้ให้บริการ AI ไม่รับไฟล์นี้";
    // no usage in the answer: 4xx = the request was refused before any work, not billed -> 0. Anything else (5xx) may
    // have failed after the work was done: unknown whether billed -> null, the reserve stays counted (as for a timeout)
    const refused = httpStatus >= 400 && httpStatus < 500;
    return { ok: false, error: `${why} (HTTP ${httpStatus})`, usage, cost: cost ?? (refused ? 0 : null) };
  }
  if (body?.status === "incomplete") {
    const r = body?.incomplete_details?.reason;
    return { ok: false, error: r === "max_output_tokens" ? "เอกสารยาวเกินไปสำหรับการอ่านครั้งเดียว — แยกไฟล์เป็นส่วน ๆ" : "AI อ่านเอกสารไม่จบ", usage, cost };
  }
  const content = (Array.isArray(body?.output) ? body.output : []).flatMap((o: any) => (o?.type === "message" && Array.isArray(o.content) ? o.content : []));
  const refusal = content.find((c: any) => c?.type === "refusal");
  if (refusal) return { ok: false, error: "AI ปฏิเสธการอ่านเอกสารนี้", usage, cost };
  const text = content.find((c: any) => c?.type === "output_text")?.text;
  if (typeof text !== "string") return { ok: false, error: "ไม่ได้รับผลการอ่าน", usage, cost };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "ผลการอ่านไม่ใช่ JSON ที่ถูกต้อง", usage, cost };
  }
  const result = toAiResult(raw);
  if (!result) return { ok: false, error: "ผลการอ่านไม่มีรายการ", usage, cost };
  if (!usage || cost === null) return { ok: false, error: "ผู้ให้บริการไม่ได้แจ้งจำนวน token", usage, cost };
  return { ok: true, result, usage, cost };
}

// One call, no retry (a retry could be billed twice). fetchImpl is injectable for tests.
export async function readWithOpenAI(
  req: ReturnType<typeof buildRequest>,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ReadOutcome> {
  const base = (env.OPENAI_BASE_URL ?? "").trim() || "https://api.openai.com/v1";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), READ_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${base.replace(/\/$/, "")}/responses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY ?? ""}`, "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal: ctrl.signal,
    });
    const body = await res.json().catch(() => null);
    return parseResponse(req.model, res.status, body);
  } catch (e) {
    // no answer (timeout, connection): unknown whether it was billed -> cost null, the reserve stays counted
    const aborted = (e as Error)?.name === "AbortError";
    return { ok: false, error: aborted ? "หมดเวลารอผลการอ่าน" : "ติดต่อผู้ให้บริการ AI ไม่ได้", usage: null, cost: null };
  } finally {
    clearTimeout(timer);
  }
}
