"use client";

// Excel/CSV (or a PDF/photo reader result) -> DRAFT. Everything happens in the browser until "สร้างฉบับร่าง": read
// the file, pick the sheet, the table (header rows, columns, last row), map columns (suggested or from a saved
// mapping, never forced), review every row, then the database creates the draft with its own validation and totals.
// Totals printed in the file are compared and the difference explained, never adjusted. A reader result is turned
// into the same kind of table, so it gets the same review; its lines can also be corrected one by one (each edit
// re-runs the whole review: line checks, totals, explanations) and every edit is recorded with the import. purpose "sales" -> sales quotation
// (import_quotation_from_document); "supplier" -> supplier price, a cost that never counts as sales value
// (import_supplier_quote_from_document).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import { DOCS_BUCKET, type DocKind } from "@/lib/documents";
import { aiDoubts, aiResultToRows, type AiResult } from "@/lib/aiExtract";
import { CURRENCIES, formatMoney, isCurrency } from "@/lib/supplierQuotes";
import { readSpreadsheet, SheetError, type Sheet } from "@/lib/sheet";
import {
  FIELDS,
  TOTAL_LABEL,
  buildRows,
  colName,
  combinedHeader,
  explainTotals,
  findDocumentTotals,
  headerFingerprint,
  matchSavedMapping,
  numberHint,
  parseNumber,
  parsePercent,
  percentOf,
  rowWidth,
  sha256Hex,
  suggestMapping,
  suggestTable,
  toSpec,
  type FieldKey,
  type Mapping,
  type MappingSpec,
  type RowOverride,
  type TableSpec,
  type TotalKey,
} from "@/lib/importMapping";
import { VAT_MODE_LABEL, formatBaht, formatQty, lineTotal, previewTotals, scaledToString, toScaled, vatRateScaled, type VatMode } from "@/lib/quotations";
import { lineName, suggestLineMatches } from "@/lib/costing";
import { btnPrimary, btnSecondary } from "../../../../ui";

export type BaseLine = { line_id: string; line_no: number; item_code: string | null; description: string; quantity: number; unit: string | null };
export type ImportTarget = { baseId: string | null; label: string; blocked: string | null; lines: BaseLine[] };
// a recorded supplier price this file may be a newer version of (waiting: another draft is already going to replace it)
export type ReplaceableQuote = { id: string; supplier_name: string; doc_no: string | null; currency: string; total: number; waiting: boolean };
export type ImportPurpose = "sales" | "supplier";
export type SavedMapping = { id: string; header_hash: string; spec: MappingSpec; use_count: number };

const control =
  "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4] disabled:bg-[#f7f9fb] disabled:text-muted";
const label = "text-[13px] font-semibold text-ink md:text-xs";
const section = "rounded-[14px] border border-line bg-white p-4";
const stepTitle = "mb-0.5 text-base font-bold text-ink md:text-sm";

type CheckKey = TotalKey | "gross";
const CHECK_LABEL: Record<CheckKey, string> = { gross: "ยอดก่อนส่วนลดท้ายบิล", ...TOTAL_LABEL };
const OVERRIDE_LABEL: Record<RowOverride, string> = { heading: "หัวข้อหมวด", continuation: "ต่อรายละเอียดบรรทัดบน", skip: "ไม่นำเข้า" };
const PRICE_FIELDS: FieldKey[] = ["unit_price", "material_unit_price", "labour_unit_price", "line_total"];
const ZERO = BigInt(0);
const EMPTY_TABLE: TableSpec = { headerRow: 0, headerRows: 1, colFrom: 0, colTo: 0, rowTo: null };
// the fields of a reader line the admin can correct (only those the review table has a column for)
const EDIT_FIELDS: FieldKey[] = ["description", "quantity", "unit", "unit_price", "material_unit_price", "labour_unit_price", "discount_amount", "discount_percent", "line_total"];
const NUMERIC_EDIT = new Set<FieldKey>(["quantity", "unit_price", "material_unit_price", "labour_unit_price", "discount_amount", "discount_percent", "line_total"]);
const fieldLabel = (k: FieldKey) => FIELDS.find((f) => f.key === k)?.label ?? k;

export function ImportWizard({
  projectId,
  doc,
  purpose,
  ai,
  targets,
  supplierNames,
  replaceable,
  savedMappings,
  cancelHref,
}: {
  projectId: string;
  doc: { id: string; fileName: string; kind: DocKind; path: string };
  purpose: ImportPurpose;
  // set for a PDF/photo reader result (costUsd: what that read cost; reused: copied from an earlier read of the same file)
  ai: { extractionId: string; model: string; result: AiResult; costUsd?: number | null; reused?: boolean } | null;
  targets: ImportTarget[];
  supplierNames: string[];
  replaceable: ReplaceableQuote[];
  savedMappings: SavedMapping[]; // admin's saved layouts for this purpose: structure only, no labels or prices
  cancelHref: string;
}) {
  const router = useRouter();
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [sheetIdx, setSheetIdx] = useState(0);
  const [table, setTable] = useState<TableSpec>(EMPTY_TABLE);
  const [mapping, setMapping] = useState<Mapping>({});
  const [cutAfter, setCutAfter] = useState<number | null>(null);
  const [savedMatch, setSavedMatch] = useState<SavedMapping | null>(null);
  const [saved, setSaved] = useState<SavedMapping[]>(savedMappings);
  const [saveMapping, setSaveMapping] = useState(true);
  const [overrides, setOverrides] = useState<Record<number, RowOverride>>({});
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [target, setTarget] = useState<string>("new"); // "new" or a base quotation id
  const [seriesName, setSeriesName] = useState(doc.fileName.replace(/\.[^.]+$/, "").slice(0, 80));
  const aiHeader = ai?.result.header ?? {};
  const isSupplier = purpose === "supplier";
  const [docNo, setDocNo] = useState(aiHeader.doc_no ?? "");
  const [supplierName, setSupplierName] = useState(aiHeader.supplier_name ?? "");
  const [replaces, setReplaces] = useState(""); // the supplier price this file replaces ("" = a new one)
  const [docDate, setDocDate] = useState(/^\d{4}-\d{2}-\d{2}$/.test(aiHeader.doc_date ?? "") ? aiHeader.doc_date! : "");
  const [currency, setCurrency] = useState(isCurrency(aiHeader.currency ?? "") ? aiHeader.currency! : "THB");
  const [vatMode, setVatMode] = useState<VatMode>(aiHeader.vat_mode ?? (isSupplier ? "none" : "exclusive"));
  const [vatRate, setVatRate] = useState(aiHeader.vat_rate && aiHeader.vat_mode !== "none" ? aiHeader.vat_rate : "7");
  const [docDiscount, setDocDiscount] = useState("");
  const [discMode, setDiscMode] = useState<"amount" | "percent">("amount");
  // true while the bill discount is the one read from the file; typing or changing baht/% makes it the user's own
  const [discAuto, setDiscAuto] = useState(false);
  const discRef = useRef({ auto: false, value: "" });
  discRef.current = { auto: discAuto, value: docDiscount };
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [doneHref, setDoneHref] = useState(""); // draft made, but saving the mapping failed: let the user go on
  // one id per visit: sending again after a dropped connection returns the draft already made, never a second one
  const [requestId] = useState(() => crypto.randomUUID());
  const [srcTotals, setSrcTotals] = useState<Record<CheckKey, string>>({ gross: "", subtotal: "", vat: "", total: "" });
  const [ackMismatch, setAckMismatch] = useState(false);
  const [rowToText, setRowToText] = useState(""); // "ถึงแถว" as typed; applied on leaving the field or Enter
  const [rowToError, setRowToError] = useState("");
  // reader result corrections: row index -> column index -> new text (the reader's own result stays as it was)
  const [edits, setEdits] = useState<Record<number, Record<number, string>>>({});
  const [editing, setEditing] = useState<number | null>(null);
  // next revision of an existing set: file row number -> the previous revision's line it is ("" = new line).
  // Rows not touched show the suggestion; nothing is used until the admin ticks that the pairs were checked.
  const [lineMatch, setLineMatch] = useState<Record<number, string>>({});
  const [ackedMatch, setAckedMatch] = useState<string | null>(null);

  // money in the document's currency: a supplier price is shown as quoted, never converted
  const money = (n: number | string) => (isSupplier ? formatMoney(n, currency) : formatBaht(n));

  // a saved layout first (the header may have moved a few rows), else the system's guess
  async function autoTable(s: Sheet | undefined, pool: SavedMapping[]) {
    const rows = s?.rows ?? [];
    const merges = s?.merges ?? [];
    const hit = pool.length ? await matchSavedMapping(rows, merges, pool) : null;
    if (hit) {
      setTable(hit.table);
      setMapping(hit.mapping);
      setCutAfter(null);
      setSavedMatch(hit.saved);
    } else {
      const g = suggestTable(rows, merges);
      setTable(g.table);
      setMapping(g.mapping);
      setCutAfter(g.cutAfter);
      setSavedMatch(null);
    }
    setOverrides({});
    setExcluded(new Set());
    // another sheet is another document: nothing typed or confirmed for the previous one carries over
    setDocDiscount("");
    setDiscMode("amount");
    setDiscAuto(false);
    setSrcTotals({ gross: "", subtotal: "", vat: "", total: "" });
    setAckMismatch(false);
    setError("");
  }

  // 1) read the stored file (or take the reader result as a ready-made table)
  useEffect(() => {
    let cancelled = false;
    if (ai) {
      const rows = aiResultToRows(ai.result);
      setSheets([{ name: "ผลการอ่าน", rows, notes: [], merges: [] }]);
      setSheetIdx(0);
      setTable({ headerRow: 0, headerRows: 1, colFrom: 0, colTo: Math.max(0, rowWidth(rows, 0) - 1), rowTo: null });
      setMapping(suggestMapping(rows[0] ?? []));
      setEdits({});
      setEditing(null);
      return;
    }
    (async () => {
      const { data, error } = await createClient().storage.from(DOCS_BUCKET).download(doc.path);
      if (cancelled) return;
      if (error || !data) return setLoadError(`เปิดไฟล์ไม่สำเร็จ: ${error?.message ?? "ไม่พบไฟล์"}`);
      try {
        const read = await readSpreadsheet(doc.kind as "xlsx" | "csv", await data.arrayBuffer());
        if (cancelled) return;
        const first = Math.max(0, read.findIndex((s) => s.rows.length > 0));
        await autoTable(read[first], savedMappings);
        if (cancelled) return;
        setSheets(read);
        setSheetIdx(first);
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof SheetError ? e.message : `อ่านไฟล์ไม่สำเร็จ: ${(e as Error).message}`);
      }
    })();
    return () => {
      cancelled = true;
    };
    // savedMappings is the server's list for this page; later changes go through `saved`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.path, doc.kind, ai]);

  const sheet = sheets?.[sheetIdx];
  const baseRows = useMemo(() => sheet?.rows ?? [], [sheet]);
  const rows = useMemo(
    () => (ai && Object.keys(edits).length ? baseRows.map((r, i) => (edits[i] ? r.map((c, j) => edits[i][j] ?? c) : r)) : baseRows),
    [ai, baseRows, edits]
  );
  // reader lines are rows 2..n+1 of its table (row 1 = header; the summary rows after them are not editable)
  const aiLineRow = (rowNo: number) => !!ai && rowNo >= 2 && rowNo <= ai.result.items.length + 1;
  const editFields = EDIT_FIELDS.filter((k) => mapping[k] !== undefined);
  function setCell(rowNo: number, col: number, v: string) {
    const i = rowNo - 1;
    setEdits((e) => {
      const row = { ...(e[i] ?? {}) };
      if (v === (baseRows[i]?.[col] ?? "")) delete row[col];
      else row[col] = v;
      const n = { ...e };
      if (Object.keys(row).length) n[i] = row;
      else delete n[i];
      return n;
    });
  }
  function resetRow(rowNo: number) {
    setEdits((e) => {
      const n = { ...e };
      delete n[rowNo - 1];
      return n;
    });
  }
  const colField = (col: number) => (Object.keys(mapping) as FieldKey[]).find((k) => mapping[k] === col);
  const editNotes = Object.entries(edits).map(
    ([i, cols]) =>
      `แถว ${Number(i) + 1}: แก้จากผลอ่าน AI — ` +
      Object.entries(cols)
        .map(([c, v]) => `${colField(Number(c)) ? fieldLabel(colField(Number(c))!) : colName(Number(c))} ${baseRows[Number(i)]?.[Number(c)] || "(ว่าง)"} → ${v || "(ว่าง)"}`)
        .join(", ")
        .slice(0, 400)
  );
  const merges = useMemo(() => sheet?.merges ?? [], [sheet]);
  const width = Math.max(1, rowWidth(rows, table.headerRow));
  const labels = useMemo(() => combinedHeader(rows, merges, { ...table, colFrom: 0, colTo: width - 1 }), [rows, merges, table, width]);
  const colText = (i: number) => `${colName(i)}${labels[i] ? ` · ${labels[i]}` : ""}`.slice(0, 80);
  const columns = Array.from({ length: table.colTo - table.colFrom + 1 }, (_, k) => table.colFrom + k).map((i) => ({ i, text: colText(i) }));
  const mappingOk = mapping.description !== undefined && PRICE_FIELDS.some((k) => mapping[k] !== undefined);
  const opts = useMemo(
    () => ({ headerRows: table.headerRows, colFrom: table.colFrom, colTo: table.colTo, rowTo: table.rowTo, overrides }),
    [table, overrides]
  );
  const parsed = useMemo(() => (mappingOk ? buildRows(rows, table.headerRow, mapping, opts) : []), [rows, table.headerRow, mapping, mappingOk, opts]);
  const included = parsed.filter((r) => r.item && !excluded.has(r.rowNo));
  const items = included.map((r) => r.item!);
  const skipped = parsed.filter((r) => !r.item && r.kind !== "continuation");
  const tail = parsed.filter((r) => r.kind === "ignored" && r.note?.startsWith("ท้ายตาราง"));
  const body = parsed.filter((r) => !tail.includes(r));
  const shown = onlyIssues ? body.filter((r) => r.kind === "invalid" || r.detected || (r.kind === "item" && r.note)) : body;
  const chosen = targets.find((t) => t.baseId === target);
  // project costs follow a sales line across revisions, so an imported revision says which old line each row is
  const matching = !isSupplier && target !== "new" && !!chosen?.lines.length;
  const suggested = matching ? suggestLineMatches(items, chosen!.lines) : [];
  const matchOf = suggested.map((s, i) => lineMatch[included[i].rowNo] ?? s);
  const matched = matchOf.filter(Boolean);
  const duplicateMatch = new Set(matched).size !== matched.length;
  const matchKey = `${target}|${matchOf.map((m, i) => `${included[i].rowNo}:${m}`).join(",")}`;
  const ackMatch = ackedMatch === matchKey; // any change to the rows or the pairs asks for the tick again

  // bill discount: baht, or % of the lines' total (converted here; the database stores baht)
  const grossSatang = items.reduce((s, i) => s + (toScaled(lineTotal(i).toFixed(2), 2) as bigint), ZERO);
  const pctValue = discMode === "percent" ? parsePercent(docDiscount.trim()) : "";
  const discountSatang: bigint | null =
    discMode === "percent"
      ? docDiscount.trim() === ""
        ? ZERO
        : pctValue && Number(pctValue) >= 0 && Number(pctValue) <= 100
          ? percentOf(grossSatang, pctValue)
          : null
      : toScaled(docDiscount, 2);
  const discountText = scaledToString(discountSatang ?? ZERO, 2);
  const totals = previewTotals({ vat_mode: vatMode, vat_rate: vatRate, discount_amount: discountText }, items);

  // totals printed in the file (prefilled from its summary rows, editable) vs the totals computed here
  const detected = useMemo(() => findDocumentTotals(rows, table.headerRow, mapping, parsed, opts), [rows, table.headerRow, mapping, parsed, opts]);
  // keyed by sheet too: a new sheet's summary rows are read in even when they equal the previous sheet's
  const detectedKey = JSON.stringify([sheetIdx, detected]);
  useEffect(() => {
    const d = (JSON.parse(detectedKey) as [number, ReturnType<typeof findDocumentTotals>])[1];
    setSrcTotals({ gross: d.gross?.value ?? "", subtotal: d.subtotal?.value ?? "", vat: d.vat?.value ?? "", total: d.total?.value ?? "" });
    // the file's bill discount fills an empty or file-filled field, and leaves with its row (e.g. after "ถึงแถว"
    // or the column range cut it off); a discount the user typed is never changed here
    const { auto, value } = discRef.current;
    if (!auto && value.trim() !== "") return;
    if (d.discount) {
      setDiscMode(d.discount.percent ? "percent" : "amount");
      setDocDiscount(d.discount.percent ?? d.discount.value);
      setDiscAuto(true);
    } else if (auto) {
      setDocDiscount("");
      setDiscMode("amount");
      setDiscAuto(false);
    }
  }, [detectedKey]);
  const sat = (n: number) => toScaled(n.toFixed(2), 2) as bigint;
  const computed: Record<CheckKey, number> = { gross: totals.gross, subtotal: totals.subtotal, vat: totals.vat, total: totals.total };
  const checkKeys: CheckKey[] = [...(detected.gross || srcTotals.gross ? (["gross"] as const) : []), "subtotal", "vat", "total"];
  const checks = checkKeys.map((key) => {
    const raw = srcTotals[key].trim();
    const value = raw === "" ? "" : parseNumber(raw);
    const doc = value ? toScaled(value, 2) : null;
    const ours = sat(computed[key]);
    return { key, raw, invalid: value === null, doc, ours, diff: doc === null ? null : ours - doc };
  });
  const mismatches = checks.filter((c) => c.diff !== null && c.diff !== ZERO);
  // the confirmation is for one set of figures: any change to what the comparison uses clears it
  const calcKey = JSON.stringify([sheetIdx, table, mapping, items, discountText, vatMode, vatRate, srcTotals]);
  useEffect(() => setAckMismatch(false), [calcKey]);
  const reasons = mismatches.length
    ? explainTotals(parsed, excluded, {
        vatMode,
        vatRate,
        ours: { gross: sat(totals.gross), subtotal: sat(totals.subtotal), vat: sat(totals.vat), total: sat(totals.total) },
        doc: Object.fromEntries(checks.filter((c) => c.doc !== null).map((c) => [c.key, c.doc!])),
        discount: discountSatang ?? ZERO,
      })
    : {};

  useEffect(() => {
    setRowToText(table.rowTo === null ? "" : String(table.rowTo + 1));
    setRowToError("");
  }, [table.rowTo, table.headerRow, sheetIdx]);
  function applyRowTo() {
    const t = rowToText.trim();
    const first = table.headerRow + table.headerRows + 1; // first data row, 1-based
    if (t === "") {
      setRowToError("");
      if (table.rowTo !== null) setTable((x) => ({ ...x, rowTo: null }));
      return;
    }
    const n = /^\d+$/.test(t) ? Number(t) : NaN;
    if (!Number.isInteger(n) || n < first || n > rows.length) {
      setRowToError(`ใส่เลขแถว ${first}–${rows.length} หรือเว้นว่าง`);
      return;
    }
    setRowToError("");
    if (table.rowTo !== n - 1) {
      setTable((x) => ({ ...x, rowTo: n - 1 }));
      setExcluded(new Set());
    }
  }

  // ---- changing the table -----------------------------------------------------------------------------------
  function retable(next: TableSpec, remap: boolean) {
    setTable(next);
    setSavedMatch(null);
    setCutAfter(null);
    if (remap) setMapping(suggestMapping(combinedHeader(rows, merges, next)));
    else
      setMapping((m) => {
        const kept: Mapping = {};
        for (const k of Object.keys(m) as FieldKey[]) if (m[k]! >= next.colFrom && m[k]! <= next.colTo) kept[k] = m[k];
        return kept;
      });
    setOverrides({});
    setExcluded(new Set());
  }
  function pickSheet(i: number) {
    setSheetIdx(i);
    void autoTable(sheets?.[i], saved);
  }
  function pickHeader(h: number) {
    const w = Math.max(1, rowWidth(rows, h));
    retable({ ...table, headerRow: h, colFrom: 0, colTo: w - 1, rowTo: table.rowTo !== null && table.rowTo > h ? table.rowTo : null }, true);
  }

  function setField(key: FieldKey, value: string) {
    setMapping((m) => {
      const next = { ...m };
      if (value === "") delete next[key];
      else {
        const col = Number(value);
        // one column feeds one field: taking it here frees it elsewhere
        for (const k of Object.keys(next) as FieldKey[]) if (next[k] === col) delete next[k];
        next[key] = col;
      }
      return next;
    });
    setSavedMatch(null);
    setExcluded(new Set());
  }

  function setOverride(rowNo: number, v: string) {
    setOverrides((o) => {
      const n = { ...o };
      if (v === "") delete n[rowNo];
      else n[rowNo] = v as RowOverride;
      return n;
    });
  }

  async function stopUsingSaved() {
    if (!savedMatch) return;
    const { error: e } = await createClient().rpc("archive_import_mapping", { p_id: savedMatch.id });
    if (e) return setError(`เลิกใช้ Mapping ไม่สำเร็จ: ${friendlyDbError(e)}`);
    const pool = saved.filter((s) => s.id !== savedMatch.id);
    setSaved(pool);
    setSaveMapping(false);
    const g = suggestTable(rows, merges);
    setTable(g.table);
    setMapping(g.mapping);
    setCutAfter(g.cutAfter);
    setSavedMatch(null);
    setOverrides({});
    setExcluded(new Set());
  }

  function validate(): string {
    if (!mappingOk) return "กรุณาเลือกคอลัมน์ รายละเอียด และ ราคาต่อหน่วย (หรือ ค่าวัสดุ/ค่าแรง หรือ จำนวนเงิน)";
    if (rowToError) return `ถึงแถว: ${rowToError}`;
    if (!items.length) return "ไม่มีรายการที่นำเข้าได้ — ตรวจแถวหัวตารางและการจับคู่คอลัมน์";
    if (isSupplier) {
      if (!supplierName.trim()) return "กรุณากรอกชื่อ Supplier";
      if (!isCurrency(currency)) return "สกุลเงินต้องเป็นรหัส 3 ตัวอักษร เช่น THB, USD, CNY";
    } else if (target === "new") {
      if (!seriesName.trim()) return "กรุณาตั้งชื่อชุดใบเสนอราคา";
      if (!docNo.trim()) return "กรุณากรอกเลขที่เอกสาร";
    } else if (!chosen || chosen.blocked) return chosen?.blocked ?? "กรุณาเลือกชุดใบเสนอราคา";
    if (matching) {
      if (duplicateMatch) return "รายการเดิมหนึ่งรายการจับคู่ได้กับบรรทัดเดียว — ตรวจการจับคู่กับฉบับก่อน";
      if (!ackMatch) return "ตรวจการจับคู่กับฉบับก่อน แล้วติ๊กยืนยันก่อนนำเข้า";
    }
    if (vatRateScaled({ vat_mode: vatMode, vat_rate: vatRate }) === null) return "อัตรา VAT ต้องเป็นตัวเลข 0–100";
    if (discountSatang === null || discountSatang < ZERO)
      return discMode === "percent" ? "ส่วนลดท้ายเอกสารต้องเป็น % ระหว่าง 0–100" : "ส่วนลดท้ายเอกสารต้องเป็นตัวเลขไม่ติดลบ";
    if (discountSatang > grossSatang) return "ส่วนลดท้ายเอกสารมากกว่ายอดรวมรายการ";
    const bad = checks.find((c) => c.invalid);
    if (bad) return `${CHECK_LABEL[bad.key]}ในเอกสารต้นฉบับ "${bad.raw}" ไม่ใช่ตัวเลข${numberHint(bad.raw)}`;
    if (mismatches.length && !ackMismatch) return "ยอดไม่ตรงกับเอกสารต้นฉบับ — ตรวจรายการ แล้วติ๊กยืนยันก่อนนำเข้า";
    return "";
  }

  // set this reader result aside so the document can be read again (the next read is paid again)
  async function discardRead() {
    if (!ai || saving) return;
    if (!window.confirm("ทิ้งผลการอ่านนี้? การอ่านใหม่จะมีค่าใช้จ่ายอีกครั้ง")) return;
    setSaving(true);
    const { error: e } = await createClient().rpc("discard_ai_extraction", { p_extraction_id: ai.extractionId });
    setSaving(false);
    if (e) return setError(friendlyDbError(e));
    router.refresh();
  }

  async function submit() {
    if (saving || doneHref) return;
    const msg = validate();
    setError(msg);
    if (msg) return;
    setSaving(true);
    const dec = (v: string, dp: number) => scaledToString(toScaled(v, dp) ?? ZERO, dp);
    const mapped = Object.fromEntries(
      (Object.keys(mapping) as FieldKey[]).map((k) => [k, `${colName(mapping[k]!)}${labels[mapping[k]!] ? ` (${labels[mapping[k]!]})` : ""}`])
    );
    const warnings = [
      ...(ai?.result.mock ? ["ข้อมูลจำลอง (Mock) — ไม่ได้อ่านจากไฟล์จริง ใช้ทดสอบขั้นตอนเท่านั้น"] : []),
      ...included.filter((r) => r.note).map((r) => `แถว ${r.rowNo}: ${r.note}`),
      ...skipped.filter((r) => r.kind === "invalid").map((r) => `แถว ${r.rowNo}: ${r.note} — ไม่นำเข้า`),
      ...parsed.filter((r) => r.item && excluded.has(r.rowNo)).map((r) => `แถว ${r.rowNo}: ผู้ใช้เลือกไม่นำเข้า`),
      ...Object.entries(overrides).map(([n, v]) => `แถว ${n}: ผู้ใช้กำหนดเป็น ${OVERRIDE_LABEL[v]}`),
      ...editNotes,
      ...(discMode === "percent" && discountSatang ? [`ส่วนลดท้ายเอกสาร ${pctValue}% = ${discountText}`] : []),
    ];
    const common = {
      p_document_id: doc.id,
      p_items: items.map((it, i) => ({
        item_code: it.item_code,
        description: it.description,
        group_name: it.group_name,
        unit: it.unit,
        quantity: dec(it.quantity, 3),
        unit_price: dec(it.unit_price, 2),
        discount_amount: dec(it.discount_amount, 2),
        ...(isSupplier ? {} : { line_id: matching ? matchOf[i] || null : null }), // null = a new line
        // both keys always sent (null = no split), as the quotation form does
        ...(it.material_unit_price !== undefined && it.labour_unit_price !== undefined
          ? { material_unit_price: dec(it.material_unit_price, 2), labour_unit_price: dec(it.labour_unit_price, 2) }
          : { material_unit_price: null, labour_unit_price: null }),
      })),
      p_source: ai
        ? { file_name: doc.fileName, reader: ai.model, mock: !!ai.result.mock, rows_read: parsed.length, rows_imported: items.length, rows_edited: editNotes.length }
        : {
            file_name: doc.fileName,
            sheet: sheet?.name,
            header_row: table.headerRow + 1,
            header_rows: table.headerRows,
            columns: `${colName(table.colFrom)}-${colName(table.colTo)}`,
            ...(table.rowTo !== null ? { last_row: table.rowTo + 1 } : {}),
            mapping: mapped,
            saved_mapping: !!savedMatch,
            rows_read: parsed.length,
            rows_imported: items.length,
          },
      p_warnings: warnings,
      // the database recomputes the totals itself, compares them with these and keeps the result for later review
      p_document_totals: Object.fromEntries(
        checks.filter((c) => c.doc !== null && c.key !== "gross").map((c) => [c.key, scaledToString(c.doc!, 2)])
      ),
      p_request_id: requestId,
      p_extraction_id: ai?.extractionId ?? null,
    };
    const vat = { vat_mode: vatMode, vat_rate: vatMode === "none" ? "0" : dec(vatRate, 2), discount_amount: discountText };
    const supabase = createClient();
    const { data, error: rpcError } = isSupplier
      ? await supabase.rpc("import_supplier_quote_from_document", {
          ...common,
          p_header: { supplier_name: supplierName.trim(), doc_no: docNo.trim(), doc_date: docDate || null, currency, supersedes_id: replaces || null, ...vat },
        })
      : await supabase.rpc("import_quotation_from_document", {
          ...common,
          p_base_quotation_id: target === "new" ? null : target,
          p_series_name: target === "new" ? seriesName.trim() : null,
          p_header: { doc_no: target === "new" ? docNo.trim() : "", ...vat },
        });
    const result = data as { quotation_id?: string; supplier_quote_id?: string } | null;
    const id = isSupplier ? result?.supplier_quote_id : result?.quotation_id;
    if (rpcError || !id) {
      setSaving(false);
      setError(rpcError ? friendlyDbError(rpcError) : "นำเข้าไม่สำเร็จ");
      return;
    }
    const href = isSupplier ? `/projects/${projectId}/supplier-quotes/${id}?imported=1` : `/projects/${projectId}/quotes/${id}?imported=1`;
    // the layout only (header position, column letters): never labels, customer data or prices
    if (!ai && saveMapping) {
      const { error: mapError } = await supabase.rpc("save_import_mapping", {
        p_purpose: purpose,
        p_header_hash: await sha256Hex(headerFingerprint(rows, merges, table)),
        p_spec: toSpec(table, mapping),
      });
      if (mapError) {
        setSaving(false);
        setDoneHref(href);
        setError(`สร้างฉบับร่างแล้ว แต่บันทึก Mapping ไม่สำเร็จ: ${friendlyDbError(mapError)}`);
        return;
      }
    }
    router.push(href);
  }

  let step = 0; // steps are numbered as shown (a reader result has no sheet/column steps)

  if (loadError)
    return (
      <div role="alert" className="rounded-[12px] border border-[#f3c9c5] bg-[#fdebe9] p-4 text-sm text-[#8e2f2a]">
        {loadError}
        <div className="mt-3">
          <Link href={cancelHref} className={btnSecondary}>กลับไปที่เอกสาร</Link>
        </div>
      </div>
    );
  if (!sheets) return <p role="status" className="rounded-[12px] border border-line bg-white p-4 text-sm text-muted">กำลังอ่านไฟล์ {doc.fileName}…</p>;
  const currencyChoices = CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES];
  const basic = FIELDS.filter((f) => !f.advanced);
  const advanced = FIELDS.filter((f) => f.advanced);
  const advancedOpen = advanced.some((f) => mapping[f.key] !== undefined);
  const allCols = Array.from({ length: width }, (_, i) => i);
  const lastRow = rows.length;

  const fieldSelect = (f: (typeof FIELDS)[number]) => (
    <div key={f.key} className="flex min-w-0 flex-col gap-1">
      <label htmlFor={`map-${f.key}`} className={label}>
        {f.label}
        {f.required && " *"}
      </label>
      <select id={`map-${f.key}`} value={mapping[f.key] ?? ""} onChange={(e) => setField(f.key, e.target.value)} className={control}>
        <option value="">— ไม่ใช้ —</option>
        {columns.map((c) => (
          <option key={c.i} value={c.i}>{c.text}</option>
        ))}
      </select>
      {f.hint && <p className="text-xs text-muted">{f.hint}</p>}
    </div>
  );

  return (
    <div className="space-y-4 pb-28 md:pb-0">
      {ai && (
        <section className={section} aria-labelledby="step-read" data-testid="ai-result">
          <h2 id="step-read" className={stepTitle}>{++step}. ผลการอ่านเอกสาร</h2>
          <p className="text-xs text-muted">{doc.fileName} · อ่านได้ {ai.result.items.length} รายการ · ตัวอ่าน: {ai.model}</p>
          {ai.result.mock && (
            <p className="mt-3 rounded-[9px] border border-[#f1d9a6] bg-[#fff8e8] px-3 py-2 text-sm text-[#6b4a07]">
              <span className="font-semibold">ข้อมูลจำลอง (Mock)</span> — ไม่ได้อ่านจากไฟล์จริง ยังไม่ได้เปิดใช้ AI ใช้ทดสอบขั้นตอนตรวจและนำเข้าเท่านั้น
            </p>
          )}
          {!ai.result.mock && (
            <p className="mt-1 text-xs text-muted" data-testid="ai-cost">
              {ai.reused ? "ใช้ผลการอ่านเดิมของไฟล์เดียวกัน ไม่มีค่าใช้จ่ายเพิ่ม" : ai.costUsd != null ? `ค่าใช้จ่ายการอ่านครั้งนี้ $${ai.costUsd.toFixed(4)}` : ""}
            </p>
          )}
          {(aiDoubts(ai.result).length > 0 || (!ai.result.mock && (ai.result.notes ?? []).length > 0)) && (
            <div className="mt-3 rounded-[9px] border border-[#f1d9a6] bg-[#fff8e8] px-3 py-2 text-sm text-[#6b4a07]" data-testid="ai-doubts">
              <p className="font-semibold">AI แจ้งว่าอ่านไม่ชัด — ตรวจกับต้นฉบับเป็นพิเศษ</p>
              <ul className="mt-1 list-disc pl-5">
                {aiDoubts(ai.result).map((d) => (
                  <li key={d.rowNo}>แถว {d.rowNo}: {d.text}</li>
                ))}
                {!ai.result.mock && (ai.result.notes ?? []).map((n, i) => <li key={`n${i}`}>{n}</li>)}
              </ul>
            </div>
          )}
          <p className="mt-2 text-xs text-muted">
            ตรวจทุกแถวกับเอกสารจริงก่อนบันทึก ผลการอ่านอาจผิดได้ AI ไม่คำนวณหรือเติมตัวเลขเอง ช่องที่อ่านไม่ได้จะว่างไว้ ·
            กด “แก้ไข” ที่แถวในขั้นตรวจรายการเพื่อแก้ให้ตรงกับเอกสาร ระบบคำนวณยอดและเทียบยอดรวมใหม่ทันที
          </p>
          {!ai.result.mock && (
            <div className="mt-2 flex justify-end">
              <button type="button" onClick={discardRead} disabled={saving} className={btnSecondary} data-testid="ai-discard">
                ทิ้งผลนี้ แล้วอ่านใหม่
              </button>
            </div>
          )}
        </section>
      )}

      {!ai && (
      <>
      {/* 1. sheet + table */}
      <section className={section} aria-labelledby="step1">
        <h2 id="step1" className={stepTitle}>{++step}. ตารางในไฟล์</h2>
        <p className="mb-3 text-xs text-muted">{doc.fileName} · ระบบหาหัวตารางและช่วงคอลัมน์ให้แล้ว เปลี่ยนได้ทุกช่อง</p>
        {savedMatch && (
          <div className="mb-3 flex flex-col gap-2 rounded-[9px] border border-[#bfe3f5] bg-[#eef8fd] px-3 py-2 text-sm text-[#0f5f86] sm:flex-row sm:items-center sm:justify-between" data-testid="saved-mapping">
            <p>ใช้ Mapping ที่บันทึกไว้ของไฟล์รูปแบบนี้ (ใช้แล้ว {savedMatch.use_count} ครั้ง) — ตรวจแล้วแก้ได้</p>
            <button type="button" onClick={stopUsingSaved} className={`${btnSecondary} shrink-0`}>เลิกใช้ Mapping นี้</button>
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sheets.length > 1 && (
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="imp-sheet" className={label}>ชีต</label>
              <select id="imp-sheet" value={sheetIdx} onChange={(e) => pickSheet(Number(e.target.value))} className={control}>
                {sheets.map((s, i) => (
                  <option key={i} value={i}>{s.name} ({s.rows.length} แถว)</option>
                ))}
              </select>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-1 lg:col-span-2">
            <label htmlFor="imp-header" className={label}>แถวหัวคอลัมน์</label>
            <select id="imp-header" value={table.headerRow} onChange={(e) => pickHeader(Number(e.target.value))} className={control}>
              {rows.slice(0, 60).map((r, i) => (
                <option key={i} value={i}>
                  แถว {i + 1}: {r.filter(Boolean).slice(0, 4).join(" | ").slice(0, 60) || "(ว่าง)"}
                </option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="imp-header-rows" className={label}>หัวตารางกี่แถว</label>
            <select id="imp-header-rows" value={table.headerRows} onChange={(e) => retable({ ...table, headerRows: Number(e.target.value) }, true)} className={control}>
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>{n} แถว{n > 1 ? ` (แถว ${table.headerRow + 1}–${table.headerRow + n})` : ""}</option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="imp-col-from" className={label}>ตั้งแต่คอลัมน์</label>
            <select id="imp-col-from" value={table.colFrom} onChange={(e) => retable({ ...table, colFrom: Math.min(Number(e.target.value), table.colTo) }, false)} className={control}>
              {allCols.map((i) => (
                <option key={i} value={i}>{colText(i)}</option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="imp-col-to" className={label}>ถึงคอลัมน์</label>
            <select id="imp-col-to" value={table.colTo} onChange={(e) => retable({ ...table, colTo: Math.max(Number(e.target.value), table.colFrom) }, false)} className={control}>
              {allCols.map((i) => (
                <option key={i} value={i}>{colText(i)}</option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="imp-row-to" className={label}>ถึงแถว (ไม่บังคับ)</label>
            <input
              id="imp-row-to"
              inputMode="numeric"
              value={rowToText}
              onChange={(e) => setRowToText(e.target.value.replace(/[^\d]/g, ""))}
              onBlur={applyRowTo}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyRowTo();
                }
              }}
              aria-invalid={!!rowToError}
              aria-describedby="imp-row-to-hint"
              placeholder={`อัตโนมัติ (สิ้นสุดที่ยอดรวม หรือแถว ${lastRow})`}
              className={control}
            />
            <p id="imp-row-to-hint" className={`text-xs ${rowToError ? "text-[#b2433d]" : "text-muted"}`}>
              {rowToError || "รวมแถวสรุปยอดของตารางนี้ด้วย ถ้าต้องการเทียบยอด"}
            </p>
          </div>
        </div>
        {cutAfter !== null && (
          <p className="mt-3 text-xs text-muted" data-testid="col-cut">
            ใช้ถึงคอลัมน์ {colName(cutAfter)} — คอลัมน์ทางขวามีหัวซ้ำหรือเป็นต้นทุน จึงไม่นำเข้า (เปลี่ยนได้ที่ “ถึงคอลัมน์”)
          </p>
        )}
        {rows.length === 0 && <p className="mt-3 text-sm text-[#b2433d]">ชีตนี้ไม่มีข้อมูล</p>}
        {(sheet?.notes.length ?? 0) > 0 && (
          <ul className="mt-3 list-disc space-y-0.5 rounded-[9px] bg-[#fff8e8] py-2 pl-7 pr-3 text-xs text-[#6b4a07]">
            {sheet!.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        )}
      </section>

      {/* 2. mapping */}
      <section className={section} aria-labelledby="step2">
        <h2 id="step2" className={stepTitle}>{++step}. จับคู่คอลัมน์</h2>
        <p className="mb-3 text-xs text-muted">ไม่ต้องใช้แบบฟอร์มเดียวกันทุกไฟล์ — เลือกว่าคอลัมน์ไหนคือข้อมูลอะไร (* จำเป็น)</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">{basic.map(fieldSelect)}</div>
        <details className="mt-4 rounded-[11px] border border-line px-3 py-2" open={advancedOpen || undefined}>
          <summary className="cursor-pointer py-1 text-sm font-semibold text-ink">ค่าวัสดุ / ค่าแรง และส่วนลด %</summary>
          <p className="mb-3 mt-1 text-xs text-muted">ใช้เมื่อไฟล์แยกค่าวัสดุและค่าแรง (ราคาต่อหน่วย = ค่าวัสดุ + ค่าแรง) หรือมีส่วนลดเป็น %</p>
          <div className="grid grid-cols-1 gap-3 pb-2 sm:grid-cols-2 lg:grid-cols-4">{advanced.map(fieldSelect)}</div>
        </details>
        <label className="mt-4 flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-ink md:min-h-9">
          <input type="checkbox" checked={saveMapping} onChange={(e) => setSaveMapping(e.target.checked)} className="h-5 w-5 accent-[#2B9ED4]" />
          บันทึก Mapping นี้ไว้ใช้กับไฟล์รูปแบบเดียวกัน
        </label>
        <p className="pl-7 text-xs text-muted">เก็บเฉพาะตำแหน่งหัวตารางและตัวอักษรคอลัมน์ — ไม่เก็บชื่อลูกค้า รายการ หรือราคา</p>
      </section>
      </>
      )}

      {/* 3. review rows */}
      <section className={section} aria-labelledby="step3">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="step3" className={stepTitle}>{++step}. ตรวจรายการ</h2>
          {mappingOk && (
            <p className="text-sm text-muted" data-testid="import-summary">
              นำเข้า {items.length} รายการ · ข้าม {skipped.length + excluded.size} แถว
            </p>
          )}
        </div>
        {!mappingOk ? (
          <p className="text-sm text-muted">เลือกคอลัมน์ รายละเอียด และ ราคาต่อหน่วย ก่อน (หรือ ค่าวัสดุ/ค่าแรง หรือ จำนวนเงิน)</p>
        ) : parsed.length === 0 ? (
          <p className="text-sm text-muted">ไม่พบแถวข้อมูลใต้หัวคอลัมน์ — ลองเลือกแถวหัวคอลัมน์ใหม่</p>
        ) : (
          <>
          <label className="mb-2 flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-ink md:min-h-9">
            <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} className="h-5 w-5 accent-[#2B9ED4]" />
            แสดงเฉพาะแถวที่ต้องตรวจ
          </label>
          {shown.length === 0 && <p className="text-sm text-muted">ไม่มีแถวที่ต้องตรวจ</p>}
          <ul className="divide-y divide-line overflow-hidden rounded-[11px] border border-line">
            {shown.map((r) => {
              const on = !!r.item && !excluded.has(r.rowNo);
              const textRow = !r.item && (r.kind === "heading" || r.kind === "continuation" || !!overrides[r.rowNo] || !!r.detected);
              return (
                <li
                  key={r.rowNo}
                  data-row={r.rowNo}
                  className={`flex gap-3 px-3 py-3 sm:px-4 ${r.kind === "invalid" ? "bg-[#fff7f6]" : !r.item || !on ? "bg-[#f7f9fb]" : ""}`}
                >
                  <div className="pt-0.5">
                    {r.item ? (
                      <input
                        type="checkbox"
                        aria-label={`นำเข้าแถว ${r.rowNo}`}
                        checked={on}
                        onChange={() =>
                          setExcluded((s) => {
                            const n = new Set(s);
                            if (n.has(r.rowNo)) n.delete(r.rowNo);
                            else n.add(r.rowNo);
                            return n;
                          })
                        }
                        className="h-5 w-5 accent-[#2B9ED4]"
                      />
                    ) : (
                      <span aria-hidden className="inline-block h-5 w-5 text-center text-muted">{r.kind === "continuation" ? "↳" : "–"}</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-col gap-1 lg:flex-row lg:items-baseline lg:justify-between lg:gap-4">
                      <p className={`min-w-0 whitespace-pre-line break-words text-sm ${r.item ? "font-semibold text-ink" : r.kind === "heading" ? "font-semibold text-[#137bab]" : "text-muted"}`}>
                        <span className="mr-2 font-mono text-xs font-normal text-muted">แถว {r.rowNo}</span>
                        {r.item ? r.item.description : r.text || r.cells.filter(Boolean).join(" · ")}
                      </p>
                      {r.item && (
                        <div className="shrink-0 text-right text-sm tabular-nums text-ink">
                          <p>
                            {formatQty(r.item.quantity)} {r.item.unit} × {money(Number(r.item.unit_price))}
                            {r.item.discount_amount && Number(r.item.discount_amount) > 0 ? ` − ${money(Number(r.item.discount_amount))}` : ""}
                            {" = "}
                            <span className="font-semibold">{money(lineTotal(r.item))}</span>
                          </p>
                          {r.item.material_unit_price !== undefined && (
                            <p className="text-xs text-muted" data-testid="split">
                              วัสดุ {money(Number(r.item.material_unit_price))} + แรง {money(Number(r.item.labour_unit_price))}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                    {r.item && (r.item.item_code || r.item.group_name) && (
                      <p className="mt-0.5 text-xs text-muted">{[r.item.item_code, r.item.group_name].filter(Boolean).join(" · ")}</p>
                    )}
                    {r.note && (
                      <p className={`mt-0.5 text-xs ${r.kind === "invalid" ? "text-[#b2433d]" : r.kind === "item" ? "text-[#8f5c05]" : "text-muted"}`}>{r.note}</p>
                    )}
                    {aiLineRow(r.rowNo) && editFields.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        {edits[r.rowNo - 1] && (
                          <span className="rounded-full bg-[#eef8fd] px-2 py-0.5 text-xs font-semibold text-[#0f5f86]" data-testid={`edited-${r.rowNo}`}>
                            ✎ แก้ไขแล้ว
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setEditing(editing === r.rowNo ? null : r.rowNo)}
                          aria-expanded={editing === r.rowNo}
                          className="min-h-[44px] rounded-[9px] border border-[#d5dee7] bg-white px-3 text-sm font-semibold text-[#1676a8] md:min-h-8 md:text-xs"
                          data-testid={`edit-row-${r.rowNo}`}
                        >
                          {editing === r.rowNo ? "เสร็จ" : "แก้ไข"}
                        </button>
                        {edits[r.rowNo - 1] && (
                          <button type="button" onClick={() => resetRow(r.rowNo)} className="min-h-[44px] px-2 text-sm text-muted underline md:min-h-8 md:text-xs">
                            คืนค่าที่อ่านได้
                          </button>
                        )}
                      </div>
                    )}
                    {editing === r.rowNo && aiLineRow(r.rowNo) && (
                      <div className="mt-2 grid grid-cols-1 gap-2 rounded-[9px] border border-[#bfe3f5] bg-[#f6fbfe] p-3 sm:grid-cols-2 lg:grid-cols-4" data-testid={`row-editor-${r.rowNo}`}>
                        {editFields.map((k) => {
                          const col = mapping[k]!;
                          const id = `edit-${r.rowNo}-${k}`;
                          const value = rows[r.rowNo - 1]?.[col] ?? "";
                          const original = baseRows[r.rowNo - 1]?.[col] ?? "";
                          return (
                            <div key={k} className={`flex min-w-0 flex-col gap-1 ${k === "description" ? "sm:col-span-2 lg:col-span-4" : ""}`}>
                              <label htmlFor={id} className={label}>{fieldLabel(k)}</label>
                              {k === "description" ? (
                                <textarea id={id} value={value} rows={2} onChange={(e) => setCell(r.rowNo, col, e.target.value)} className={`${control} h-auto py-2`} />
                              ) : (
                                <input
                                  id={id}
                                  value={value}
                                  inputMode={NUMERIC_EDIT.has(k) ? "decimal" : undefined}
                                  onChange={(e) => setCell(r.rowNo, col, e.target.value)}
                                  className={control}
                                />
                              )}
                              {value !== original && <span className="text-xs text-muted">อ่านได้: {original || "(ว่าง)"}</span>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {textRow && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <label htmlFor={`row-kind-${r.rowNo}`} className="text-xs text-muted">แถวนี้คือ</label>
                        <select
                          id={`row-kind-${r.rowNo}`}
                          aria-label={`ชนิดแถว ${r.rowNo}`}
                          value={overrides[r.rowNo] ?? ""}
                          onChange={(e) => setOverride(r.rowNo, e.target.value)}
                          className="h-11 rounded-[9px] border border-[#d5dee7] bg-white px-2 text-sm text-ink md:h-8 md:text-xs"
                        >
                          <option value="">ตามที่ระบบเดา{r.detected ? ` (${r.detected === "heading" ? OVERRIDE_LABEL.heading : OVERRIDE_LABEL.continuation})` : ""}</option>
                          {(Object.keys(OVERRIDE_LABEL) as RowOverride[]).map((k) => (
                            <option key={k} value={k}>{OVERRIDE_LABEL[k]}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {tail.length > 0 && (
            <details className="mt-2 text-xs text-muted">
              <summary className="cursor-pointer py-1">ท้ายตาราง {tail.length} แถว (หมายเหตุ / เงื่อนไข) — ไม่นำเข้า</summary>
              <ul className="mt-1 space-y-0.5 pl-4">
                {tail.map((r) => (
                  <li key={r.rowNo} data-row={r.rowNo} className="break-words">
                    แถว {r.rowNo}: {(r.text || r.cells.filter(Boolean).join(" · ")).slice(0, 120)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          </>
        )}
      </section>

      {/* 4. where it goes */}
      <section className={section} aria-labelledby="step4">
        <h2 id="step4" className={stepTitle}>{++step}. {isSupplier ? "บันทึกเป็นราคา Supplier (ฉบับร่าง)" : "บันทึกเป็นฉบับร่าง"}</h2>
        <p className="mb-3 text-xs text-muted">
          {isSupplier
            ? `ต้นทุนจาก Supplier — ไม่นับรวมในมูลค่างานขาย ตรวจกับเอกสารแล้วกด “${replaces ? "ตรวจและแทนที่ฉบับเดิม" : "ตรวจแล้ว บันทึกราคา"}” ในหน้าถัดไป`
            : "ยังไม่นับเป็นมูลค่างานจนกว่าจะกด “ลูกค้ายืนยันฉบับนี้” ในหน้าถัดไป"}
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {isSupplier ? (
            <>
              {replaceable.length > 0 && (
                <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
                  <label htmlFor="imp-replaces" className={label}>เป็นราคาใหม่แทนฉบับเดิมหรือไม่</label>
                  <select
                    id="imp-replaces"
                    value={replaces}
                    onChange={(e) => {
                      setReplaces(e.target.value);
                      const old = replaceable.find((s) => s.id === e.target.value);
                      if (old) setSupplierName(old.supplier_name); // a replacement is always the same supplier
                    }}
                    className={control}
                  >
                    <option value="">ไม่ใช่ — เป็นราคาใบใหม่</option>
                    {replaceable.map((s) => (
                      <option key={s.id} value={s.id} disabled={s.waiting}>
                        แทนที่ {s.supplier_name} · {s.doc_no ?? "ไม่มีเลขที่"} · {formatMoney(s.total, s.currency)}{s.waiting ? " (มีราคาใหม่รอตรวจอยู่แล้ว)" : ""}
                      </option>
                    ))}
                  </select>
                  {replaces && <p className="text-xs text-muted">ฉบับเดิมยังใช้อยู่ จนกว่าจะตรวจการจับคู่กับต้นทุนและกดแทนที่ในหน้าถัดไป</p>}
                </div>
              )}
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="imp-supplier" className={label}>ชื่อ Supplier *</label>
                <input id="imp-supplier" list="supplier-names" value={supplierName} disabled={!!replaces} onChange={(e) => setSupplierName(e.target.value)} autoComplete="off" className={control} />
                <datalist id="supplier-names">
                  {supplierNames.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
                <p className="text-xs text-muted">พิมพ์ชื่อใหม่ได้ หรือเลือกจากชื่อที่เคยใช้</p>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="imp-docno" className={label}>เลขที่เอกสารของ Supplier</label>
                <input id="imp-docno" value={docNo} onChange={(e) => setDocNo(e.target.value)} placeholder="เช่น PI-2026-001 (ถ้ามี)" className={control} />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="imp-docdate" className={label}>วันที่เอกสาร</label>
                <input id="imp-docdate" type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} className={control} />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="imp-currency" className={label}>สกุลเงิน</label>
                <select id="imp-currency" value={currency} onChange={(e) => setCurrency(e.target.value)} className={control}>
                  {currencyChoices.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <p className="text-xs text-muted">เก็บตามที่ Supplier เสนอ ไม่แปลงค่าเงิน</p>
              </div>
            </>
          ) : (
          <>
          <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <label htmlFor="imp-target" className={label}>นำเข้าเป็น</label>
            <select id="imp-target" value={target} onChange={(e) => setTarget(e.target.value)} className={control}>
              <option value="new">ชุดใบเสนอราคาใหม่</option>
              {targets.map((t) => (
                <option key={t.label} value={t.baseId ?? ""} disabled={!!t.blocked || !t.baseId}>
                  {t.label}
                  {t.blocked ? ` (${t.blocked})` : ""}
                </option>
              ))}
            </select>
          </div>
          {target === "new" ? (
            <>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="imp-series" className={label}>ชื่อชุดใบเสนอราคา *</label>
                <input id="imp-series" value={seriesName} onChange={(e) => setSeriesName(e.target.value)} className={control} />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="imp-docno" className={label}>เลขที่เอกสาร *</label>
                <input id="imp-docno" value={docNo} onChange={(e) => setDocNo(e.target.value)} placeholder="เช่น QT-2569-001" className={control} />
              </div>
            </>
          ) : (
            <p className="text-sm text-muted sm:col-span-2">ใช้เลขที่เอกสารเดิมของชุด และสร้างเป็น Rev. ถัดไป — ฉบับที่ยืนยันอยู่ยังนับมูลค่าเหมือนเดิมจนกว่าจะยืนยันฉบับใหม่</p>
          )}
          </>
          )}
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="imp-vat-mode" className={label}>ราคาในไฟล์</label>
            <select id="imp-vat-mode" value={vatMode} onChange={(e) => setVatMode(e.target.value as VatMode)} className={control}>
              {(Object.keys(VAT_MODE_LABEL) as VatMode[]).map((m) => (
                <option key={m} value={m}>{VAT_MODE_LABEL[m]}</option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="imp-vat-rate" className={label}>อัตรา VAT (%)</label>
            <input
              id="imp-vat-rate"
              inputMode="decimal"
              value={vatMode === "none" ? "0" : vatRate}
              disabled={vatMode === "none"}
              onChange={(e) => setVatRate(e.target.value)}
              aria-invalid={!totals.vatValid}
              className={control}
            />
            {!totals.vatValid && <p className="text-sm text-[#b2433d]">อัตรา VAT ต้องเป็นตัวเลข 0–100</p>}
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="imp-discount" className={label}>ส่วนลดท้ายเอกสาร ({discMode === "percent" ? "%" : isSupplier ? currency : "บาท"})</label>
            <div className="flex gap-2">
              <input
                id="imp-discount"
                inputMode="decimal"
                value={docDiscount}
                onChange={(e) => {
                  setDocDiscount(e.target.value);
                  setDiscAuto(false);
                }}
                placeholder="0"
                className={control}
              />
              <select
                aria-label="หน่วยส่วนลดท้ายเอกสาร"
                value={discMode}
                onChange={(e) => {
                  setDiscMode(e.target.value as "amount" | "percent");
                  setDiscAuto(false);
                }}
                className={`${control} !w-24 shrink-0`}
              >
                <option value="amount">{isSupplier ? currency : "บาท"}</option>
                <option value="percent">%</option>
              </select>
            </div>
            {discMode === "percent" && discountSatang !== null && discountSatang > ZERO && (
              <p className="text-xs text-muted" data-testid="discount-baht">= {money(Number(discountSatang) / 100)} (ปัดเป็นสตางค์ ครึ่งขึ้น)</p>
            )}
            {discAuto && detected.discount ? (
              <p className="text-xs text-muted" data-testid="discount-source">อ่านจากแถว {detected.discount.rowNo} ในไฟล์</p>
            ) : detected.discount && docDiscount.trim() !== "" ? (
              <p className="text-xs text-muted" data-testid="discount-source">กรอกเอง (ในไฟล์แถว {detected.discount.rowNo})</p>
            ) : null}
          </div>
        </div>
        <dl className="ml-auto mt-5 max-w-sm space-y-1.5 border-t border-line pt-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted">รวม {items.length} รายการ</dt>
            <dd className="tabular-nums text-ink">{money(totals.gross)}</dd>
          </div>
          {discountSatang !== null && discountSatang > ZERO && (
            <div className="flex justify-between gap-4">
              <dt className="text-muted">ส่วนลดท้ายเอกสาร{discMode === "percent" ? ` ${pctValue}%` : ""}</dt>
              <dd className="tabular-nums text-ink">−{money(Number(discountSatang) / 100)}</dd>
            </div>
          )}
          <div className="flex justify-between gap-4 font-semibold">
            <dt className="text-ink">มูลค่าก่อน VAT</dt>
            <dd className="tabular-nums text-[#137bab]">{money(totals.subtotal)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">VAT</dt>
            <dd className="tabular-nums text-ink">{vatMode === "none" ? "ไม่มี" : totals.vatValid ? money(totals.vat) : "ตรวจอัตรา VAT"}</dd>
          </div>
          <div className="flex justify-between gap-4 border-t border-line pt-2 text-base font-bold">
            <dt className="text-ink">ยอดรวมทั้งสิ้น</dt>
            <dd className="tabular-nums text-ink">{money(totals.total)}</dd>
          </div>
        </dl>

        <div className="mt-5 border-t border-line pt-4" data-testid="totals-check">
          <h3 className="text-sm font-bold text-ink">เทียบยอดกับเอกสารต้นฉบับ</h3>
          <p className="mb-3 mt-0.5 text-xs text-muted">ระบบอ่านจากแถวสรุปท้ายตารางในไฟล์ แก้ได้ถ้าอ่านผิด · เว้นว่าง = ไม่เทียบ · ระบบไม่ปรับตัวเลขให้ตรง</p>
          <div className={`grid grid-cols-1 gap-3 ${checks.length > 3 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-3"}`}>
            {checks.map((c) => (
              <div key={c.key} className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`src-${c.key}`} className={label}>
                  {CHECK_LABEL[c.key]}ในเอกสาร
                  {detected[c.key] && <span className="font-normal text-muted"> (แถว {detected[c.key]!.rowNo})</span>}
                </label>
                <input
                  id={`src-${c.key}`}
                  inputMode="decimal"
                  value={srcTotals[c.key]}
                  onChange={(e) => setSrcTotals((t) => ({ ...t, [c.key]: e.target.value }))}
                  placeholder="ไม่ระบุ"
                  aria-invalid={c.invalid || (c.diff !== null && c.diff !== ZERO)}
                  className={control}
                />
                <p className="text-xs tabular-nums" data-check={c.key}>
                  <span className="text-muted">ระบบคำนวณ {money(computed[c.key])} · </span>
                  {c.invalid ? (
                    <span className="font-semibold text-[#b2433d]">✕ ไม่ใช่ตัวเลข</span>
                  ) : c.diff === null ? (
                    <span className="text-muted">ไม่ได้เทียบ</span>
                  ) : c.diff === ZERO ? (
                    <span className="font-semibold text-[#137a52]">✓ ตรงกัน</span>
                  ) : (
                    <span className="font-semibold text-[#b2433d]">
                      ✕ ไม่ตรง (ต่าง {c.diff > ZERO ? "+" : "−"}
                      {money(Math.abs(Number(c.diff)) / 100)})
                    </span>
                  )}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {matching && items.length > 0 && (
        <section className={section} data-testid="line-match">
          <h2 className={stepTitle}>จับคู่กับรายการในฉบับก่อน</h2>
          <p className="mb-3 text-xs text-muted">
            ต้นทุนที่ผูกไว้จะตามรายการเดิมมาในฉบับใหม่ ระบบเสนอคู่จากรหัสและรายละเอียดเท่านั้น กรุณาตรวจทุกแถว ถ้าไม่แน่ใจให้เลือก &ldquo;รายการใหม่&rdquo;
          </p>
          <ul className="divide-y divide-line rounded-[11px] border border-line">
            {items.map((it, i) => (
              <li key={included[i].rowNo} className="grid gap-1.5 px-3 py-2.5 md:grid-cols-2 md:items-center md:gap-4">
                <label htmlFor={`match-${i}`} className="min-w-0 text-sm text-ink">
                  <span className="font-semibold">{lineName(it)}</span> <span className="text-muted">· {formatQty(it.quantity)} {it.unit}</span>
                </label>
                <select
                  id={`match-${i}`}
                  value={matchOf[i]}
                  onChange={(e) => setLineMatch((m) => ({ ...m, [included[i].rowNo]: e.target.value }))}
                  className={control}
                >
                  <option value="">รายการใหม่</option>
                  {chosen!.lines.map((l) => (
                    <option key={l.line_id} value={l.line_id}>{lineName(l).slice(0, 80)} · {formatQty(l.quantity)} {l.unit ?? ""}</option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
          {chosen!.lines.some((l) => !matchOf.includes(l.line_id)) && (
            <p className="mt-3 text-sm text-[#6b4a07]">
              ไม่อยู่ในฉบับใหม่: {chosen!.lines.filter((l) => !matchOf.includes(l.line_id)).map((l) => lineName(l)).join(", ")} — ถ้ามีต้นทุนผูกอยู่ ระบบจะแจ้งให้ย้ายหรือนำออกหลังยืนยันฉบับใหม่
            </p>
          )}
          {duplicateMatch && <p role="alert" className="mt-3 text-sm font-semibold text-[#b2433d]">มีรายการเดิมที่ถูกเลือกมากกว่าหนึ่งแถว</p>}
          <label className="mt-3 flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-semibold text-ink md:min-h-9">
            <input type="checkbox" checked={ackMatch} onChange={(e) => setAckedMatch(e.target.checked ? matchKey : null)} className="h-5 w-5 accent-[#2B9ED4]" />
            ตรวจการจับคู่แล้ว
          </label>
        </section>
      )}

      {mismatches.length > 0 && (
        <div role="alert" className="rounded-[12px] border border-[#e8a9a3] bg-[#fdebe9] p-4 text-sm text-[#8e2f2a]" data-testid="totals-mismatch">
          <p className="font-bold">ยอดไม่ตรงกับเอกสารต้นฉบับ</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {mismatches.map((c) => (
              <li key={c.key}>
                {CHECK_LABEL[c.key]}: เอกสาร {money(Number(c.doc) / 100)} · ระบบคำนวณ {money(Number(c.ours) / 100)}
                {(reasons[c.key]?.length ?? 0) > 0 && (
                  <ul className="mt-0.5 list-[circle] space-y-0.5 pl-5 text-xs" data-reason={c.key}>
                    {reasons[c.key]!.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs">ตรวจว่าเลือกแถว จับคู่คอลัมน์ อัตรา VAT และส่วนลดถูกต้อง ถ้ายังต้องการนำเข้า คำเตือนนี้จะถูกบันทึกไว้กับฉบับร่าง</p>
          <label className="mt-3 flex min-h-[44px] cursor-pointer items-center gap-2 font-semibold md:min-h-9">
            <input type="checkbox" checked={ackMismatch} onChange={(e) => setAckMismatch(e.target.checked)} className="h-5 w-5 accent-[#b2433d]" />
            ตรวจแล้ว ยืนยันนำเข้าแม้ยอดไม่ตรง
          </label>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#8e2f2a]">
          {error}
          {doneHref && (
            <Link href={doneHref} className="ml-2 font-semibold underline">ไปที่ฉบับร่าง</Link>
          )}
        </p>
      )}

      <div className="fixed bottom-above-nav left-0 right-0 z-30 border-t border-line bg-white p-3 md:static md:border-0 md:bg-transparent md:p-0">
        <div className="flex justify-end gap-2">
          <Link href={cancelHref} className={`${btnSecondary} hidden md:inline-flex`}>ยกเลิก</Link>
          <button type="button" onClick={submit} disabled={saving || !!doneHref} className={`${btnPrimary} w-full md:w-auto`}>
            {saving ? "กำลังสร้าง…" : isSupplier ? `บันทึกราคา Supplier (ฉบับร่าง) ${items.length} รายการ` : `สร้างฉบับร่างจาก ${items.length} รายการ`}
          </button>
        </div>
      </div>
    </div>
  );
}
