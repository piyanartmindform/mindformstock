import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { formatProjectDate } from "@/lib/projects";
import { VAT_MODE_LABEL, formatBaht, formatQty } from "@/lib/quotations";
import { formatMoney } from "@/lib/supplierQuotes";
import { PO_ROUTE_LABEL, PO_STATUS_LABEL, PO_STATUS_TONE, firstLine, issueText, poName, sameUnit, type PoIssue, type PurchaseOrder } from "@/lib/purchasing";
import { PageHeading, Panel, PanelHead, StatusPill, btnSecondary, linkText } from "../../../ui";
import { OpenDocumentButton } from "../../documents/OpenDocumentButton";
import { PoActions } from "./PoActions";

export const dynamic = "force-dynamic";

const COLS = "lg:grid-cols-[minmax(0,2fr)_130px_130px_130px_minmax(0,1.2fr)]";
const SAVED: Record<string, string> = {
  draft: "บันทึกฉบับร่างแล้ว — ตรวจด้านล่างแล้วกดยืนยันสั่งซื้อ",
  issued: "ยืนยันสั่งซื้อแล้ว",
  revised: "บันทึกเป็น Rev. ใหม่แล้ว",
  cancelled: "ยกเลิกยอดค้างแล้ว",
  voided: "ยกเลิกแล้ว",
};
type Event = { id: number; action: string; actor: string; at: string; detail: { reason?: string | null; revision_no?: number; quantity?: number; unit?: string | null; description?: string; from?: string; to?: string | null; outside_reason?: string | null; issues?: PoIssue[] } };

function eventText(e: Event): string {
  const d = e.detail;
  switch (e.action) {
    case "draft_saved": return "บันทึกฉบับร่าง";
    case "issued": return "ยืนยันสั่งซื้อ";
    case "revised": return `แก้เป็น Rev.${d.revision_no}`;
    case "line_cancelled": return `Rev.${d.revision_no}: ยกเลิก ${firstLine(d.description ?? "")} ${formatQty(d.quantity ?? 0)} ${d.unit ?? ""}`;
    case "line_moved": return `ย้าย ${firstLine(d.description ?? "")} จาก "${firstLine(d.from ?? "")}" ไป ${d.to ? `"${firstLine(d.to)}"` : `นอกแผน (${d.outside_reason})`}`;
    case "voided": return "ยกเลิก";
    default: return e.action;
  }
}

export default async function PurchaseOrderPage(props: { params: Promise<{ id: string; poId: string }>; searchParams: Promise<{ saved?: string }> }) {
  const [{ id, poId }, { saved }] = await Promise.all([props.params, props.searchParams]);
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${id}`);
  const supabase = createClient();
  const [poRes, eventsRes, peopleRes] = await Promise.all([
    supabase.rpc("get_purchase_order", { p_id: poId }),
    supabase.from("purchase_events_mf").select("id, action, actor, at, detail").eq("po_id", poId).order("id", { ascending: false }),
    supabase.rpc("mf_user_directory"),
  ]);
  if (poRes.error || eventsRes.error) throw new Error("โหลดใบสั่งซื้อไม่สำเร็จ");
  const po = poRes.data as PurchaseOrder | null;
  if (!po || po.project_id !== id) notFound();
  const { data: file } = po.document_id ? await supabase.from("project_documents_mf").select("storage_path").eq("id", po.document_id).maybeSingle<{ storage_path: string }>() : { data: null };
  const people = new Map(((peopleRes.data ?? []) as { id: string; full_name: string | null }[]).map((u) => [u.id, u.full_name ?? ""]));
  const s = po.supplier;
  const after = po.vat_mode === "inclusive" ? po.total : po.subtotal;
  const discount = Math.round((po.gross_amount - after) * 100) / 100;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-28 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={`/projects/${id}?tab=purchasing`} className={linkText}>← กลับไปที่จัดซื้อ</Link>
      <PageHeading
        eyebrow="ใบสั่งซื้อ"
        title={<>{poName(po)}{po.revision_no > 0 && <span className="text-muted"> Rev.{po.revision_no}</span>}</>}
        titleExtra={<StatusPill tone={PO_STATUS_TONE[po.status]}>{PO_STATUS_LABEL[po.status]}</StatusPill>}
        sub={`${s.name}${po.doc_date ? ` · ${formatProjectDate(po.doc_date)}` : ""}${po.origin === "external" ? " · เอกสารนอกระบบ" : ""}`}
        actions={file && <OpenDocumentButton path={file.storage_path} className={btnSecondary} label={`เปิดไฟล์ ${po.file_name}`} />}
      />
      {saved && SAVED[saved] && <p role="status" className="rounded-[10px] border border-[#bfe6d2] bg-[#e5f6ed] px-4 py-3 text-sm text-[#105f41]">✓ {SAVED[saved]}</p>}
      {po.status === "void" && <p className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">ใบนี้ยกเลิกแล้ว ไม่นับเป็นสั่งซื้อ{po.void_reason && ` · เหตุผล: ${po.void_reason}`}</p>}
      {po.status !== "void" && <PoActions key={po.version} projectId={id} po={po} />}

      <Panel>
        <PanelHead title={`รายการ ${po.lines.length} รายการ`} sub="จำนวนและยอดหลังหักส่วนที่ยกเลิก" />
        <div className="overflow-hidden rounded-[11px] border border-line">
          <div className={`hidden bg-[#f7f9fb] px-4 py-2.5 text-xs font-semibold text-muted lg:grid lg:gap-4 ${COLS}`}>
            <span>รายการ</span><span className="text-right">จำนวน</span><span className="text-right">ราคาต่อหน่วย</span><span className="text-right">รวม</span><span>นับกับแผน</span>
          </div>
          <ul>
            {po.lines.map((l) => {
              const gone = Number(l.open_quantity) === 0;
              const lump = l.basis === "amount";
              return (
                <li key={l.id} className={`grid grid-cols-3 gap-x-3 gap-y-2 border-t border-line px-4 py-3 first:border-t-0 lg:items-start lg:gap-4 lg:first:border-t ${COLS}`} data-testid="po-detail-line">
                  <div className="col-span-3 min-w-0 lg:col-span-1">
                    <p className={`whitespace-pre-line font-semibold ${gone ? "text-muted line-through" : "text-ink"}`}>{l.line_no}. {l.description}</p>
                    <p className="text-xs text-muted">{PO_ROUTE_LABEL[l.route]}{Number(l.cancelled_quantity) > 0 && ` · ยกเลิกแล้ว ${formatQty(l.cancelled_quantity)} จาก ${formatQty(l.quantity)}`}</p>
                  </div>
                  <Num label="จำนวน">{lump ? "เหมา" : `${formatQty(l.open_quantity)} ${l.unit ?? ""}`}</Num>
                  <Num label="ราคาต่อหน่วย">{lump ? "—" : formatMoney(l.unit_price, po.currency)}</Num>
                  <Num label="รวม">{formatMoney(l.open_total, po.currency)}</Num>
                  <p className="col-span-3 text-sm text-ink lg:col-span-1">
                    <span className="block text-xs text-muted lg:hidden">นับกับแผน</span>
                    {l.cost_id ? (
                      <>
                        {firstLine(l.cost_description ?? "")}
                        {(lump || !sameUnit(l.unit, l.cost_unit) || Number(l.plan_quantity) !== Number(l.quantity)) && <span className="block text-xs text-muted">ทั้งบรรทัด = {formatQty(l.plan_quantity ?? 0)} {l.cost_unit ?? ""} ของแผน</span>}
                      </>
                    ) : (
                      <>นอกแผน<span className="block text-xs text-muted">{l.outside_reason}</span></>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
          <dl className="space-y-1.5 border-t border-line bg-[#f7f9fb] px-4 py-3 text-sm" data-testid="po-detail-totals">
            {discount > 0 && <Total text="ส่วนลดท้ายใบ" value={`- ${formatMoney(discount, po.currency)}`} />}
            <Total text="ก่อน VAT" value={formatMoney(po.subtotal, po.currency)} />
            {po.vat_mode !== "none" && <Total text={`VAT ${Number(po.vat_rate)}%`} value={formatMoney(po.vat_amount, po.currency)} />}
            <Total text="รวมทั้งสิ้น" value={formatMoney(po.total, po.currency)} strong />
            {po.currency !== "THB" && <Total text={`นับเป็นสั่งซื้อ (อัตรา ${Number(po.fx_rate)})`} value={po.status === "issued" ? formatBaht(po.committed_thb) : "—"} />}
            {po.origin === "external" && po.source_total !== null && po.source_total !== po.total && <Total text="ยอดรวมตามเอกสาร" value={formatMoney(po.source_total, po.currency)} />}
          </dl>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHead title="ข้อมูลใบสั่งซื้อ" />
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <Meta text="Supplier" value={[s.name, s.branch && `สาขา ${s.branch}`, s.tax_id && `เลขผู้เสียภาษี ${s.tax_id}`, s.address, [s.contact_name, s.phone].filter(Boolean).join(" · ")].filter(Boolean).join("\n")} wide />
            <Meta text="วันที่ต้องการของ" value={po.expected_date ? formatProjectDate(po.expected_date) : "—"} />
            <Meta text="ราคาที่กรอก" value={VAT_MODE_LABEL[po.vat_mode]} />
            <Meta text="สถานที่ส่งของ" value={po.delivery_place ?? "—"} wide />
            <Meta text="หมายเหตุถึง Supplier" value={po.note ?? "—"} wide />
          </dl>
        </Panel>
        <Panel>
          <PanelHead title="ประวัติ" />
          <ol className="space-y-3 text-sm" data-testid="po-history">
            {((eventsRes.data ?? []) as Event[]).map((e) => {
              const rev = e.action === "issued" ? 0 : e.detail.revision_no;
              return (
                <li key={e.id}>
                  <p className="font-semibold text-ink">{eventText(e)}{po.origin === "system" && rev !== undefined && <> <Link href={`/projects/${id}/purchasing/${po.id}/print?rev=${rev}`} className={linkText}>ดูฉบับนี้</Link></>}</p>
                  <p className="text-xs text-muted">{new Date(e.at).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" })}{people.get(e.actor) && ` · ${people.get(e.actor)}`}</p>
                  {e.detail.reason && <p className="text-[#3b4a5c]">เหตุผล: {e.detail.reason}</p>}
                  {(e.detail.issues ?? []).map((i, k) => <p key={k} className="text-xs text-[#8f5c05]">{issueText(i)}</p>)}
                </li>
              );
            })}
          </ol>
        </Panel>
      </div>
    </div>
  );
}

function Num({ label, children }: { label: string; children: React.ReactNode }) {
  return <p className="text-sm tabular-nums text-ink lg:text-right"><span className="block text-xs text-muted lg:hidden">{label}</span>{children}</p>;
}
function Total({ text, value, strong = false }: { text: string; value: string; strong?: boolean }) {
  return <div className={`flex justify-between gap-4 ${strong ? "font-bold text-ink" : "text-[#3b4a5c]"}`}><dt>{text}</dt><dd className="tabular-nums">{value}</dd></div>;
}
function Meta({ text, value, wide = false }: { text: string; value: string; wide?: boolean }) {
  return <div className={wide ? "col-span-2" : ""}><dt className="text-xs text-muted">{text}</dt><dd className="mt-0.5 whitespace-pre-line break-words text-ink">{value}</dd></div>;
}
