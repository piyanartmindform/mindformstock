import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { formatDate } from "@/lib/utils";
import { formatProjectDate } from "@/lib/projects";
import { VAT_MODE_LABEL, formatQty, type VatMode } from "@/lib/quotations";
import {
  SUPPLIER_QUOTE_EVENT_LABEL,
  SUPPLIER_QUOTE_STATUS_LABEL,
  SUPPLIER_QUOTE_STATUS_TONE,
  formatMoney,
  type SupplierQuoteStatus,
} from "@/lib/supplierQuotes";
import { DOC_KIND_LABEL, type DocKind } from "@/lib/documents";
import { PageHeading, Panel, PanelHead, StatusPill, linkText } from "../../../ui";
import { OpenDocumentButton } from "../../documents/OpenDocumentButton";
import { SupplierQuoteActions } from "./SupplierQuoteActions";

export const dynamic = "force-dynamic";

const ITEM_COLS = "md:grid-cols-[minmax(0,2.4fr)_90px_130px_110px_140px]";
const TOTAL_NAME = { subtotal: "ยอดก่อน VAT", vat: "VAT", total: "ยอดสุทธิ" } as const;

// One supplier price (a cost). Admin only, also enforced by RLS. Shown in the quoted currency; never part of the
// project's sales value.
export default async function SupplierQuotePage(
  props: {
    params: Promise<{ id: string; sid: string }>;
    searchParams: Promise<{ imported?: string; recorded?: string; voided?: string; replaced?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/projects/${params.id}`);

  const supabase = createClient();
  const { data: sq, error } = await supabase
    .from("supplier_quotes_mf")
    .select("*, project:projects_mf(id, project_code, name), supplier_quote_items_mf(*), document:project_documents_mf!supplier_quotes_mf_document_id_fkey(id, file_name, file_kind, storage_path, archived_at)")
    .eq("id", params.sid)
    .eq("project_id", params.id)
    .maybeSingle();
  if (error) {
    return (
      <p role="alert" className="m-4 rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
        โหลดราคาจาก Supplier ไม่สำเร็จ: {error.message}
      </p>
    );
  }
  if (!sq) notFound();

  const [{ data: events }, { data: directory }, { data: extractions }, { data: related }] = await Promise.all([
    supabase.from("supplier_quote_events_mf").select("id, action, actor, at, detail").eq("supplier_quote_id", sq.id).order("at", { ascending: false }),
    supabase.rpc("mf_user_directory"),
    supabase
      .from("document_extractions_mf")
      .select("id, method, model, warnings, result, created_at")
      .eq("supplier_quote_id", sq.id)
      .order("created_at", { ascending: false })
      .limit(1),
    // the price this one replaces, and the one that replaces it
    supabase.from("supplier_quotes_mf").select("id, doc_no, doc_date, status, supersedes_id, total, currency").or(`supersedes_id.eq.${sq.id}${sq.supersedes_id ? `,id.eq.${sq.supersedes_id}` : ""}`).neq("status", "void"),
  ]);
  const names = new Map(((directory ?? []) as { id: string; full_name: string | null }[]).map((u) => [u.id, u.full_name ?? "-"]));
  const status = sq.status as SupplierQuoteStatus;
  const cur: string = sq.currency;
  const money = (n: number | string) => formatMoney(n, cur);
  const items = ((sq.supplier_quote_items_mf ?? []) as any[]).sort((a, b) => a.line_no - b.line_no);
  const lineDiscounts = items.some((i) => Number(i.discount_amount) > 0);
  const imp = ((extractions ?? []) as any[])[0];
  const warnings: string[] = imp?.warnings ?? [];
  const totalsCheck = imp?.result?.totals_check as
    | { mismatch: boolean; compared: Record<string, { document: number; system: number; difference: number }> }
    | undefined;
  const comparedTotals = (["subtotal", "vat", "total"] as const).filter((k) => totalsCheck?.compared?.[k]);
  const older = ((related ?? []) as any[]).find((r) => r.id === sq.supersedes_id);
  const newer = ((related ?? []) as any[]).find((r) => r.supersedes_id === sq.id);
  const relatedLink = (r: any) => (
    <Link href={`/projects/${params.id}/supplier-quotes/${r.id}`} className={linkText}>
      {r.doc_no ?? "ไม่มีเลขที่"}{r.doc_date && ` · ${formatProjectDate(r.doc_date)}`} · {formatMoney(r.total, r.currency)}
    </Link>
  );
  const listHref = `/projects/${params.id}?tab=supplier`;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-10 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={listHref} className={linkText}>← {sq.project?.name ?? "โปรเจกต์"} · ราคา Supplier</Link>

      <PageHeading
        eyebrow={<>SUPPLIER PRICE · <span className="font-mono">{sq.project?.project_code}</span> · ต้นทุน</>}
        title={sq.supplier_name}
        titleExtra={<StatusPill tone={SUPPLIER_QUOTE_STATUS_TONE[status]}>{SUPPLIER_QUOTE_STATUS_LABEL[status]}</StatusPill>}
        sub={
          <>
            {sq.doc_no ? `เลขที่ ${sq.doc_no}` : "ไม่มีเลขที่เอกสาร"}
            {sq.doc_date && <> · วันที่เอกสาร {formatProjectDate(sq.doc_date)}</>} · สกุลเงิน {cur}
          </>
        }
      />

      <p className="rounded-[10px] border border-line bg-[#f7f9fb] px-4 py-3 text-sm text-[#3b4a5c]">
        ราคาที่ Supplier เสนอเรา (ต้นทุน) — แยกจากใบเสนอราคาขาย และไม่นับรวมในมูลค่างานของโปรเจกต์
      </p>

      {searchParams.imported === "1" && status === "draft" && (
        <div role="status" className="rounded-[10px] border border-[#f1d9a6] bg-[#fff8e8] px-4 py-3 text-sm text-[#6b4a07]">
          <p className="font-semibold">นำเข้า {items.length} รายการจาก &ldquo;{sq.document?.file_name}&rdquo; เป็นฉบับร่างแล้ว</p>
          <p className="mt-0.5">ตรวจรายการและยอดกับเอกสารของ Supplier แล้วกด &ldquo;{sq.supersedes_id ? "ตรวจและแทนที่ฉบับเดิม" : "ตรวจแล้ว บันทึกราคา"}&rdquo; — ถ้าผิดให้ยกเลิกแล้วนำเข้าใหม่</p>
          {warnings.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5">
              {warnings.slice(0, 8).map((w, i) => (
                <li key={i}>{w}</li>
              ))}
              {warnings.length > 8 && <li>และอีก {warnings.length - 8} รายการ</li>}
            </ul>
          )}
        </div>
      )}
      {totalsCheck?.mismatch && status === "draft" && searchParams.imported !== "1" && (
        <p role="alert" className="rounded-[10px] border border-[#e8a9a3] bg-[#fdebe9] px-4 py-3 text-sm text-[#8e2f2a]">
          <span className="font-semibold">ยอดตอนนำเข้าไม่ตรงกับเอกสารต้นฉบับ</span> — ตรวจรายการกับไฟล์ก่อนบันทึก (ดูรายละเอียดที่ &ldquo;เอกสารต้นฉบับ&rdquo;)
        </p>
      )}
      {searchParams.recorded === "1" && status === "recorded" && <Notice>✓ บันทึกราคาแล้ว — ใช้อ้างอิงต้นทุนได้ ไม่นับรวมในมูลค่างานขาย</Notice>}
      {searchParams.replaced === "1" && status === "recorded" && <Notice>✓ แทนที่ราคาเดิมแล้ว — ต้นทุนที่จับคู่ใช้ราคาใหม่ ไปทวนและยืนยันที่ <Link href={`/projects/${params.id}?tab=cost`} className={linkText}>ต้นทุนและกำไร</Link></Notice>}
      {(older || newer) && (
        <div className="space-y-1 rounded-[10px] border border-line bg-white px-4 py-3 text-sm text-ink" data-testid="replacement">
          {older && <p>{status === "draft" ? "ราคาใหม่ที่จะแทน" : "แทนที่"} {relatedLink(older)}{status === "draft" && <span className="text-muted"> — ฉบับเดิมยังใช้อยู่จนกว่าจะกดแทนที่</span>}</p>}
          {newer && <p>{newer.status === "draft" ? "มีราคาใหม่รอตรวจ" : "ถูกแทนที่ด้วย"} {relatedLink(newer)}</p>}
        </div>
      )}
      {searchParams.voided === "1" && status === "void" && <Notice>✓ ยกเลิกราคานี้แล้ว และบันทึกเหตุผลไว้ในประวัติ</Notice>}
      {status === "void" && (
        <p className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
          ยกเลิกเมื่อ {formatDate(sq.voided_at)} โดย {names.get(sq.voided_by) ?? "-"} — เหตุผล: {sq.void_reason}
        </p>
      )}

      <SupplierQuoteActions key={`${sq.status}-${sq.updated_at}`} projectId={params.id} supplierQuoteId={sq.id} status={status} replaces={!!sq.supersedes_id} />

      <Panel>
        <PanelHead title="รายการ" sub={`${items.length} รายการ · ${VAT_MODE_LABEL[sq.vat_mode as VatMode]} · ${cur}`} />
        <div className="overflow-hidden rounded-[11px] border border-line">
          <div className={`hidden bg-[#f7f9fb] px-4 py-2.5 text-xs font-semibold text-muted md:grid md:gap-4 ${ITEM_COLS}`}>
            <span>รหัส / รายการ</span>
            <span className="text-right">จำนวน</span>
            <span className="text-right">ราคา/หน่วย</span>
            <span className="text-right">ส่วนลด</span>
            <span className="text-right">มูลค่ารวม</span>
          </div>
          <ul>
            {items.map((i) => (
              <li key={i.id} className={`flex flex-col gap-1 border-t border-line px-4 py-3 first:border-t-0 md:grid md:items-center md:gap-4 md:first:border-t ${ITEM_COLS}`}>
                <div className="min-w-0">
                  <p className="whitespace-pre-line font-semibold text-ink">{i.description}</p>
                  {(i.item_code || i.group_name) && <p className="text-xs text-muted">{[i.item_code, i.group_name].filter(Boolean).join(" · ")}</p>}
                </div>
                <p className="text-sm tabular-nums text-ink md:text-right">
                  <span className="md:hidden">จำนวน </span>{formatQty(i.quantity)} {i.unit ?? ""}
                </p>
                <p className="text-sm tabular-nums text-ink md:text-right">
                  <span className="md:hidden">ราคา/หน่วย </span>{money(i.unit_price)}
                  {i.material_unit_price !== null && i.material_unit_price !== undefined && (
                    <span className="block text-xs text-muted" data-testid="split">
                      วัสดุ {money(i.material_unit_price)} + แรง {money(i.labour_unit_price)}
                    </span>
                  )}
                </p>
                <p className={`text-sm tabular-nums md:text-right ${Number(i.discount_amount) > 0 ? "text-ink" : "text-muted"} ${lineDiscounts ? "" : "hidden md:block"}`}>
                  <span className="md:hidden">ส่วนลด </span>{Number(i.discount_amount) > 0 ? `-${money(i.discount_amount)}` : "-"}
                </p>
                <p className="font-semibold tabular-nums text-ink md:text-right">{money(i.line_total)}</p>
              </li>
            ))}
          </ul>
        </div>

        <dl className="ml-auto mt-4 max-w-sm space-y-2 text-sm">
          <Sum label="รวมรายการ" value={money(sq.gross_amount)} />
          {Number(sq.discount_amount) > 0 && <Sum label="ส่วนลดท้ายเอกสาร" value={`-${money(sq.discount_amount)}`} />}
          <Sum label="ยอดก่อน VAT" value={money(sq.subtotal)} strong />
          <Sum label={sq.vat_mode === "none" ? "VAT" : `VAT ${Number(sq.vat_rate)}%`} value={sq.vat_mode === "none" ? "ไม่มี" : money(sq.vat_amount)} />
          <div className="flex justify-between gap-4 border-t border-line pt-2 text-base font-bold">
            <dt className="text-ink">ยอดรวมทั้งสิ้น</dt>
            <dd className="tabular-nums text-ink">{money(sq.total)}</dd>
          </div>
        </dl>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHead
            title="เอกสารต้นฉบับ"
            sub="ไฟล์ที่ใช้นำเข้ารายการ — เก็บแบบส่วนตัว"
            action={
              sq.document ? (
                <Link href={`/projects/${params.id}/documents/${sq.document.id}/review?from=supplier:${sq.id}`} className={linkText}>ตรวจกับต้นฉบับ</Link>
              ) : (
                <Link href={`/projects/${params.id}?tab=documents`} className={linkText}>เอกสารทั้งหมด</Link>
              )
            }
          />
          {sq.document ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-all text-sm">
                <StatusPill className="mr-2">{DOC_KIND_LABEL[sq.document.file_kind as DocKind]}</StatusPill>
                <span className="font-semibold text-ink">{sq.document.file_name}</span>
                {sq.document.archived_at && <span className="text-muted"> · เก็บถาวรแล้ว</span>}
              </span>
              <OpenDocumentButton path={sq.document.storage_path} className={linkText} label={`เปิดไฟล์ ${sq.document.file_name}`} />
            </div>
          ) : (
            <p className="text-sm text-muted">ไม่มีไฟล์ต้นฉบับ</p>
          )}
          {imp && (comparedTotals.length > 0 || warnings.length > 0) && (
            <div className="mt-3 border-t border-line pt-3" data-testid="import-review">
              <p className="text-xs font-semibold text-muted">
                ผลตรวจตอนนำเข้า · {formatDate(imp.created_at)}
                {imp.method === "ai" && <> · อ่านด้วย {imp.model}</>}
              </p>
              {comparedTotals.length > 0 && (
                <table className="mt-2 w-full text-sm tabular-nums">
                  <thead>
                    <tr className="text-left text-xs text-muted">
                      <th className="py-1 font-semibold">ยอด</th>
                      <th className="py-1 text-right font-semibold">ในเอกสาร</th>
                      <th className="py-1 text-right font-semibold">ระบบคำนวณ</th>
                      <th className="py-1 text-right font-semibold">ผล</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparedTotals.map((k) => {
                      const c = totalsCheck!.compared[k];
                      const same = Number(c.difference) === 0;
                      return (
                        <tr key={k} className="border-t border-line">
                          <td className="py-1.5">{TOTAL_NAME[k]}</td>
                          <td className="py-1.5 text-right">{money(c.document)}</td>
                          <td className="py-1.5 text-right">{money(c.system)}</td>
                          <td className={`py-1.5 text-right font-semibold ${same ? "text-[#137a52]" : "text-[#b2433d]"}`}>
                            {same ? "✓ ตรง" : `✕ ต่าง ${money(Number(c.difference))}`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              {warnings.length > 0 && (
                <details className="mt-2 text-sm" open={!!totalsCheck?.mismatch}>
                  <summary className="cursor-pointer font-semibold text-[#8f5c05]">ข้อสังเกตจากการนำเข้า ({warnings.length})</summary>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[#6b4a07]">
                    {warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </Panel>

        <Panel>
          <PanelHead title="ประวัติ" sub="บันทึกอัตโนมัติทุกครั้งที่นำเข้า บันทึก หรือยกเลิก" />
          {(events ?? []).length === 0 ? (
            <p className="text-sm text-muted">ยังไม่มีประวัติ</p>
          ) : (
            <ol className="relative ml-1 border-l border-line">
              {((events ?? []) as any[]).map((e) => (
                <li key={e.id} className="relative pb-5 pl-6 text-sm last:pb-0">
                  <span aria-hidden="true" className="absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-brand" />
                  <p className="font-semibold text-ink">{SUPPLIER_QUOTE_EVENT_LABEL[e.action] ?? e.action}</p>
                  {e.action === "voided" && e.detail?.reason && <p className="mt-1 text-sm text-ink">เหตุผล: {e.detail.reason}</p>}
                  {e.action === "imported" && e.detail?.file_name && (
                    <p className="mt-1 text-sm text-ink">
                      จาก {e.detail.file_name}
                      {e.detail.method === "ai" && " (อ่านอัตโนมัติ)"}
                      {Number(e.detail.warnings) > 0 && <> · พบข้อสังเกต {e.detail.warnings} ข้อ</>}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-muted">
                    {new Date(e.at).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" })} · {names.get(e.actor) ?? "-"}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="rounded-[10px] border border-[#bfe6d2] bg-[#e5f6ed] px-4 py-3 text-sm text-[#105f41]">
      {children}
    </p>
  );
}

function Sum({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "font-semibold" : ""}`}>
      <dt className={strong ? "text-ink" : "text-muted"}>{label}</dt>
      <dd className={`tabular-nums ${strong ? "text-[#137bab]" : "text-ink"}`}>{value}</dd>
    </div>
  );
}
