"use client";

// Excel/CSV (or a PDF/photo reader result) -> DRAFT. Everything happens in the browser until "สร้างฉบับร่าง": read
// the file, pick the sheet and header row, map columns (suggested, never forced), review every row, then the database
// creates the draft with its own validation and totals. A reader result is turned into the same kind of table, so it
// gets the same review. purpose "sales" -> sales quotation (import_quotation_from_document); "supplier" -> supplier
// price, a cost that never counts as sales value (import_supplier_quote_from_document).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import { DOCS_BUCKET, type DocKind } from "@/lib/documents";
import { aiResultToRows, type AiResult } from "@/lib/aiExtract";
import { CURRENCIES, formatMoney, isCurrency } from "@/lib/supplierQuotes";
import { readSpreadsheet, SheetError, type Sheet } from "@/lib/sheet";
import {
  FIELDS,
  TOTAL_LABEL,
  buildRows,
  colName,
  findDocumentTotals,
  numberHint,
  parseNumber,
  suggestHeaderRow,
  suggestMapping,
  type FieldKey,
  type Mapping,
  type TotalKey,
} from "@/lib/importMapping";
import { VAT_MODE_LABEL, formatBaht, formatQty, lineTotal, previewTotals, scaledToString, toScaled, vatRateScaled, type VatMode } from "@/lib/quotations";
import { btnPrimary, btnSecondary } from "../../../../ui";

export type ImportTarget = { baseId: string | null; label: string; blocked: string | null };
export type ImportPurpose = "sales" | "supplier";

const control =
  "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4] disabled:bg-[#f7f9fb] disabled:text-muted";
const label = "text-[13px] font-semibold text-ink md:text-xs";
const section = "rounded-[14px] border border-line bg-white p-4";
const stepTitle = "mb-0.5 text-base font-bold text-ink md:text-sm";

export function ImportWizard({
  projectId,
  doc,
  purpose,
  ai,
  targets,
  supplierNames,
  cancelHref,
}: {
  projectId: string;
  doc: { id: string; fileName: string; kind: DocKind; path: string };
  purpose: ImportPurpose;
  ai: { extractionId: string; model: string; result: AiResult } | null; // set for a PDF/photo reader result
  targets: ImportTarget[];
  supplierNames: string[];
  cancelHref: string;
}) {
  const router = useRouter();
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [sheetIdx, setSheetIdx] = useState(0);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<Mapping>({});
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [target, setTarget] = useState<string>("new"); // "new" or a base quotation id
  const [seriesName, setSeriesName] = useState(doc.fileName.replace(/\.[^.]+$/, "").slice(0, 80));
  const aiHeader = ai?.result.header ?? {};
  const isSupplier = purpose === "supplier";
  const [docNo, setDocNo] = useState(aiHeader.doc_no ?? "");
  const [supplierName, setSupplierName] = useState(aiHeader.supplier_name ?? "");
  const [docDate, setDocDate] = useState(/^\d{4}-\d{2}-\d{2}$/.test(aiHeader.doc_date ?? "") ? aiHeader.doc_date! : "");
  const [currency, setCurrency] = useState(isCurrency(aiHeader.currency ?? "") ? aiHeader.currency! : "THB");
  const [vatMode, setVatMode] = useState<VatMode>(aiHeader.vat_mode ?? (isSupplier ? "none" : "exclusive"));
  const [vatRate, setVatRate] = useState(aiHeader.vat_rate && aiHeader.vat_mode !== "none" ? aiHeader.vat_rate : "7");
  const [docDiscount, setDocDiscount] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // one id per visit: sending again after a dropped connection returns the draft already made, never a second one
  const [requestId] = useState(() => crypto.randomUUID());
  const [srcTotals, setSrcTotals] = useState<Record<TotalKey, string>>({ subtotal: "", vat: "", total: "" });
  const [ackMismatch, setAckMismatch] = useState(false);

  // money in the document's currency: a supplier price is shown as quoted, never converted
  const money = (n: number | string) => (isSupplier ? formatMoney(n, currency) : formatBaht(n));

  // 1) read the stored file (or take the reader result as a ready-made table)
  useEffect(() => {
    let cancelled = false;
    if (ai) {
      const rows = aiResultToRows(ai.result);
      setSheets([{ name: "ผลการอ่าน", rows, notes: [] }]);
      setSheetIdx(0);
      setHeaderRow(0);
      setMapping(suggestMapping(rows[0]));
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
        const h = suggestHeaderRow(read[first]?.rows ?? []);
        setSheets(read);
        setSheetIdx(first);
        setHeaderRow(h);
        setMapping(suggestMapping(read[first]?.rows[h] ?? []));
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof SheetError ? e.message : `อ่านไฟล์ไม่สำเร็จ: ${(e as Error).message}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc.path, doc.kind, ai]);

  function pickSheet(all: Sheet[], i: number) {
    setSheetIdx(i);
    const h = suggestHeaderRow(all[i]?.rows ?? []);
    pickHeader(all[i]?.rows ?? [], h);
  }
  function pickHeader(rows: string[][], h: number) {
    setHeaderRow(h);
    setMapping(suggestMapping(rows[h] ?? []));
    setExcluded(new Set());
  }

  const rows = useMemo(() => sheets?.[sheetIdx]?.rows ?? [], [sheets, sheetIdx]);
  const header = rows[headerRow] ?? [];
  const width = Math.max(0, ...rows.slice(headerRow, headerRow + 50).map((r) => r.length));
  const columns = Array.from({ length: width }, (_, i) => ({ i, text: `${colName(i)}${header[i] ? ` · ${header[i]}` : ""}` }));
  const mappingOk = mapping.description !== undefined && mapping.unit_price !== undefined;
  const parsed = useMemo(() => (mappingOk ? buildRows(rows, headerRow, mapping) : []), [rows, headerRow, mapping, mappingOk]);
  const included = parsed.filter((r) => r.item && !excluded.has(r.rowNo));
  const items = included.map((r) => r.item!);
  const skipped = parsed.filter((r) => !r.item);
  const totals = previewTotals({ vat_mode: vatMode, vat_rate: vatRate, discount_amount: docDiscount }, items);
  const chosen = targets.find((t) => t.baseId === target);

  // totals printed in the file (prefilled from its summary rows, editable) vs the totals computed here
  const detected = useMemo(() => findDocumentTotals(rows, headerRow, mapping, parsed), [rows, headerRow, mapping, parsed]);
  const detectedKey = JSON.stringify(detected);
  useEffect(() => {
    const d = JSON.parse(detectedKey) as ReturnType<typeof findDocumentTotals>;
    setSrcTotals({ subtotal: d.subtotal?.value ?? "", vat: d.vat?.value ?? "", total: d.total?.value ?? "" });
  }, [detectedKey]);
  const computed: Record<TotalKey, number> = { subtotal: totals.subtotal, vat: totals.vat, total: totals.total };
  const checks = (Object.keys(TOTAL_LABEL) as TotalKey[]).map((key) => {
    const raw = srcTotals[key].trim();
    const value = raw === "" ? "" : parseNumber(raw);
    const doc = value ? toScaled(value, 2) : null;
    const ours = toScaled(computed[key].toFixed(2), 2) as bigint;
    return { key, raw, invalid: value === null, doc, ours, diff: doc === null ? null : ours - doc };
  });
  const mismatches = checks.filter((c) => c.diff !== null && c.diff !== BigInt(0));
  const mismatchKey = mismatches.map((c) => `${c.key}:${c.diff}`).join(",");
  useEffect(() => setAckMismatch(false), [mismatchKey]);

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
    setExcluded(new Set());
  }

  function validate(): string {
    if (!mappingOk) return "กรุณาเลือกคอลัมน์ รายละเอียด และ ราคาต่อหน่วย";
    if (!items.length) return "ไม่มีรายการที่นำเข้าได้ — ตรวจแถวหัวตารางและการจับคู่คอลัมน์";
    if (isSupplier) {
      if (!supplierName.trim()) return "กรุณากรอกชื่อ Supplier";
      if (!isCurrency(currency)) return "สกุลเงินต้องเป็นรหัส 3 ตัวอักษร เช่น THB, USD, CNY";
    } else if (target === "new") {
      if (!seriesName.trim()) return "กรุณาตั้งชื่อชุดใบเสนอราคา";
      if (!docNo.trim()) return "กรุณากรอกเลขที่เอกสาร";
    } else if (!chosen || chosen.blocked) return chosen?.blocked ?? "กรุณาเลือกชุดใบเสนอราคา";
    if (vatRateScaled({ vat_mode: vatMode, vat_rate: vatRate }) === null) return "อัตรา VAT ต้องเป็นตัวเลข 0–100";
    const disc = toScaled(docDiscount, 2);
    if (disc === null || disc < BigInt(0)) return "ส่วนลดท้ายเอกสารต้องเป็นตัวเลขไม่ติดลบ";
    if (Number(disc) / 100 > totals.gross) return "ส่วนลดท้ายเอกสารมากกว่ายอดรวมรายการ";
    const bad = checks.find((c) => c.invalid);
    if (bad) return `${TOTAL_LABEL[bad.key]}ในเอกสารต้นฉบับ "${bad.raw}" ไม่ใช่ตัวเลข${numberHint(bad.raw)}`;
    if (mismatches.length && !ackMismatch) return "ยอดไม่ตรงกับเอกสารต้นฉบับ — ตรวจรายการ แล้วติ๊กยืนยันก่อนนำเข้า";
    return "";
  }

  async function submit() {
    if (saving) return;
    const msg = validate();
    setError(msg);
    if (msg) return;
    setSaving(true);
    const dec = (v: string, dp: number) => scaledToString(toScaled(v, dp) ?? BigInt(0), dp);
    const mapped = Object.fromEntries(
      (Object.keys(mapping) as FieldKey[]).map((k) => [k, `${colName(mapping[k]!)}${header[mapping[k]!] ? ` (${header[mapping[k]!]})` : ""}`])
    );
    const warnings = [
      ...(ai?.result.mock ? ["ข้อมูลจำลอง (Mock) — ไม่ได้อ่านจากไฟล์จริง ใช้ทดสอบขั้นตอนเท่านั้น"] : []),
      ...included.filter((r) => r.note).map((r) => `แถว ${r.rowNo}: ${r.note}`),
      ...skipped.filter((r) => r.kind === "invalid").map((r) => `แถว ${r.rowNo}: ${r.note} — ไม่นำเข้า`),
      ...parsed.filter((r) => r.item && excluded.has(r.rowNo)).map((r) => `แถว ${r.rowNo}: ผู้ใช้เลือกไม่นำเข้า`),
    ];
    const common = {
      p_document_id: doc.id,
      p_items: items.map((it) => ({
        item_code: it.item_code,
        description: it.description,
        group_name: it.group_name,
        unit: it.unit,
        quantity: dec(it.quantity, 3),
        unit_price: dec(it.unit_price, 2),
        discount_amount: dec(it.discount_amount, 2),
      })),
      p_source: ai
        ? { file_name: doc.fileName, reader: ai.model, mock: !!ai.result.mock, rows_read: parsed.length, rows_imported: items.length }
        : {
            file_name: doc.fileName,
            sheet: sheets?.[sheetIdx]?.name,
            header_row: headerRow + 1,
            mapping: mapped,
            rows_read: parsed.length,
            rows_imported: items.length,
          },
      p_warnings: warnings,
      // the database recomputes the totals itself, compares them with these and keeps the result for later review
      p_document_totals: Object.fromEntries(checks.filter((c) => c.doc !== null).map((c) => [c.key, scaledToString(c.doc!, 2)])),
      p_request_id: requestId,
      p_extraction_id: ai?.extractionId ?? null,
    };
    const vat = { vat_mode: vatMode, vat_rate: vatMode === "none" ? "0" : dec(vatRate, 2), discount_amount: dec(docDiscount, 2) };
    const { data, error: rpcError } = isSupplier
      ? await createClient().rpc("import_supplier_quote_from_document", {
          ...common,
          p_header: { supplier_name: supplierName.trim(), doc_no: docNo.trim(), doc_date: docDate || null, currency, ...vat },
        })
      : await createClient().rpc("import_quotation_from_document", {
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
    router.push(isSupplier ? `/projects/${projectId}/supplier-quotes/${id}?imported=1` : `/projects/${projectId}/quotes/${id}?imported=1`);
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
          <p className="mt-2 text-xs text-muted">ตรวจทุกแถวกับเอกสารจริงก่อนบันทึก ผลการอ่านอาจผิดได้</p>
        </section>
      )}

      {!ai && (
      <>
      {/* 1. sheet + header row */}
      <section className={section} aria-labelledby="step1">
        <h2 id="step1" className={stepTitle}>{++step}. ตารางในไฟล์</h2>
        <p className="mb-3 text-xs text-muted">{doc.fileName} · เลือกแถวที่เป็นหัวคอลัมน์ ระบบเดาให้แล้ว เปลี่ยนได้</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sheets.length > 1 && (
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="imp-sheet" className={label}>ชีต</label>
              <select id="imp-sheet" value={sheetIdx} onChange={(e) => pickSheet(sheets, Number(e.target.value))} className={control}>
                {sheets.map((s, i) => (
                  <option key={i} value={i}>{s.name} ({s.rows.length} แถว)</option>
                ))}
              </select>
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-1 lg:col-span-2">
            <label htmlFor="imp-header" className={label}>แถวหัวคอลัมน์</label>
            <select id="imp-header" value={headerRow} onChange={(e) => pickHeader(rows, Number(e.target.value))} className={control}>
              {rows.slice(0, 30).map((r, i) => (
                <option key={i} value={i}>
                  แถว {i + 1}: {r.filter(Boolean).slice(0, 4).join(" | ").slice(0, 60) || "(ว่าง)"}
                </option>
              ))}
            </select>
          </div>
        </div>
        {rows.length === 0 && <p className="mt-3 text-sm text-[#b2433d]">ชีตนี้ไม่มีข้อมูล</p>}
        {(sheets[sheetIdx]?.notes.length ?? 0) > 0 && (
          <ul className="mt-3 list-disc space-y-0.5 rounded-[9px] bg-[#fff8e8] py-2 pl-7 pr-3 text-xs text-[#6b4a07]">
            {sheets[sheetIdx].notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        )}
      </section>

      {/* 2. mapping */}
      <section className={section} aria-labelledby="step2">
        <h2 id="step2" className={stepTitle}>{++step}. จับคู่คอลัมน์</h2>
        <p className="mb-3 text-xs text-muted">ไม่ต้องใช้แบบฟอร์มเดียวกันทุกไฟล์ — เลือกว่าคอลัมน์ไหนคือข้อมูลอะไร (* จำเป็น)</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {FIELDS.map((f) => (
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
          ))}
        </div>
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
          <p className="text-sm text-muted">เลือกคอลัมน์ รายละเอียด และ ราคาต่อหน่วย ก่อน</p>
        ) : parsed.length === 0 ? (
          <p className="text-sm text-muted">ไม่พบแถวข้อมูลใต้หัวคอลัมน์ — ลองเลือกแถวหัวคอลัมน์ใหม่</p>
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-[11px] border border-line">
            {parsed.map((r) => {
              const on = !!r.item && !excluded.has(r.rowNo);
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
                      <span aria-hidden className="inline-block h-5 w-5 text-center text-muted">–</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-col gap-1 lg:flex-row lg:items-baseline lg:justify-between lg:gap-4">
                      <p className={`min-w-0 break-words text-sm ${r.item ? "font-semibold text-ink" : "text-muted"}`}>
                        <span className="mr-2 font-mono text-xs text-muted">แถว {r.rowNo}</span>
                        {r.item ? r.item.description : r.cells[mapping.description ?? -1] || r.cells.filter(Boolean).join(" · ")}
                      </p>
                      {r.item && (
                        <p className="shrink-0 text-sm tabular-nums text-ink">
                          {formatQty(r.item.quantity)} {r.item.unit} × {money(Number(r.item.unit_price))}
                          {r.item.discount_amount && Number(r.item.discount_amount) > 0 ? ` − ${money(Number(r.item.discount_amount))}` : ""}
                          {" = "}
                          <span className="font-semibold">{money(lineTotal(r.item))}</span>
                        </p>
                      )}
                    </div>
                    {r.item && (r.item.item_code || r.item.group_name) && (
                      <p className="mt-0.5 text-xs text-muted">{[r.item.item_code, r.item.group_name].filter(Boolean).join(" · ")}</p>
                    )}
                    {r.note && (
                      <p className={`mt-0.5 text-xs ${r.kind === "invalid" ? "text-[#b2433d]" : r.kind === "item" ? "text-[#8f5c05]" : "text-muted"}`}>{r.note}</p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 4. where it goes */}
      <section className={section} aria-labelledby="step4">
        <h2 id="step4" className={stepTitle}>{++step}. {isSupplier ? "บันทึกเป็นราคา Supplier (ฉบับร่าง)" : "บันทึกเป็นฉบับร่าง"}</h2>
        <p className="mb-3 text-xs text-muted">
          {isSupplier
            ? "ต้นทุนจาก Supplier — ไม่นับรวมในมูลค่างานขาย ตรวจกับเอกสารแล้วกด “ตรวจแล้ว บันทึกราคา” ในหน้าถัดไป"
            : "ยังไม่นับเป็นมูลค่างานจนกว่าจะกด “ลูกค้ายืนยันฉบับนี้” ในหน้าถัดไป"}
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {isSupplier ? (
            <>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="imp-supplier" className={label}>ชื่อ Supplier *</label>
                <input id="imp-supplier" list="supplier-names" value={supplierName} onChange={(e) => setSupplierName(e.target.value)} autoComplete="off" className={control} />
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
            <label htmlFor="imp-discount" className={label}>ส่วนลดท้ายเอกสาร ({isSupplier ? currency : "บาท"})</label>
            <input id="imp-discount" inputMode="decimal" value={docDiscount} onChange={(e) => setDocDiscount(e.target.value)} placeholder="0" className={control} />
          </div>
        </div>
        <dl className="ml-auto mt-5 max-w-sm space-y-1.5 border-t border-line pt-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted">รวม {items.length} รายการ</dt>
            <dd className="tabular-nums text-ink">{money(totals.gross)}</dd>
          </div>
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
          <p className="mb-3 mt-0.5 text-xs text-muted">ระบบอ่านจากแถวสรุปท้ายตารางในไฟล์ แก้ได้ถ้าอ่านผิด · เว้นว่าง = ไม่เทียบ</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {checks.map((c) => (
              <div key={c.key} className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`src-${c.key}`} className={label}>
                  {TOTAL_LABEL[c.key]}ในเอกสาร
                  {detected[c.key] && <span className="font-normal text-muted"> (แถว {detected[c.key]!.rowNo})</span>}
                </label>
                <input
                  id={`src-${c.key}`}
                  inputMode="decimal"
                  value={srcTotals[c.key]}
                  onChange={(e) => setSrcTotals((t) => ({ ...t, [c.key]: e.target.value }))}
                  placeholder="ไม่ระบุ"
                  aria-invalid={c.invalid || (c.diff !== null && c.diff !== BigInt(0))}
                  className={control}
                />
                <p className="text-xs tabular-nums" data-check={c.key}>
                  <span className="text-muted">ระบบคำนวณ {money(computed[c.key])} · </span>
                  {c.invalid ? (
                    <span className="font-semibold text-[#b2433d]">✕ ไม่ใช่ตัวเลข</span>
                  ) : c.diff === null ? (
                    <span className="text-muted">ไม่ได้เทียบ</span>
                  ) : c.diff === BigInt(0) ? (
                    <span className="font-semibold text-[#137a52]">✓ ตรงกัน</span>
                  ) : (
                    <span className="font-semibold text-[#b2433d]">
                      ✕ ไม่ตรง (ต่าง {c.diff > BigInt(0) ? "+" : "−"}
                      {money(Math.abs(Number(c.diff)) / 100)})
                    </span>
                  )}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {mismatches.length > 0 && (
        <div role="alert" className="rounded-[12px] border border-[#e8a9a3] bg-[#fdebe9] p-4 text-sm text-[#8e2f2a]" data-testid="totals-mismatch">
          <p className="font-bold">ยอดไม่ตรงกับเอกสารต้นฉบับ</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {mismatches.map((c) => (
              <li key={c.key}>
                {TOTAL_LABEL[c.key]}: เอกสาร {money(Number(c.doc) / 100)} · ระบบคำนวณ {money(Number(c.ours) / 100)}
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
        </p>
      )}

      <div className="fixed bottom-above-nav left-0 right-0 z-30 border-t border-line bg-white p-3 md:static md:border-0 md:bg-transparent md:p-0">
        <div className="flex justify-end gap-2">
          <Link href={cancelHref} className={`${btnSecondary} hidden md:inline-flex`}>ยกเลิก</Link>
          <button type="button" onClick={submit} disabled={saving} className={`${btnPrimary} w-full md:w-auto`}>
            {saving ? "กำลังสร้าง…" : isSupplier ? `บันทึกราคา Supplier (ฉบับร่าง) ${items.length} รายการ` : `สร้างฉบับร่างจาก ${items.length} รายการ`}
          </button>
        </div>
      </div>
    </div>
  );
}
