"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import {
  VAT_MODE_LABEL,
  formatBaht,
  lineTotal,
  previewTotals,
  scaledToString,
  splitUnitPrice,
  toScaled,
  vatRateScaled,
  type QuotationHeaderInput,
  type QuotationItemInput,
  type VatMode,
} from "@/lib/quotations";

const EMPTY_ITEM: QuotationItemInput = {
  item_code: "",
  description: "",
  group_name: "",
  unit: "",
  quantity: "1",
  unit_price: "",
  discount_amount: "",
};

// lg and up: one table row per item; below: one card per item (labels visible)
const ITEM_COLS =
  "lg:grid-cols-[68px_minmax(0,2fr)_minmax(0,1fr)_64px_56px_96px_80px_100px_32px]";

const VAT_RATE_ERROR = "อัตรา VAT ต้องเป็นตัวเลข 0–100 (ทศนิยมไม่เกิน 2 ตำแหน่ง)";

export function QuotationForm({
  projectId,
  quotationId,
  initialSeriesName,
  initialHeader,
  initialItems,
  cancelHref,
}: {
  projectId: string;
  quotationId?: string;
  initialSeriesName?: string;
  initialHeader: QuotationHeaderInput;
  initialItems: QuotationItemInput[];
  cancelHref: string;
}) {
  const router = useRouter();
  const isNew = !quotationId;
  const [seriesName, setSeriesName] = useState(initialSeriesName ?? "");
  const [header, setHeader] = useState(initialHeader);
  const [items, setItems] = useState<QuotationItemInput[]>(initialItems.length ? initialItems : [{ ...EMPTY_ITEM }]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const totals = previewTotals(header, items);

  function setH<K extends keyof QuotationHeaderInput>(key: K, v: QuotationHeaderInput[K]) {
    setHeader((h) => ({ ...h, [key]: v }));
  }
  function setItem(i: number, key: keyof QuotationItemInput, v: string) {
    setItems((list) =>
      list.map((it, n) => {
        if (n !== i) return it;
        const next = { ...it, [key]: v };
        // a split line's unit price is always material + labour
        if (key === "material_unit_price" || key === "labour_unit_price") next.unit_price = splitUnitPrice(next) ?? next.unit_price;
        return next;
      })
    );
  }
  const isSplit = (it: QuotationItemInput) => it.material_unit_price !== undefined;
  function toggleSplit(i: number) {
    setItems((list) =>
      list.map((it, n) => {
        if (n !== i) return it;
        if (isSplit(it)) {
          const { material_unit_price: _m, labour_unit_price: _l, ...rest } = it;
          return rest; // keeps the unit price it had (material + labour)
        }
        return { ...it, material_unit_price: it.unit_price, labour_unit_price: "0" };
      })
    );
  }
  function addItem() {
    // keep the previous line's group and unit: lines are usually entered group by group
    setItems((list) => [...list, { ...EMPTY_ITEM, group_name: list.at(-1)?.group_name ?? "", unit: list.at(-1)?.unit ?? "" }]);
  }
  function removeItem(i: number) {
    setItems((list) => (list.length === 1 ? list : list.filter((_, n) => n !== i)));
  }

  function validate(): string {
    if (isNew && !seriesName.trim()) return "กรุณาตั้งชื่อชุดใบเสนอราคา เช่น งานหลัก";
    if (!header.doc_no.trim()) return "กรุณากรอกเลขที่เอกสาร";
    if (header.doc_date && header.valid_until && header.valid_until < header.doc_date) return "วันที่ยืนราคาต้องไม่ก่อนวันที่เอกสาร";
    // checked on the values as they will be stored (quantity 3 dp, money 2 dp), exactly as the database does
    const zero = BigInt(0);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const n = i + 1;
      if (!it.description.trim()) return `รายการที่ ${n}: กรุณากรอกรายละเอียด`;
      const qty = toScaled(it.quantity, 3);
      if (qty === null || qty <= zero) return `รายการที่ ${n}: จำนวนต้องมากกว่า 0 (ทศนิยมไม่เกิน 3 ตำแหน่ง)`;
      const price = toScaled(it.unit_price, 2);
      if (it.unit_price.trim() === "" || price === null) return `รายการที่ ${n}: กรุณากรอกราคาต่อหน่วยเป็นตัวเลข`;
      if (price < zero) return `รายการที่ ${n}: ราคาต่อหน่วยต้องไม่ติดลบ`;
      const disc = toScaled(it.discount_amount, 2);
      if (disc === null || disc < zero) return `รายการที่ ${n}: ส่วนลดต้องเป็นตัวเลขไม่ติดลบ`;
      if (lineTotal(it) < 0) return `รายการที่ ${n}: ส่วนลดมากกว่ามูลค่ารายการ`;
      if (isSplit(it)) {
        const m = toScaled(it.material_unit_price, 2);
        const l = toScaled(it.labour_unit_price, 2);
        if ((it.material_unit_price ?? "").trim() === "" || (it.labour_unit_price ?? "").trim() === "" || m === null || l === null || m < zero || l < zero)
          return `รายการที่ ${n}: ค่าวัสดุและค่าแรงต้องเป็นตัวเลขไม่ติดลบ (ใส่ 0 ได้)`;
      }
    }
    const docDisc = toScaled(header.discount_amount, 2);
    if (docDisc === null || docDisc < zero) return "ส่วนลดท้ายเอกสารต้องเป็นตัวเลขไม่ติดลบ";
    if (vatRateScaled(header) === null) return VAT_RATE_ERROR;
    if (totals.gross < Number(docDisc) / 100) return "ส่วนลดท้ายเอกสารมากกว่ายอดรวมรายการ";
    return "";
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const problem = validate();
    setError(problem);
    if (problem) return;

    setSaving(true);
    const supabase = createClient();
    // send the values already rounded to what the database stores, as exact decimal strings
    const dec = (v: string, dp: number) => scaledToString(toScaled(v, dp) ?? BigInt(0), dp);
    const { data, error: rpcError } = await supabase.rpc("save_quotation_draft", {
      p_id: quotationId ?? null,
      p_project_id: projectId,
      p_series_name: isNew ? seriesName.trim() : null,
      p_header: {
        doc_no: header.doc_no.trim(),
        doc_date: header.doc_date || null,
        valid_until: header.valid_until || null,
        vat_mode: header.vat_mode,
        vat_rate: header.vat_mode === "none" ? "0" : dec(header.vat_rate, 2),
        discount_amount: dec(header.discount_amount, 2),
        notes: header.notes,
      },
      p_items: items.map((it) => ({
        item_code: it.item_code,
        description: it.description,
        group_name: it.group_name,
        unit: it.unit,
        quantity: dec(it.quantity, 3),
        unit_price: dec(it.unit_price, 2),
        discount_amount: dec(it.discount_amount, 2),
        product_id: null,
        line_id: it.line_id ?? null, // always sent: null = new line
        // both keys always sent (null = no split): the database refuses a payload without them for lines that have one
        material_unit_price: isSplit(it) ? dec(it.material_unit_price ?? "", 2) : null,
        labour_unit_price: isSplit(it) ? dec(it.labour_unit_price ?? "", 2) : null,
      })),
    });
    const id = (data as { id?: string } | null)?.id;
    if (rpcError || !id) {
      setSaving(false);
      setError(rpcError ? friendlyDbError(rpcError) : "บันทึกไม่สำเร็จ");
      return;
    }
    // navigate only after the database confirmed the save
    router.push(`/projects/${projectId}/quotes/${id}?saved=1`);
    router.refresh();
  }

  const field = "flex min-w-0 flex-col gap-1";
  const label = "text-[13px] font-semibold text-ink md:text-xs";
  const control =
    "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink placeholder:text-[#8793a2] md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4] disabled:bg-[#f7f9fb] disabled:text-muted";
  const cell = control; // compact from md up, like the header fields
  const cellLabel = "text-xs font-semibold text-muted lg:sr-only";

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pb-28 md:pb-0" noValidate>
      <section className="rounded-[14px] border border-line bg-white p-4">
        <h2 className="mb-3 text-base font-bold text-ink md:text-sm">ข้อมูลเอกสาร</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {isNew ? (
            <div className={`${field} sm:col-span-2`}>
              <label htmlFor="series-name" className={label}>ชื่อชุดใบเสนอราคา *</label>
              <input
                id="series-name"
                value={seriesName}
                onChange={(e) => setSeriesName(e.target.value)}
                placeholder="เช่น งานหลัก, งานเพิ่มเติม, งานระบบไฟฟ้า"
                maxLength={120}
                className={control}
              />
              <p className="text-xs text-muted">แต่ละชุดมีฉบับแก้ไขของตัวเอง มูลค่างานนับเฉพาะฉบับที่ลูกค้ายืนยันล่าสุดของแต่ละชุด</p>
            </div>
          ) : (
            <div className={`${field} sm:col-span-2`}>
              <span className={label}>ชุดใบเสนอราคา</span>
              <p className="flex h-12 items-center rounded-[9px] border border-line bg-[#f7f9fb] px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm">{initialSeriesName}</p>
            </div>
          )}
          <div className={field}>
            <label htmlFor="doc-no" className={label}>เลขที่เอกสาร *</label>
            <input
              id="doc-no"
              value={header.doc_no}
              onChange={(e) => setH("doc_no", e.target.value)}
              placeholder="ตามที่พิมพ์บนใบเสนอราคา เช่น QT-261215-03"
              maxLength={80}
              className={control}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className={field}>
              <label htmlFor="doc-date" className={label}>วันที่เอกสาร</label>
              <input id="doc-date" type="date" value={header.doc_date} onChange={(e) => setH("doc_date", e.target.value)} className={control} />
            </div>
            <div className={field}>
              <label htmlFor="valid-until" className={label}>ยืนราคาถึง</label>
              <input
                id="valid-until"
                type="date"
                value={header.valid_until}
                min={header.doc_date || undefined}
                onChange={(e) => setH("valid_until", e.target.value)}
                className={control}
              />
            </div>
          </div>
          <div className={field}>
            <label htmlFor="vat-mode" className={label}>ภาษีมูลค่าเพิ่ม</label>
            <select id="vat-mode" value={header.vat_mode} onChange={(e) => setH("vat_mode", e.target.value as VatMode)} className={control}>
              {(Object.keys(VAT_MODE_LABEL) as VatMode[]).map((m) => (
                <option key={m} value={m}>{VAT_MODE_LABEL[m]}</option>
              ))}
            </select>
          </div>
          <div className={field}>
            <label htmlFor="vat-rate" className={label}>อัตรา VAT (%)</label>
            <input
              id="vat-rate"
              inputMode="decimal"
              value={header.vat_mode === "none" ? "0" : header.vat_rate}
              disabled={header.vat_mode === "none"}
              onChange={(e) => setH("vat_rate", e.target.value)}
              aria-invalid={!totals.vatValid}
              aria-describedby={totals.vatValid ? undefined : "vat-rate-error"}
              className={control}
            />
            {!totals.vatValid && (
              <p id="vat-rate-error" className="mt-1 text-sm text-[#b2433d]">{VAT_RATE_ERROR}</p>
            )}
          </div>
          <div className={`${field} sm:col-span-2`}>
            <label htmlFor="q-notes" className={label}>หมายเหตุ</label>
            <textarea
              id="q-notes"
              rows={2}
              value={header.notes}
              onChange={(e) => setH("notes", e.target.value)}
              placeholder="เงื่อนไขหรือรายละเอียดเพิ่มเติม (ถ้ามี)"
              className={`${control} h-auto py-3`}
            />
          </div>
        </div>
      </section>

      <section className="rounded-[14px] border border-line bg-white p-4">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ink md:text-sm">รายการ</h2>
            <p className="mt-0.5 text-xs text-muted">
              {header.vat_mode === "inclusive" ? "กรอกราคาที่รวม VAT แล้ว" : "กรอกราคาก่อน VAT"} · ไม่ต้องผูกกับสินค้าในสต็อก
            </p>
          </div>
          <span className="whitespace-nowrap text-sm text-muted">{items.length} รายการ</span>
        </div>

        <div className={`hidden gap-2 px-1 pb-2 text-xs font-semibold text-muted lg:grid ${ITEM_COLS}`}>
          <span>รหัส</span>
          <span>รายละเอียด *</span>
          <span>กลุ่มงาน</span>
          <span className="text-right">จำนวน *</span>
          <span>หน่วย</span>
          <span className="text-right">ราคา/หน่วย *</span>
          <span className="text-right">ส่วนลด</span>
          <span className="text-right">รวม</span>
          <span />
        </div>
        <ol className="space-y-3 lg:space-y-1.5">
          {items.map((it, i) => {
            const id = (k: string) => `item-${i}-${k}`;
            return (
              <li
                key={i}
                aria-label={`รายการที่ ${i + 1}`}
                className={`grid grid-cols-2 gap-x-3 gap-y-2 rounded-[11px] border border-line p-3 lg:items-center lg:gap-2 lg:rounded-none lg:border-0 lg:p-1 ${ITEM_COLS}`}
              >
                <p className="col-span-2 flex items-center justify-between text-sm font-bold text-ink lg:hidden">
                  รายการที่ {i + 1}
                  <span className="font-semibold tabular-nums text-[#137bab]">{formatBaht(lineTotal(it))}</span>
                </p>
                <div className={field}>
                  <label htmlFor={id("code")} className={cellLabel}>รหัส</label>
                  <input id={id("code")} value={it.item_code} onChange={(e) => setItem(i, "item_code", e.target.value)} className={cell} />
                </div>
                <div className={`${field} col-span-2 row-start-2 lg:col-span-1 lg:row-start-auto`}>
                  <label htmlFor={id("desc")} className={cellLabel}>รายละเอียด *</label>
                  <textarea
                    id={id("desc")}
                    value={it.description}
                    onChange={(e) => setItem(i, "description", e.target.value)}
                    rows={Math.min(6, it.description.split("\n").length)}
                    className={`${cell} h-auto min-h-12 resize-y py-2.5 md:min-h-10 md:py-2`}
                  />
                </div>
                <div className={field}>
                  <label htmlFor={id("group")} className={cellLabel}>กลุ่มงาน</label>
                  <input id={id("group")} value={it.group_name} onChange={(e) => setItem(i, "group_name", e.target.value)} className={cell} />
                </div>
                <div className={field}>
                  <label htmlFor={id("qty")} className={cellLabel}>จำนวน *</label>
                  <input id={id("qty")} inputMode="decimal" value={it.quantity} onChange={(e) => setItem(i, "quantity", e.target.value)} className={`${cell} lg:text-right`} />
                </div>
                <div className={field}>
                  <label htmlFor={id("unit")} className={cellLabel}>หน่วย</label>
                  <input id={id("unit")} value={it.unit} onChange={(e) => setItem(i, "unit", e.target.value)} className={cell} />
                </div>
                <div className={field}>
                  <label htmlFor={id("price")} className={cellLabel}>ราคา/หน่วย *</label>
                  <input
                    id={id("price")}
                    inputMode="decimal"
                    value={it.unit_price}
                    readOnly={isSplit(it)}
                    aria-describedby={isSplit(it) ? id("split") : undefined}
                    onChange={(e) => setItem(i, "unit_price", e.target.value)}
                    className={`${cell} lg:text-right read-only:bg-[#f7f9fb]`}
                  />
                </div>
                <div className={field}>
                  <label htmlFor={id("disc")} className={cellLabel}>ส่วนลด (บาท)</label>
                  <input id={id("disc")} inputMode="decimal" value={it.discount_amount} onChange={(e) => setItem(i, "discount_amount", e.target.value)} placeholder="0" className={`${cell} lg:text-right`} />
                </div>
                <p className="hidden text-right text-sm font-semibold tabular-nums text-ink lg:block">{formatBaht(lineTotal(it))}</p>
                <div id={id("split")} className="col-span-2 flex flex-wrap items-end gap-x-3 gap-y-2 lg:col-span-full lg:pl-[76px]">
                  {isSplit(it) && (
                    <>
                      <div className={`${field} w-[calc(50%-6px)] lg:w-36`}>
                        <label htmlFor={id("mat")} className="text-xs font-semibold text-muted">ค่าวัสดุ/หน่วย</label>
                        <input id={id("mat")} inputMode="decimal" value={it.material_unit_price} onChange={(e) => setItem(i, "material_unit_price", e.target.value)} className={`${cell} text-right`} />
                      </div>
                      <div className={`${field} w-[calc(50%-6px)] lg:w-36`}>
                        <label htmlFor={id("lab")} className="text-xs font-semibold text-muted">ค่าแรง/หน่วย</label>
                        <input id={id("lab")} inputMode="decimal" value={it.labour_unit_price} onChange={(e) => setItem(i, "labour_unit_price", e.target.value)} className={`${cell} text-right`} />
                      </div>
                      <p className="pb-2 text-xs text-muted">ราคา/หน่วย = ค่าวัสดุ + ค่าแรง</p>
                    </>
                  )}
                  <button type="button" onClick={() => toggleSplit(i)} className="inline-flex min-h-[44px] items-center text-xs font-semibold text-[#1676a8] hover:underline md:min-h-8">
                    {isSplit(it) ? "ไม่แยกค่าวัสดุ/ค่าแรง" : "แยกค่าวัสดุ/ค่าแรง"}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => removeItem(i)}
                  disabled={items.length === 1}
                  aria-label={`ลบรายการที่ ${i + 1}`}
                  className="col-span-2 inline-flex min-h-[44px] items-center md:min-h-10 justify-center rounded-[9px] border border-[#f3c9c5] text-sm font-semibold text-[#b2433d] hover:bg-[#fdebe9] disabled:cursor-not-allowed disabled:opacity-40 lg:col-span-1 lg:border-transparent"
                >
                  <span className="lg:hidden">ลบรายการนี้</span>
                  <span aria-hidden className="hidden lg:inline">✕</span>
                </button>
              </li>
            );
          })}
        </ol>
        <button
          type="button"
          onClick={addItem}
          className="mt-3 inline-flex min-h-[48px] w-full md:min-h-10 items-center justify-center rounded-[9px] border border-dashed border-[#9dd8f4] bg-[#f2faff] text-sm font-semibold text-[#1676a8] hover:bg-[#e7f4fc] lg:w-auto lg:px-5"
        >
          + เพิ่มรายการ
        </button>

        <dl className="mt-5 ml-auto max-w-sm space-y-2 border-t border-line pt-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted">รวมรายการ (หลังส่วนลดรายรายการ)</dt>
            <dd className="tabular-nums text-ink">{formatBaht(totals.gross)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt><label htmlFor="doc-discount" className="text-muted">ส่วนลดท้ายเอกสาร (บาท)</label></dt>
            <dd>
              <input
                id="doc-discount"
                inputMode="decimal"
                value={header.discount_amount}
                onChange={(e) => setH("discount_amount", e.target.value)}
                placeholder="0"
                className="h-11 w-32 rounded-[9px] border border-[#d5dee7] bg-white px-2.5 text-right text-base text-ink md:h-10 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]"
              />
            </dd>
          </div>
          <div className="flex justify-between gap-4 font-semibold">
            <dt className="text-ink">มูลค่าก่อน VAT</dt>
            <dd className="tabular-nums text-[#137bab]">{formatBaht(totals.subtotal)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">VAT {header.vat_mode === "none" || !totals.vatValid ? "" : `${header.vat_rate}%`}</dt>
            <dd className="tabular-nums text-ink">
              {header.vat_mode === "none" ? "ไม่มี" : totals.vatValid ? formatBaht(totals.vat) : "ตรวจอัตรา VAT"}
            </dd>
          </div>
          <div className="flex justify-between gap-4 border-t border-line pt-2 text-base font-bold">
            <dt className="text-ink">ยอดรวมทั้งสิ้น</dt>
            <dd className="tabular-nums text-ink">{formatBaht(totals.total)}</dd>
          </div>
          <p className="text-xs text-muted">ตัวเลขนี้คำนวณระหว่างพิมพ์ ระบบจะคำนวณซ้ำตอนบันทึก</p>
        </dl>
      </section>

      {error && (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>
      )}

      <div className="fixed bottom-above-nav left-0 right-0 z-30 flex gap-2 border-t border-line bg-white p-3 md:static md:justify-end md:border-0 md:bg-transparent md:p-0">
        <Link href={cancelHref} className="hidden min-h-[48px] items-center justify-center rounded-[9px] border border-line bg-white px-5 md:min-h-10 md:px-4 text-sm font-semibold text-ink hover:bg-[#f1f7fb] md:inline-flex">
          ยกเลิก
        </Link>
        <button
          type="submit"
          disabled={saving}
          aria-busy={saving}
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[9px] border border-brand bg-brand px-6 text-base font-semibold md:min-h-10 md:px-5 md:text-sm text-white hover:bg-[#1676a8] disabled:cursor-not-allowed disabled:opacity-60 md:w-auto"
        >
          {saving && <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
          บันทึกฉบับร่าง
        </button>
      </div>
    </form>
  );
}
