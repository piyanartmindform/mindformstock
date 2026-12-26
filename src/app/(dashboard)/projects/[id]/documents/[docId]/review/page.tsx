import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { formatDate } from "@/lib/utils";
import { DOC_TYPE_LABEL, type DocKind, type DocType } from "@/lib/documents";
import { QUOTATION_STATUS_LABEL, QUOTATION_STATUS_TONE, VAT_MODE_LABEL, formatQty, type QuotationStatus, type VatMode } from "@/lib/quotations";
import { SUPPLIER_QUOTE_STATUS_LABEL, SUPPLIER_QUOTE_STATUS_TONE, formatMoney, type SupplierQuoteStatus } from "@/lib/supplierQuotes";
import { PageHeading, Panel, StatusPill, btnSecondary, linkText } from "../../../../ui";
import { SourceSplit } from "../../SourceSplit";
import { RetryButton } from "../../RetryButton";

export const dynamic = "force-dynamic";

type Item = {
  id: string; line_no: number; item_code: string | null; description: string; unit: string | null; quantity: string; unit_price: string;
  discount_amount: string; line_total: string; material_unit_price?: string | null; labour_unit_price?: string | null;
};
type Imported = {
  key: string;
  kind: "sales" | "supplier";
  title: string;
  href: string;
  status: { label: string; tone: "success" | "warning" | "gray" | "danger" };
  currency: string;
  vatMode: VatMode;
  vatRate: number;
  gross: string;
  discount: string;
  subtotal: string;
  vat: string;
  total: string;
  items: Item[];
  createdAt: string;
  check?: { method: string; model: string | null; warnings: string[]; compared: [string, { document: number; system: number; difference: number }][]; mismatch: boolean };
};
const TOTAL_NAME: Record<string, string> = { subtotal: "ยอดก่อน VAT", vat: "VAT", total: "ยอดสุทธิ" };

// Check an import against its original: the document on one side, everything imported from it on the other
// (sales drafts/revisions and supplier prices, void ones included so nothing disappears from the history).
// Admin only (also enforced by RLS on every table read here).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// where "back" goes: the quotation / supplier price the user came from, else the project's documents
function backLink(projectId: string, from?: string): { href: string; label: string } {
  const [kind, id] = (from ?? "").split(":");
  if (UUID.test(id ?? "") && kind === "quote") return { href: `/projects/${projectId}/quotes/${id}`, label: "← กลับไปที่ใบเสนอราคา" };
  if (UUID.test(id ?? "") && kind === "supplier") return { href: `/projects/${projectId}/supplier-quotes/${id}`, label: "← กลับไปที่ราคา Supplier" };
  return { href: `/projects/${projectId}?tab=documents`, label: "← กลับไปที่เอกสารของโปรเจกต์" };
}

export default async function DocumentReviewPage(
  props: { params: Promise<{ id: string; docId: string }>; searchParams: Promise<{ from?: string }> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/projects/${params.id}`);
  const back = backLink(params.id, searchParams.from);

  const supabase = createClient();
  const { data: doc, error: docError } = await supabase
    .from("project_documents_mf")
    .select("id, project_id, file_name, file_kind, doc_type, storage_path, quotation_id, project:projects_mf(project_code, name)")
    .eq("id", params.docId)
    .eq("project_id", params.id)
    .maybeSingle<{ id: string; project_id: string; file_name: string; file_kind: DocKind; doc_type: DocType; storage_path: string; quotation_id: string | null; project: { project_code: string; name: string } | null }>();
  // a failed read is not "this document doesn't exist": say so, keep the way back, offer to retry
  if (docError) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-5 px-3 pb-10 pt-5 sm:px-5 md:px-8 md:pt-7">
        <Link href={back.href} className={linkText}>{back.label}</Link>
        <PageHeading eyebrow="เอกสารของโปรเจกต์" title="ตรวจกับเอกสารต้นฉบับ" />
        <LoadError what="ข้อมูลเอกสาร" />
      </div>
    );
  }
  if (!doc) notFound();

  const { data: xs, error: xError } = await supabase
    .from("document_extractions_mf")
    .select("id, method, model, warnings, result, quotation_id, supplier_quote_id, created_at")
    .eq("document_id", doc.id)
    .eq("status", "applied");
  const extractions = (xs ?? []) as any[];
  const salesIds = Array.from(new Set([doc.quotation_id, ...extractions.map((x) => x.quotation_id)].filter(Boolean))) as string[];

  const [{ data: sales, error: salesError }, { data: supplier, error: supplierError }] = await Promise.all([
    salesIds.length
      ? supabase.from("quotations_mf").select("*, series:quotation_series_mf(name), quotation_items_mf(*)").in("id", salesIds)
      : Promise.resolve({ data: [] as any[], error: null }),
    supabase.from("supplier_quotes_mf").select("*, supplier_quote_items_mf(*)").eq("document_id", doc.id),
  ]);

  const loadFailed = !!(xError || salesError || supplierError);
  const checkOf = (x: any): Imported["check"] =>
    x && {
      method: x.method,
      model: x.model,
      warnings: x.warnings ?? [],
      compared: Object.entries(x.result?.totals_check?.compared ?? {}) as any,
      mismatch: !!x.result?.totals_check?.mismatch,
    };
  const imported: Imported[] = [
    ...((sales ?? []) as any[]).map((q) => ({
      key: q.id,
      kind: "sales" as const,
      title: `ใบเสนอราคาขาย ${q.doc_no} Rev.${q.revision_no}${q.series?.name ? ` · ${q.series.name}` : ""}`,
      href: `/projects/${params.id}/quotes/${q.id}`,
      status: { label: QUOTATION_STATUS_LABEL[q.status as QuotationStatus], tone: QUOTATION_STATUS_TONE[q.status as QuotationStatus] },
      currency: "THB",
      vatMode: q.vat_mode, vatRate: Number(q.vat_rate),
      gross: q.gross_amount, discount: q.discount_amount, subtotal: q.subtotal, vat: q.vat_amount, total: q.total,
      items: q.quotation_items_mf ?? [],
      createdAt: q.created_at,
      check: checkOf(extractions.find((x) => x.quotation_id === q.id)),
    })),
    ...((supplier ?? []) as any[]).map((s) => ({
      key: s.id,
      kind: "supplier" as const,
      title: `ราคา Supplier · ${s.supplier_name}${s.doc_no ? ` · ${s.doc_no}` : ""}`,
      href: `/projects/${params.id}/supplier-quotes/${s.id}`,
      status: { label: SUPPLIER_QUOTE_STATUS_LABEL[s.status as SupplierQuoteStatus], tone: SUPPLIER_QUOTE_STATUS_TONE[s.status as SupplierQuoteStatus] },
      currency: s.currency,
      vatMode: s.vat_mode, vatRate: Number(s.vat_rate),
      gross: s.gross_amount, discount: s.discount_amount, subtotal: s.subtotal, vat: s.vat_amount, total: s.total,
      items: s.supplier_quote_items_mf ?? [],
      createdAt: s.created_at,
      check: checkOf(extractions.find((x) => x.supplier_quote_id === s.id)),
    })),
  ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-5 px-3 pb-10 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={back.href} className={linkText}>{back.label}</Link>
      <PageHeading
        eyebrow={<span className="font-mono">{doc.project?.project_code}</span>}
        title="ตรวจกับเอกสารต้นฉบับ"
        sub={`${doc.file_name} · ${DOC_TYPE_LABEL[doc.doc_type]} — ดูต้นฉบับคู่กับข้อมูลที่นำเข้าในระบบ เทียบทีละรายการ`}
      />
      <SourceSplit source={{ path: doc.storage_path, fileName: doc.file_name, kind: doc.file_kind }} dataLabel={loadFailed ? "ข้อมูลในระบบ" : `ข้อมูลในระบบ (${imported.length})`}>
        <div className="space-y-4" data-testid="review-data">
          {loadFailed ? (
            <LoadError what="ข้อมูลที่นำเข้าจากเอกสารนี้" />
          ) : (
            imported.length === 0 && (
              <Panel>
                <div data-testid="review-empty">
                  <p className="font-semibold text-ink">ยังไม่มีข้อมูลที่นำเข้าจากเอกสารนี้</p>
                  <p className="mt-1 text-sm text-muted">
                    เอกสารนี้ยังไม่เคยถูกนำเข้าเป็นใบเสนอราคาขายหรือราคา Supplier และยังไม่ได้ผูกกับใบเสนอราคาใด
                  </p>
                  <Link href={`/projects/${params.id}?tab=documents`} className={`${linkText} mt-2 inline-block`}>ไปที่รายการเอกสาร</Link>
                </div>
              </Panel>
            )
          )}
          {!loadFailed && imported.map((r) => (
            <ImportedPanel key={r.key} r={r} />
          ))}
        </div>
      </SourceSplit>
    </div>
  );
}

function ImportedPanel({ r }: { r: Imported }) {
  const money = (n: string | number) => formatMoney(n, r.currency);
  const items = [...r.items].sort((a, b) => a.line_no - b.line_no);
  return (
    <Panel className={r.status.tone === "gray" || r.status.tone === "danger" ? "opacity-80" : ""}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2" data-imported={r.kind}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {r.kind === "supplier" && <StatusPill tone="warning">ต้นทุน · Supplier</StatusPill>}
            <StatusPill tone={r.status.tone}>{r.status.label}</StatusPill>
          </div>
          <h2 className="mt-1 break-words text-base font-bold text-ink">{r.title}</h2>
          <p className="text-xs text-muted">
            นำเข้า {formatDate(r.createdAt)} · {items.length} รายการ · {VAT_MODE_LABEL[r.vatMode]} · {r.currency}
            {r.check?.method === "ai" && <> · อ่านด้วย {r.check.model}</>}
          </p>
        </div>
        <Link href={r.href} className={linkText}>เปิดรายละเอียด</Link>
      </div>

      {r.check?.mismatch && (
        <p role="alert" className="mb-3 rounded-[9px] border border-[#e8a9a3] bg-[#fdebe9] px-3 py-2 text-sm text-[#8e2f2a]">
          ยอดตอนนำเข้าไม่ตรงกับเอกสาร — เทียบรายการกับต้นฉบับ
        </p>
      )}

      <ol className="overflow-hidden rounded-[11px] border border-line">
        {items.map((i) => (
          <li key={i.id} className="grid grid-cols-[24px_minmax(0,1fr)_auto] gap-x-3 border-t border-line px-3 py-2.5 first:border-t-0">
            <span className="pt-0.5 text-xs tabular-nums text-muted">{i.line_no}</span>
            <div className="min-w-0">
              <p className="whitespace-pre-line text-sm font-semibold text-ink">{i.description}</p>
              <p className="text-xs tabular-nums text-muted">
                {i.item_code && <>{i.item_code} · </>}
                {formatQty(i.quantity)} {i.unit ?? ""} × {money(i.unit_price)}
                {i.material_unit_price != null && <> (วัสดุ {money(i.material_unit_price)} + แรง {money(i.labour_unit_price ?? 0)})</>}
                {Number(i.discount_amount) > 0 && <> − ส่วนลด {money(i.discount_amount)}</>}
              </p>
            </div>
            <p className="text-right text-sm font-semibold tabular-nums text-ink">{money(i.line_total)}</p>
          </li>
        ))}
      </ol>

      <dl className="ml-auto mt-3 max-w-xs space-y-1 text-sm">
        <Row label="รวมรายการ" value={money(r.gross)} />
        {Number(r.discount) > 0 && <Row label="ส่วนลดท้ายเอกสาร" value={`-${money(r.discount)}`} />}
        <Row label="ยอดก่อน VAT" value={money(r.subtotal)} />
        <Row label={r.vatMode === "none" ? "VAT" : `VAT ${r.vatRate}%`} value={r.vatMode === "none" ? "ไม่มี" : money(r.vat)} />
        <Row label="ยอดรวมทั้งสิ้น" value={money(r.total)} strong />
      </dl>

      {r.check && (r.check.compared.length > 0 || r.check.warnings.length > 0) && (
        <div className="mt-3 border-t border-line pt-3 text-sm">
          {r.check.compared.length > 0 && (
            <table className="w-full tabular-nums">
              <caption className="pb-1 text-left text-xs font-semibold text-muted">เทียบยอดกับเอกสาร (ตอนนำเข้า)</caption>
              <tbody>
                {r.check.compared.map(([k, c]) => (
                  <tr key={k} className="border-t border-line">
                    <th scope="row" className="py-1 text-left font-normal text-muted">{TOTAL_NAME[k] ?? k}</th>
                    <td className="py-1 text-right">{money(c.document)}</td>
                    <td className={`py-1 text-right font-semibold ${c.difference === 0 ? "text-[#1f7a43]" : "text-[#b2433d]"}`}>
                      {c.difference === 0 ? "✓ ตรง" : `ต่าง ${money(c.difference)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {r.check.warnings.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-[#6b4a07]">
              {r.check.warnings.slice(0, 6).map((w, i) => (
                <li key={i}>{w}</li>
              ))}
              {r.check.warnings.length > 6 && <li>และอีก {r.check.warnings.length - 6} รายการ</li>}
            </ul>
          )}
        </div>
      )}
    </Panel>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "border-t border-line pt-1.5 font-bold" : ""}`}>
      <dt className={strong ? "text-ink" : "text-muted"}>{label}</dt>
      <dd className="tabular-nums text-ink">{value}</dd>
    </div>
  );
}

// Shown when a query failed. Says plainly that the data may well exist, so nobody concludes it was lost.
function LoadError({ what }: { what: string }) {
  return (
    <div role="alert" className="rounded-[12px] border border-[#e8a9a3] bg-[#fdebe9] px-4 py-3 text-sm text-[#8e2f2a]" data-testid="review-load-error">
      <p className="font-semibold">โหลด{what}ไม่สำเร็จ</p>
      <p className="mt-1">ข้อมูลยังอยู่ในระบบ — หน้านี้แค่ดึงข้อมูลมาแสดงไม่ได้ในตอนนี้ (เช่น การเชื่อมต่อขัดข้อง) ลองโหลดใหม่ ถ้ายังไม่ได้ให้แจ้งผู้ดูแลระบบ</p>
      <div className="mt-2">
        <RetryButton className={btnSecondary} />
      </div>
    </div>
  );
}
