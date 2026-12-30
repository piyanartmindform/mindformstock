import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { PdfDownloadButton } from "@/components/ui/PdfDownloadButton";
import { DocumentHeader } from "@/components/ui/DocumentHeader";
import { SignatureBlock } from "@/components/ui/SignatureBlock";
import { docLang, docText, formatDocDate, unitLabel } from "@/lib/docI18n";
import type { PurchaseOrder } from "@/lib/purchasing";

export const dynamic = "force-dynamic";

const TEXT = {
  th: { title: "ใบสั่งซื้อ", supplier: "ผู้ขาย", branch: "สาขา", reference: "อ้างอิงงาน", needed: "วันที่ต้องการของ", item: "รายการ", qty: "จำนวน", price: "ราคา/หน่วย", amount: "จำนวนเงิน", job: "งาน", gross: "รวมเป็นเงิน", discount: "ส่วนลด", net: "มูลค่าก่อน VAT", vat: "ภาษีมูลค่าเพิ่ม", total: "รวมทั้งสิ้น", ordered: "ผู้สั่งซื้อ", accepted: "ผู้รับใบสั่งซื้อ (ผู้ขาย)", void: "ยกเลิกแล้ว", old: "ฉบับเก่า มีฉบับใหม่กว่าแล้ว" },
  en: { title: "Purchase Order", supplier: "Supplier", branch: "Branch", reference: "Job reference", needed: "Required date", item: "Description", qty: "Qty", price: "Unit price", amount: "Amount", job: "job", gross: "Subtotal", discount: "Discount", net: "Amount before VAT", vat: "VAT", total: "Grand total", ordered: "Ordered by", accepted: "Accepted by (supplier)", void: "CANCELLED", old: "Superseded by a later revision" },
} as const;

// The PO as it was issued or revised (the copy kept for that revision), for the supplier. Never shows the plan, the reasons
// or the project's and customer's names: only the project code.
export default async function PrintPurchaseOrderPage(props: { params: Promise<{ id: string; poId: string }>; searchParams: Promise<{ lang?: string; rev?: string }> }) {
  const [{ id, poId }, search] = await Promise.all([props.params, props.searchParams]);
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${id}`);
  const supabase = createClient();
  const [{ data: head }, { data: project }] = await Promise.all([
    supabase.from("purchase_orders_mf").select("status, origin, revision_no, project_id").eq("id", poId).maybeSingle<{ status: string; origin: string; revision_no: number; project_id: string }>(),
    supabase.from("projects_mf").select("project_code").eq("id", id).maybeSingle<{ project_code: string }>(),
  ]);
  if (!head || !project || head.project_id !== id || head.origin !== "system") notFound();
  const rev = /^\d{1,4}$/.test(search.rev ?? "") ? Number(search.rev) : head.revision_no;
  const { data: version } = await supabase.from("purchase_order_versions_mf").select("snapshot").eq("po_id", poId).eq("revision_no", rev).maybeSingle<{ snapshot: PurchaseOrder }>();
  if (!version) notFound();
  const po = version.snapshot;
  const lang = docLang(search.lang);
  const t = docText(lang);
  const x = TEXT[lang];
  const s = po.supplier;
  const money = (n: number) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const lines = po.lines.filter((l) => Number(l.open_quantity) > 0);
  const discount = Math.round((po.gross_amount - (po.vat_mode === "inclusive" ? po.total : po.subtotal)) * 100) / 100;
  const link = (l: "th" | "en") => `/projects/${id}/purchasing/${poId}/print?lang=${l}&rev=${rev}`;
  const toggle = "inline-flex items-center justify-center h-11 md:h-9 min-w-11 px-2.5 rounded-md text-sm font-semibold";
  const stamp = head.status === "void" ? x.void : rev < head.revision_no ? x.old : "";

  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <div className="no-print sticky top-14 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur md:top-0">
        <Link href={`/projects/${id}/purchasing/${poId}`} className="shrink-0 whitespace-nowrap text-sm font-medium text-brand">{t.back}</Link>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-gray-300 bg-white p-0.5" aria-label="Language">
            <Link href={link("th")} className={`${toggle} ${lang === "th" ? "bg-brand text-white" : "text-gray-700"}`}>ไทย</Link>
            <Link href={link("en")} className={`${toggle} ${lang === "en" ? "bg-brand text-white" : "text-gray-700"}`}>EN</Link>
          </div>
          <PdfDownloadButton targetId="print-area" fileName={`${po.doc_no}${rev ? `_Rev${rev}` : ""}${lang === "en" ? "-EN" : ""}.pdf`} labels={{ open: t.pdf, busy: t.pdfBusy, error: t.pdfError, title: t.pdfTitle, download: t.pdfDownload, close: t.pdfClose }} />
        </div>
      </div>
      <div id="print-area" className="mx-auto my-0 min-h-screen max-w-[210mm] bg-white px-5 py-7 text-[13px] leading-normal shadow-none sm:my-6 sm:min-h-0 sm:px-10 sm:py-9 sm:shadow-lg print:m-0 print:min-h-0 print:max-w-none print:p-0 print:shadow-none">
        <DocumentHeader title={x.title} docNo={`${po.doc_no}${rev ? ` Rev.${rev}` : ""}`} issuedAt={po.doc_date!} lang={lang} compact />
        {stamp && <p data-pdf-block className="mb-3 border-2 border-[#b2433d] px-3 py-1.5 text-center text-sm font-bold text-[#b2433d]">{stamp}</p>}
        <div data-pdf-block className="mb-4 grid gap-4 rounded-xl border border-slate-200 p-3 sm:grid-cols-[1.4fr_1fr]">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-brand-700">{x.supplier}</p>
            <p className="text-base font-bold leading-snug text-slate-900">{s.name}</p>
            {s.address && <p className="whitespace-pre-line text-slate-600">{s.address}</p>}
            {(s.tax_id || s.branch) && <p className="text-xs text-slate-600">{[s.tax_id && `${t.taxId} ${s.tax_id}`, s.branch && `${x.branch} ${s.branch}`].filter(Boolean).join(" · ")}</p>}
            {(s.contact_name || s.phone) && <p className="text-xs text-slate-600">{t.contact} {[s.contact_name, s.phone].filter(Boolean).join(" · ")}</p>}
          </div>
          <dl className="space-y-1 text-xs text-slate-600">
            <div><dt className="inline">{x.reference}: </dt><dd className="inline font-semibold text-slate-900">{project.project_code}</dd></div>
            {po.expected_date && <div><dt className="inline">{x.needed}: </dt><dd className="inline font-semibold text-slate-900">{formatDocDate(po.expected_date, lang)}</dd></div>}
            {po.delivery_place && <div><dt className="inline">{t.address}: </dt><dd className="inline whitespace-pre-line font-semibold text-slate-900">{po.delivery_place}</dd></div>}
          </dl>
        </div>
        <table className="mb-3 w-full text-[13px]">
          <thead className="bg-slate-50">
            <tr data-pdf-block className="border-b border-slate-200 text-left text-[11px] font-semibold text-slate-500">
              <th className="w-7 py-2 pr-2 font-medium">#</th>
              <th className="py-2 pr-2 font-medium">{x.item}</th>
              <th className="py-2 pr-2 text-right font-medium">{x.qty}</th>
              <th className="py-2 pr-2 text-right font-medium">{x.price}</th>
              <th className="py-2 text-right font-medium">{x.amount}{po.currency !== "THB" && ` (${po.currency})`}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.id} data-pdf-block className="border-b border-slate-100 align-top">
                <td className="py-2 pr-2 text-gray-500">{i + 1}</td>
                <td className="whitespace-pre-line break-words py-2 pr-2 text-gray-900">{l.description}</td>
                <td className="whitespace-nowrap py-2 pr-2 text-right">{l.basis === "amount" ? `1 ${x.job}` : `${Number(l.open_quantity).toLocaleString("en-US", { maximumFractionDigits: 3 })} ${unitLabel(l.unit ?? "", Number(l.open_quantity), lang)}`}</td>
                <td className="whitespace-nowrap py-2 pr-2 text-right tabular-nums">{money(l.basis === "amount" ? l.open_total : l.unit_price)}</td>
                <td className="whitespace-nowrap py-2 text-right tabular-nums">{money(l.open_total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl data-pdf-block className="ml-auto max-w-[300px] space-y-1">
          {discount > 0 && <><Sum text={x.gross} value={money(po.gross_amount)} /><Sum text={x.discount} value={`-${money(discount)}`} /></>}
          {po.vat_mode !== "none" && <><Sum text={x.net} value={money(po.subtotal)} /><Sum text={`${x.vat} ${Number(po.vat_rate)}%`} value={money(po.vat_amount)} /></>}
          <div className="flex justify-between gap-4 border-t border-slate-300 pt-1 text-sm font-bold text-slate-900"><dt>{x.total}</dt><dd className="tabular-nums">{money(po.total)} {po.currency}</dd></div>
        </dl>
        {po.note && <div data-pdf-block className="mt-4"><p className="text-xs text-slate-500">{t.note}</p><p className="whitespace-pre-line text-slate-900">{po.note}</p></div>}
        <div data-pdf-block className="mt-10 grid grid-cols-2 gap-8">
          <SignatureBlock label={x.ordered} lang={lang} />
          <SignatureBlock label={x.accepted} lang={lang} />
        </div>
      </div>
    </div>
  );
}

function Sum({ text, value }: { text: string; value: string }) {
  return <div className="flex justify-between gap-4 text-slate-600"><dt>{text}</dt><dd className="tabular-nums">{value}</dd></div>;
}
