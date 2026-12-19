import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { formatDate } from "@/lib/utils";
import { formatProjectDate } from "@/lib/projects";
import {
  QUOTATION_EVENT_LABEL,
  QUOTATION_STATUS_LABEL,
  QUOTATION_STATUS_TONE,
  VAT_MODE_LABEL,
  formatBaht,
  formatQty,
  type QuotationStatus,
  type VatMode,
} from "@/lib/quotations";
import { PageHeading, Panel, PanelHead, StatusPill, linkText } from "../../../ui";
import { QuotationActions } from "./QuotationActions";

export const dynamic = "force-dynamic";

const ITEM_COLS = "md:grid-cols-[minmax(0,2.4fr)_minmax(0,1fr)_90px_120px_100px_130px]";

export default async function QuotationPage({
  params,
  searchParams,
}: {
  params: { id: string; qid: string };
  searchParams: { saved?: string; confirmed?: string; voided?: string };
}) {
  // quotations and prices are admin-only (also enforced by RLS: non-admins read no rows)
  const role = await getCurrentUserRole();
  if (role !== "admin") redirect(`/projects/${params.id}`);

  const supabase = createClient();
  const { data: q, error } = await supabase
    .from("quotations_mf")
    .select("*, series:quotation_series_mf(id, name), project:projects_mf(id, project_code, name, customer:customers_mf(name)), quotation_items_mf(*)")
    .eq("id", params.qid)
    .eq("project_id", params.id)
    .maybeSingle();
  if (error) {
    return (
      <p role="alert" className="m-4 rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
        โหลดใบเสนอราคาไม่สำเร็จ: {error.message}
      </p>
    );
  }
  if (!q) notFound();

  const [{ data: revisions }, { data: events }, { data: directory }] = await Promise.all([
    supabase
      .from("quotations_mf")
      .select("id, doc_no, revision_no, status, subtotal, doc_date")
      .eq("series_id", q.series_id)
      .order("revision_no", { ascending: false }),
    supabase.from("quotation_events_mf").select("id, action, actor, at, detail").eq("quotation_id", q.id).order("at", { ascending: false }),
    supabase.rpc("mf_user_directory"),
  ]);
  const names = new Map(((directory ?? []) as { id: string; full_name: string | null }[]).map((u) => [u.id, u.full_name ?? "-"]));
  const status = q.status as QuotationStatus;
  const items = ((q.quotation_items_mf ?? []) as any[]).sort((a, b) => a.line_no - b.line_no);
  const revs = (revisions ?? []) as any[];
  const confirmedOther = revs.find((r) => r.status === "confirmed" && r.id !== q.id);
  const projectHref = `/projects/${params.id}?tab=quotes`;
  const lineDiscounts = items.some((i) => Number(i.discount_amount) > 0);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-10 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href={projectHref} className={linkText}>← {q.project?.name ?? "โปรเจกต์"} · ใบเสนอราคา</Link>

      <PageHeading
        eyebrow={<>QUOTATION · <span className="font-mono">{q.project?.project_code}</span> · {q.series?.name}</>}
        title={<>{q.doc_no} <span className="text-muted">Rev.{q.revision_no}</span></>}
        titleExtra={<StatusPill tone={QUOTATION_STATUS_TONE[status]}>{QUOTATION_STATUS_LABEL[status]}</StatusPill>}
        sub={
          <>
            {q.project?.customer?.name ?? "-"} · วันที่เอกสาร {formatProjectDate(q.doc_date)}
            {q.valid_until && <> · ยืนราคาถึง {formatProjectDate(q.valid_until)}</>}
          </>
        }
      />

      {searchParams.saved === "1" && <Notice>✓ บันทึกฉบับร่างแล้ว — เมื่อลูกค้าตกลง กด &ldquo;ลูกค้ายืนยันฉบับนี้&rdquo;</Notice>}
      {searchParams.confirmed === "1" && status === "confirmed" && <Notice>✓ บันทึกว่าลูกค้ายืนยันฉบับนี้แล้ว มูลค่างานของโปรเจกต์อัปเดตแล้ว</Notice>}
      {searchParams.voided === "1" && status === "void" && <Notice>✓ ยกเลิกใบเสนอราคาแล้ว และบันทึกเหตุผลไว้ในประวัติ</Notice>}
      {status === "void" && (
        <p className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
          ยกเลิกเมื่อ {formatDate(q.voided_at)} โดย {names.get(q.voided_by) ?? "-"} — เหตุผล: {q.void_reason}
        </p>
      )}
      {status === "superseded" && (
        <p className="rounded-[10px] border border-line bg-[#f7f9fb] px-4 py-3 text-sm text-[#3b4a5c]">
          ฉบับนี้ถูกแทนที่แล้ว จึงไม่ถูกนับในมูลค่างาน{confirmedOther && <> — ฉบับที่ใช้อยู่คือ Rev.{confirmedOther.revision_no}</>}
        </p>
      )}

      <QuotationActions
        key={`${q.status}-${q.updated_at}`} // fresh (not busy) after each saved change
        projectId={params.id}
        quotationId={q.id}
        status={status}
        subtotal={Number(q.subtotal)}
        hasDraftInSeries={revs.some((r) => r.status === "draft")}
        confirmedInSeries={confirmedOther ? `${confirmedOther.doc_no} Rev.${confirmedOther.revision_no}` : null}
      />

      <Panel>
        <PanelHead title="รายการ" sub={`${items.length} รายการ · ${VAT_MODE_LABEL[q.vat_mode as VatMode]}`} />
        <div className="overflow-hidden rounded-[11px] border border-line">
          <div className={`hidden bg-[#f7f9fb] px-4 py-2.5 text-xs font-semibold text-muted md:grid md:gap-4 ${ITEM_COLS}`}>
            <span>รหัส / รายการ</span>
            <span>กลุ่มงาน</span>
            <span className="text-right">จำนวน</span>
            <span className="text-right">ราคา/หน่วย</span>
            <span className="text-right">ส่วนลด</span>
            <span className="text-right">มูลค่ารวม</span>
          </div>
          <ul>
            {items.map((i) => (
              <li key={i.id} className={`flex flex-col gap-1 border-t border-line px-4 py-3 first:border-t-0 md:grid md:items-center md:gap-4 md:first:border-t ${ITEM_COLS}`}>
                <div className="min-w-0">
                  <p className="font-semibold text-ink">{i.description}</p>
                  {i.item_code && <p className="font-mono text-xs text-muted">{i.item_code}</p>}
                </div>
                <p className="text-sm text-muted md:text-ink">{i.group_name ?? "-"}</p>
                <p className="text-sm tabular-nums text-ink md:text-right">
                  <span className="md:hidden">จำนวน </span>{formatQty(i.quantity)} {i.unit ?? ""}
                </p>
                <p className="text-sm tabular-nums text-ink md:text-right">
                  <span className="md:hidden">ราคา/หน่วย </span>{formatBaht(i.unit_price)}
                </p>
                <p className={`text-sm tabular-nums md:text-right ${Number(i.discount_amount) > 0 ? "text-ink" : "text-muted"} ${lineDiscounts ? "" : "hidden md:block"}`}>
                  <span className="md:hidden">ส่วนลด </span>{Number(i.discount_amount) > 0 ? `-${formatBaht(i.discount_amount)}` : "-"}
                </p>
                <p className="font-semibold tabular-nums text-ink md:text-right">{formatBaht(i.line_total)}</p>
              </li>
            ))}
          </ul>
        </div>

        <dl className="ml-auto mt-4 max-w-sm space-y-2 text-sm">
          <Sum label="รวมรายการ" value={formatBaht(q.gross_amount)} />
          {Number(q.discount_amount) > 0 && <Sum label="ส่วนลดท้ายเอกสาร" value={`-${formatBaht(q.discount_amount)}`} />}
          <Sum label="มูลค่าก่อน VAT" value={formatBaht(q.subtotal)} strong />
          <Sum label={q.vat_mode === "none" ? "VAT" : `VAT ${Number(q.vat_rate)}%`} value={q.vat_mode === "none" ? "ไม่มี" : formatBaht(q.vat_amount)} />
          <div className="flex justify-between gap-4 border-t border-line pt-2 text-base font-bold">
            <dt className="text-ink">ยอดรวมทั้งสิ้น</dt>
            <dd className="tabular-nums text-ink">{formatBaht(q.total)}</dd>
          </div>
        </dl>
        {q.notes && (
          <div className="mt-4 border-t border-line pt-4">
            <p className="text-xs text-muted">หมายเหตุ</p>
            <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink">{q.notes}</p>
          </div>
        )}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHead title={`ฉบับทั้งหมดในชุด "${q.series?.name}"`} sub="นับมูลค่าเฉพาะฉบับที่ลูกค้ายืนยัน" />
          <ul>
            {revs.map((r) => (
              <li key={r.id} className="border-t border-line first:border-t-0">
                <Link
                  href={`/projects/${params.id}/quotes/${r.id}`}
                  aria-current={r.id === q.id ? "page" : undefined}
                  className={`flex min-h-[52px] items-center justify-between gap-3 px-2 py-2.5 hover:bg-[#f0f8fc] ${r.id === q.id ? "bg-[#f2faff]" : ""}`}
                >
                  <span className="min-w-0">
                    <span className="font-semibold text-ink">Rev.{r.revision_no}</span>{" "}
                    <span className="text-sm text-muted">{r.doc_no} · {formatBaht(r.subtotal)}</span>
                  </span>
                  <StatusPill tone={QUOTATION_STATUS_TONE[r.status as QuotationStatus]}>{QUOTATION_STATUS_LABEL[r.status as QuotationStatus]}</StatusPill>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel>
          <PanelHead title="ประวัติ" sub="บันทึกอัตโนมัติทุกครั้งที่สร้าง แก้ไข ยืนยัน หรือยกเลิก" />
          <ol className="space-y-3">
            {((events ?? []) as any[]).map((e) => (
              <li key={e.id} className="text-sm">
                <p className="font-semibold text-ink">{QUOTATION_EVENT_LABEL[e.action] ?? e.action}</p>
                <p className="text-xs text-muted">
                  {new Date(e.at).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" })} · {names.get(e.actor) ?? "-"}
                  {e.action === "edited" && e.detail?.before && e.detail?.after && Number(e.detail.before.subtotal) !== Number(e.detail.after.subtotal) && (
                    <> · มูลค่า {formatBaht(e.detail.before.subtotal)} → {formatBaht(e.detail.after.subtotal)}</>
                  )}
                  {e.action === "voided" && e.detail?.reason && <> · เหตุผล: {e.detail.reason}</>}
                </p>
              </li>
            ))}
          </ol>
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
