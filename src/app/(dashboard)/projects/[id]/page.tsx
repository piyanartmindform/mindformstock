import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { formatDate } from "@/lib/utils";
import { STATUS_BADGE, STATUS_LABEL, type DeliveryStatus } from "@/lib/deliveries";
import {
  PROJECT_STATUS_BADGE,
  PROJECT_STATUS_LABEL,
  OPEN_PROJECT_STATUSES,
  dueState,
  formatProjectDate,
  type ProjectStatus,
} from "@/lib/projects";
import { QUOTATION_STATUS_LABEL, QUOTATION_STATUS_TONE, formatBaht, type QuotationStatus } from "@/lib/quotations";
import { SUPPLIER_QUOTE_STATUS_LABEL, SUPPLIER_QUOTE_STATUS_TONE, formatMoney, type SupplierQuoteStatus } from "@/lib/supplierQuotes";
import { aiReadMode } from "@/lib/aiGate";
import type { BudgetPreview, Costing } from "@/lib/costing";
import { ProjectCosts } from "./costs/ProjectCosts";
import type { Purchasing } from "@/lib/purchasing";
import { ProjectPurchasing } from "./purchasing/ProjectPurchasing";
import { ProjectDocuments, type DocRow } from "./documents/ProjectDocuments";
import { PageHeading, StatCard, Panel, PanelHead, StatusPill, EmptyState, RowTable, Row, btnPrimary, btnSecondary, linkText } from "../ui";

export const dynamic = "force-dynamic";

const TABS = [
  ["overview", "ภาพรวม"],
  ["expected", "รายการรอส่ง"],
  ["deliveries", "รอบส่ง"],
  ["sales", "ประวัติขายออก"],
  ["quotes", "ใบเสนอราคา"], // admin only (sales)
  ["supplier", "ราคา Supplier"], // admin only (costs, never counted as sales value)
  ["cost", "ต้นทุนและกำไร"], // admin only (estimates; Phase 3A)
  ["purchasing", "จัดซื้อ"], // admin only (costs; Phase 3B)
  ["documents", "เอกสาร"], // admin only
] as const;
type Tab = (typeof TABS)[number][0];

const DONE_DELIVERY: DeliveryStatus[] = ["delivered", "billed"];

export default async function ProjectDetailPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ saved?: string; tab?: string; costSaved?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const supabase = createClient();
  const [role, { data: project, error }] = await Promise.all([
    getCurrentUserRole(),
    supabase
      .from("projects_mf")
      .select("*, customer:customers_mf(id, name)")
      .eq("id", params.id)
      .maybeSingle(),
  ]);
  if (error) {
    return (
      <div className="mx-auto w-full max-w-lg p-4">
        <p role="alert" className="mt-4 rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
          โหลดโปรเจกต์ไม่สำเร็จ: {error.message} — <Link href="/projects" className="underline">กลับไปหน้าโปรเจกต์</Link>
        </p>
      </div>
    );
  }
  if (!project) notFound();

  const isAdmin = role === "admin";
  const tabs = TABS.filter(([k]) => !["quotes", "supplier", "cost", "purchasing", "documents"].includes(k) || isAdmin);
  const tab: Tab = tabs.some(([k]) => k === searchParams.tab) ? (searchParams.tab as Tab) : "overview";
  const status = project.status as ProjectStatus;
  const isOpen = OPEN_PROJECT_STATUSES.includes(status);
  const due = dueState(project.target_delivery_date, status);
  const customerName: string = project.customer?.name ?? "-";

  const [expectedRes, outsRes, deliveriesRes, directoryRes] = await Promise.all([
    supabase
      .from("stock_out_expected_mf")
      .select("id, expected_quantity, sold_quantity, status, created_at, products_mf(name, model, unit)")
      .eq("project_id", project.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("stock_out_mf")
      .select("id, sold_date, quantity, products_mf(name, model, unit)", { count: "exact" })
      .eq("project_id", project.id)
      .order("sold_date", { ascending: false })
      .limit(100),
    supabase
      .from("deliveries_mf")
      .select("id, doc_no, status, scheduled_date, delivery_items_mf(quantity)")
      .eq("project_id", project.id)
      .order("created_at", { ascending: false }),
    supabase.rpc("mf_user_directory"),
  ]);
  // quotations/prices: admins only (RLS returns nothing to others; we don't even ask)
  const quotesRes = isAdmin
    ? await supabase
        .from("quotations_mf")
        .select("id, series_id, doc_no, revision_no, status, doc_date, subtotal, total, series:quotation_series_mf(name, created_at)")
        .eq("project_id", project.id)
        .order("revision_no", { ascending: false })
    : null;
  const docsRes = isAdmin
    ? await supabase
        .from("project_documents_mf")
        .select(
          "id, file_name, file_kind, doc_type, size_bytes, created_at, uploaded_by, quotation_id, archived_at, archive_reason, note, storage_path, quotation:quotations_mf(doc_no, revision_no), supplier_quotes:supplier_quotes_mf!supplier_quotes_mf_document_id_fkey(id, supplier_name, doc_no, status), events:project_document_events_mf(id, action, actor, at, detail)"
        )
        .eq("project_id", project.id)
        .order("created_at", { ascending: false })
    : null;
  // supplier prices (costs): admins only; shown in their own tab, never added to the sales value above
  const supplierRes = isAdmin
    ? await supabase
          .from("supplier_quotes_mf")
          .select("id, supplier_name, doc_no, doc_date, status, currency, total, created_at, document:project_documents_mf!supplier_quotes_mf_document_id_fkey(file_name)")
          .eq("project_id", project.id)
          .order("created_at", { ascending: false })
    : null;
  // estimated costs and profit: computed by the database, asked for only when its tab is open
  const [costRes, budgetRes] =
    tab === "cost"
      ? await Promise.all([supabase.rpc("get_project_costing", { p_project_id: project.id }), supabase.rpc("get_budget_preview", { p_project_id: project.id })])
      : [null, null];
  const purchasingRes = tab === "purchasing" ? await supabase.rpc("get_project_purchasing", { p_project_id: project.id }) : null;
  const supplierQuotes = (supplierRes?.data ?? []) as any[];
  const docs = (docsRes?.data ?? []) as unknown as DocRow[];
  const quotes = (quotesRes?.data ?? []) as any[];
  const series = groupSeries(quotes);
  const confirmed = quotes.filter((x) => x.status === "confirmed");
  const projectValue = confirmed.reduce((n, x) => n + Number(x.subtotal), 0);
  const expected = (expectedRes.data ?? []) as any[];
  const outs = (outsRes.data ?? []) as any[];
  const outsCount = outsRes.count ?? outs.length;
  const deliveries = (deliveriesRes.data ?? []) as any[];
  const responsible =
    ((directoryRes.data ?? []) as { id: string; full_name: string | null }[]).find(
      (u) => u.id === project.responsible_user_id
    )?.full_name ?? null;
  const openExpected = expected.filter((e) => e.status === "open");
  const doneDeliveries = deliveries.filter((d) => DONE_DELIVERY.includes(d.status)).length;
  const loadFailed = expectedRes.error || outsRes.error || deliveriesRes.error || quotesRes?.error || docsRes?.error || supplierRes?.error;
  const people = Object.fromEntries(
    ((directoryRes.data ?? []) as { id: string; full_name: string | null }[]).map((u) => [u.id, u.full_name ?? ""])
  );

  const counts: Record<Tab, number | null> = {
    overview: null,
    expected: expected.length,
    deliveries: deliveries.length,
    sales: outsCount,
    quotes: series.length,
    supplier: supplierQuotes.filter((x) => x.status !== "void" && x.status !== "superseded").length,
    cost: null,
    purchasing: null,
    documents: docs.filter((d) => !d.archived_at).length,
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-10 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href="/projects" className={linkText}>← โปรเจกต์</Link>

      <PageHeading
        eyebrow={<span className="font-mono">{project.project_code}</span>}
        title={project.name}
        titleExtra={
          <>
            <StatusPill tone={PROJECT_STATUS_BADGE[status]}>{PROJECT_STATUS_LABEL[status]}</StatusPill>
            {due && <StatusPill tone={due.tone}>{due.label}</StatusPill>}
          </>
        }
        sub={
          <>
            {project.customer ? (
              <Link href={`/customers/${encodeURIComponent(customerName)}`} className="font-medium text-[#1676a8] hover:underline">
                {customerName}
              </Link>
            ) : (
              customerName
            )}
            {" · "}
            {formatProjectDate(project.start_date)} – {formatProjectDate(project.target_delivery_date)}
            {" · ผู้รับผิดชอบ "}
            {responsible ?? "ยังไม่ระบุ"}
          </>
        }
        actions={
          isAdmin && (
            <Link href={`/projects/${project.id}/edit`} className={`${btnSecondary} w-full sm:w-auto`}>
              แก้ไขโปรเจกต์
            </Link>
          )
        }
      />

      {searchParams.saved === "1" && (
        <p role="status" className="rounded-[10px] border border-[#bfe6d2] bg-[#e5f6ed] px-4 py-3 text-sm text-[#105f41]">
          ✓ บันทึกโปรเจกต์เรียบร้อยแล้ว
        </p>
      )}
      {loadFailed && (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
          โหลดรายการที่เชื่อมกับโปรเจกต์ไม่ครบ — ลองรีเฟรชหน้าอีกครั้ง
        </p>
      )}

      {isAdmin && tab !== "cost" && ( // the cost tab shows the same value in its own cards
        <Link href={`/projects/${project.id}?tab=quotes`} className="block rounded-[14px] focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-[#9dd8f4]">
          <StatCard
            label="มูลค่างาน (ก่อน VAT)"
            value={confirmed.length ? formatBaht(projectValue) : "ยังไม่มีใบที่ยืนยัน"}
            detail={
              confirmed.length
                ? `จากใบเสนอราคาที่ลูกค้ายืนยัน ${confirmed.length} ชุด`
                : series.length
                  ? `มีใบเสนอราคา ${series.length} ชุด รอลูกค้ายืนยัน`
                  : "บันทึกใบเสนอราคาได้ที่แท็บ ใบเสนอราคา"
            }
            accent
          />
        </Link>
      )}

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3">
        <StatCard label="รายการรอส่งค้าง" value={`${openExpected.length} รายการ`} detail={`จากทั้งหมด ${expected.length} รายการ`} accent={!isAdmin} />
        <StatCard label="รอบส่ง" value={`${deliveries.length} รอบ`} detail={`ส่งมอบแล้ว ${doneDeliveries} รอบ`} />
        <StatCard label="ประวัติขายออก" value={`${outsCount} รายการ`} detail="ที่เลือกโปรเจกต์นี้" />
        <StatCard
          label="กำหนดส่งมอบ"
          value={formatProjectDate(project.target_delivery_date)}
          detail={due ? due.label : project.target_delivery_date ? "ตามแผนที่บันทึก" : "ยังไม่ได้กำหนดวัน"}
        />
      </div>

      <nav aria-label="เมนูโปรเจกต์" className="flex overflow-x-auto rounded-t-xl border-b border-line bg-white px-1.5">
        {tabs.map(([key, label]) => {
          const active = key === tab;
          return (
            <Link
              key={key}
              href={key === "overview" ? `/projects/${project.id}` : `/projects/${project.id}?tab=${key}`}
              aria-current={active ? "page" : undefined}
              className={`flex min-h-[48px] shrink-0 items-center gap-1.5 border-b-[3px] px-4 text-sm md:min-h-10 md:px-3 ${
                active ? "border-brand font-bold text-[#1677a9]" : "border-transparent font-medium text-muted hover:text-ink"
              }`}
            >
              {label}
              {counts[key] !== null && <span className="rounded-full bg-[#eef2f6] px-1.5 text-xs font-semibold text-[#56657a]">{counts[key]}</span>}
            </Link>
          );
        })}
      </nav>

      {tab === "cost" &&
        (costRes?.error || !costRes?.data ? (
          <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
            โหลดต้นทุนไม่สำเร็จ — ลองรีเฟรชหน้าอีกครั้ง
          </p>
        ) : (
          <ProjectCosts
            projectId={project.id}
            costing={costRes.data as Costing}
            budget={(budgetRes?.data ?? null) as BudgetPreview | null}
            recordedSupplierQuotes={supplierQuotes.filter((x) => x.status === "recorded").length}
            saved={searchParams.costSaved === "1"}
          />
        ))}

      {tab === "purchasing" &&
        (purchasingRes?.error || !purchasingRes?.data ? (
          <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
            โหลดข้อมูลจัดซื้อไม่สำเร็จ — ลองรีเฟรชหน้าอีกครั้ง
          </p>
        ) : (
          <ProjectPurchasing projectId={project.id} data={purchasingRes.data as Purchasing} />
        ))}

      {tab === "overview" && (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(280px,1fr)]">
            <Panel>
              <PanelHead
                title="สิ่งที่ต้องติดตาม"
                sub="รายการรอส่งที่ยังค้างและกำหนดส่งมอบ"
                action={
                  <StatusPill tone={openExpected.length ? "warning" : "success"}>{openExpected.length} รายการ</StatusPill>
                }
              />
              <ul>
                {openExpected.slice(0, 5).map((e) => (
                  <TaskRow
                    key={e.id}
                    icon="◷"
                    tone="warn"
                    title={productLabel(e.products_mf)}
                    detail={`ส่งแล้ว ${e.sold_quantity}/${e.expected_quantity} ${e.products_mf?.unit ?? ""}`}
                    href={`/stock-out/new?expected=${e.id}`}
                    linkLabel="บันทึกขายออก"
                  />
                ))}
                {openExpected.length > 5 && (
                  <li className="border-t border-line py-3 text-sm">
                    <Link href={`/projects/${project.id}?tab=expected`} className={linkText}>
                      ดูรายการรอส่งทั้งหมด ({openExpected.length})
                    </Link>
                  </li>
                )}
                {openExpected.length === 0 && (
                  <li className="pb-3 text-sm text-muted">ไม่มีรายการรอส่งค้าง</li>
                )}
                <TaskRow
                  icon="▤"
                  tone={due?.tone === "danger" ? "danger" : "info"}
                  title="กำหนดส่งมอบ"
                  detail={`${formatProjectDate(project.target_delivery_date)}${due ? ` · ${due.label}` : ""}`}
                />
              </ul>
            </Panel>

            <div className="space-y-4">
              {isOpen && (
                <Panel>
                  <PanelHead title="ดำเนินการต่อ" sub="เปิดหน้างานเดิม โดยเลือกลูกค้าและโปรเจกต์นี้ไว้ให้แล้ว" />
                  <div className="grid grid-cols-1 gap-2">
                    {isAdmin && (
                      <Link href={`/stock-out/expected/new?projectId=${project.id}`} className={btnSecondary}>
                        📋 แจ้งขายล่วงหน้า
                      </Link>
                    )}
                    <Link href={`/stock-out/new?project=${project.id}`} className={btnSecondary}>
                      🛒 บันทึกขายออก
                    </Link>
                    {isAdmin && (
                      <Link href={`/deliveries/new?projectId=${project.id}`} className={btnSecondary}>
                        🚚 สร้างรอบส่ง
                      </Link>
                    )}
                  </div>
                </Panel>
              )}

              <Panel>
                <PanelHead title="ข้อมูลโครงการ" />
                <dl className="grid grid-cols-2 gap-4">
                  <Meta label="ลูกค้า" value={customerName} />
                  <Meta label="ผู้รับผิดชอบ" value={responsible ?? "ยังไม่ระบุ"} />
                  <Meta label="วันเริ่ม" value={formatProjectDate(project.start_date)} />
                  <Meta label="กำหนดส่งมอบ" value={formatProjectDate(project.target_delivery_date)} />
                </dl>
                <div className="mt-4 border-t border-line pt-4">
                  <p className="text-xs text-muted">หมายเหตุ</p>
                  <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink">{project.notes || "-"}</p>
                </div>
                <p className="mt-3 text-xs text-muted">สร้างเมื่อ {formatDate(project.created_at)}</p>
              </Panel>
            </div>
          </div>

          <Panel>
            <PanelHead
              title="รอบส่งล่าสุด"
              sub="รอบส่งที่เลือกโปรเจกต์นี้"
              action={
                deliveries.length > 5 && (
                  <Link href={`/projects/${project.id}?tab=deliveries`} className={linkText}>ดูทั้งหมด</Link>
                )
              }
            />
            <DeliveryList rows={deliveries.slice(0, 5)} />
          </Panel>
        </>
      )}

      {tab === "expected" && (
        <Panel>
          <PanelHead title="รายการรอส่ง" sub="แจ้งขายล่วงหน้าที่เลือกโปรเจกต์นี้ จำนวนและสถานะตามระบบเดิม" />
          {expected.length === 0 ? (
            <EmptyState>ยังไม่มีรายการรอส่งที่เชื่อมกับโปรเจกต์นี้</EmptyState>
          ) : (
            <RowTable cols="md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_120px]" head={["สินค้า", "ส่งแล้ว / ทั้งหมด", "สถานะ", ""]}>
              {expected.map((e) => (
                <Row
                  key={e.id}
                  cols="md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_120px]"
                  href={e.status === "open" ? `/stock-out/new?expected=${e.id}` : "/stock-out/expected"}
                >
                  <p className="font-semibold text-ink">{productLabel(e.products_mf)}</p>
                  <p className="text-sm tabular-nums text-ink">
                    {e.sold_quantity}/{e.expected_quantity} {e.products_mf?.unit ?? ""}
                  </p>
                  <div>
                    <StatusPill tone={e.status === "open" ? "warning" : "gray"}>{e.status === "open" ? "ค้างส่ง" : "ปิดรายการแล้ว"}</StatusPill>
                  </div>
                  <span className={`${linkText} md:text-right`}>{e.status === "open" ? "บันทึกขายออก" : "ดูรายการ"}</span>
                </Row>
              ))}
            </RowTable>
          )}
        </Panel>
      )}

      {tab === "deliveries" && (
        <Panel>
          <PanelHead title="รอบส่ง" sub="รอบส่งที่เลือกโปรเจกต์นี้ เปิดเพื่อดูใบเตรียมของ/ใบส่งของ" />
          <DeliveryList rows={deliveries} />
        </Panel>
      )}

      {tab === "sales" && (
        <Panel>
          <PanelHead
            title="ประวัติขายออก"
            sub={outsCount > outs.length ? `แสดงล่าสุด ${outs.length} จาก ${outsCount} รายการ` : "รายการขายออกที่เลือกโปรเจกต์นี้"}
          />
          {outs.length === 0 ? (
            <EmptyState>ยังไม่มีการขายออกที่เชื่อมกับโปรเจกต์นี้</EmptyState>
          ) : (
            <RowTable cols="md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_80px]" head={["สินค้า", "จำนวน", "วันที่ขาย", ""]}>
              {outs.map((o) => (
                <Row key={o.id} cols="md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_80px]" href={`/stock-out/${o.id}`}>
                  <p className="font-semibold text-ink">{productLabel(o.products_mf)}</p>
                  <p className="text-sm tabular-nums text-ink">
                    {o.quantity} {o.products_mf?.unit ?? ""}
                  </p>
                  <p className="text-sm text-muted md:text-ink">{formatDate(o.sold_date)}</p>
                  <span className={`${linkText} md:text-right`}>เปิด</span>
                </Row>
              ))}
            </RowTable>
          )}
        </Panel>
      )}

      {tab === "quotes" && isAdmin && (
        <Panel>
          <PanelHead
            title="ใบเสนอราคา"
            sub="บันทึกฉบับที่ส่งลูกค้าและฉบับที่ลูกค้ายืนยัน แยกเป็นชุดได้ (งานหลัก งานเพิ่มเติม ฯลฯ) — เห็นเฉพาะ Admin"
            action={
              <Link href={`/projects/${project.id}/quotes/new`} className={btnPrimary}>
                + บันทึกใบเสนอราคา
              </Link>
            }
          />
          {series.length === 0 ? (
            <EmptyState>
              <p className="font-medium text-ink">ยังไม่มีใบเสนอราคาในโปรเจกต์นี้</p>
              <p className="mt-1">ไม่บังคับ — บันทึกเมื่อมีใบที่ส่งให้ลูกค้าหรือที่ลูกค้ายืนยันแล้ว</p>
            </EmptyState>
          ) : (
            <>
              <ul className="space-y-3">
                {series.map((s) => {
                  const current = s.revisions.find((r: any) => r.status === "confirmed");
                  const draft = s.revisions.find((r: any) => r.status === "draft");
                  const latest = s.revisions[0];
                  const open = current ?? draft ?? latest;
                  return (
                    <li key={s.id} className="rounded-[12px] border border-line">
                      <Link
                        href={`/projects/${project.id}/quotes/${open.id}`}
                        className="flex flex-col gap-2 p-4 hover:bg-[#f0f8fc] sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-ink">{s.name}</p>
                          <p className="mt-0.5 text-sm text-muted">
                            {current
                              ? `ใช้อยู่: ${current.doc_no} Rev.${current.revision_no}`
                              : draft
                                ? `ฉบับร่าง ${draft.doc_no} Rev.${draft.revision_no} — ยังไม่ยืนยัน`
                                : `${latest.doc_no} Rev.${latest.revision_no}`}
                            {" · "}
                            {s.revisions.length} ฉบับ
                            {current && draft && ` · มีฉบับร่าง Rev.${draft.revision_no} รอยืนยัน`}
                          </p>
                        </div>
                        <div className="flex items-center justify-between gap-3 sm:justify-end">
                          <StatusPill tone={current ? "success" : QUOTATION_STATUS_TONE[open.status as QuotationStatus]}>
                            {current ? QUOTATION_STATUS_LABEL.confirmed : QUOTATION_STATUS_LABEL[open.status as QuotationStatus]}
                          </StatusPill>
                          <span className={`text-right tabular-nums ${current ? "font-bold text-ink" : "text-muted"}`}>
                            {current ? formatBaht(current.subtotal) : "ไม่นับมูลค่า"}
                          </span>
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-4 flex items-center justify-between gap-4 border-t border-line pt-4">
                <p className="text-sm text-muted">มูลค่างานรวม (ก่อน VAT) · นับเฉพาะฉบับที่ยืนยันล่าสุดของแต่ละชุด</p>
                <p className="text-lg font-bold tabular-nums text-[#137bab]">{confirmed.length ? formatBaht(projectValue) : "-"}</p>
              </div>
            </>
          )}
        </Panel>
      )}

      {tab === "supplier" && isAdmin && (
        <Panel>
          <PanelHead
            title="ราคาจาก Supplier"
            sub="ราคาที่ Supplier เสนอเรา (ต้นทุน) — แยกจากใบเสนอราคาขาย ไม่นับรวมในมูลค่างาน · เห็นเฉพาะ Admin"
            action={
              <Link href={`/projects/${project.id}?tab=documents`} className={btnSecondary}>
                นำเข้าจากเอกสาร
              </Link>
            }
          />
          {supplierQuotes.length === 0 ? (
            <EmptyState>
              <p className="font-medium text-ink">ยังไม่มีราคาจาก Supplier ในโปรเจกต์นี้</p>
              <p className="mt-1">อัปโหลดไฟล์ในแท็บ &ldquo;เอกสาร&rdquo; โดยเลือกประเภท &ldquo;ใบเสนอราคาจาก Supplier&rdquo; แล้วกดนำเข้า</p>
            </EmptyState>
          ) : (
            <>
              <ul className="space-y-3" aria-label="ราคาจาก Supplier">
                {supplierQuotes.map((sq) => (
                  <li key={sq.id} className="rounded-[12px] border border-line" data-supplier-quote={sq.doc_no ?? sq.id}>
                    <Link
                      href={`/projects/${project.id}/supplier-quotes/${sq.id}`}
                      className="flex flex-col gap-2 p-4 hover:bg-[#f0f8fc] sm:flex-row sm:items-center sm:justify-between md:py-3"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-ink">{sq.supplier_name}</p>
                        <p className="mt-0.5 text-sm text-muted">
                          {[sq.doc_no ?? "ไม่มีเลขที่", sq.doc_date ? formatProjectDate(sq.doc_date) : null, sq.document?.file_name]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-3 sm:justify-end">
                        <StatusPill tone={SUPPLIER_QUOTE_STATUS_TONE[sq.status as SupplierQuoteStatus]}>
                          {SUPPLIER_QUOTE_STATUS_LABEL[sq.status as SupplierQuoteStatus]}
                        </StatusPill>
                        <span className={`text-right tabular-nums ${sq.status === "void" || sq.status === "superseded" ? "text-muted line-through" : "font-semibold text-ink"}`}>
                          {formatMoney(sq.total, sq.currency)}
                        </span>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-4 border-t border-line pt-4 text-sm text-muted">
                ยอดแสดงตามสกุลเงินที่ Supplier เสนอ ไม่แปลงค่าเงินและไม่รวมยอดข้ามสกุลเงิน · ไม่นับเป็นมูลค่างานขาย
              </p>
            </>
          )}
        </Panel>
      )}

      {tab === "documents" && isAdmin && (
        <Panel>
          <PanelHead
            title="เอกสาร"
            sub="ไฟล์ต้นฉบับของโปรเจกต์นี้ (ใบเสนอราคา แบบ รูปหน้างาน) — เก็บแบบส่วนตัว เห็นเฉพาะ Admin"
          />
          <ProjectDocuments
            projectId={project.id}
            docs={docs}
            quotes={quotes
              .filter((x) => x.status !== "void")
              .map((x) => ({ id: x.id, label: `${x.series?.name ?? ""} · ${x.doc_no} Rev.${x.revision_no}` }))}
            people={people}
            aiEnabled={(await aiReadMode(supabase)) !== "off"}
          />
        </Panel>
      )}

      <p className="text-xs text-muted">
        แสดงเฉพาะรายการที่เลือกโปรเจกต์นี้ไว้ รายการเก่าที่บันทึกด้วยชื่อโปรเจกต์อย่างเดียวจะไม่ถูกจับคู่อัตโนมัติ
      </p>
    </div>
  );
}

function productLabel(p: { name?: string; model?: string | null } | null) {
  if (!p?.name) return "-";
  return p.model ? `${p.name} · ${p.model}` : p.name;
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-semibold text-ink">{value}</dd>
    </div>
  );
}

const TASK_ICON = {
  warn: "bg-[#fff2d8] text-[#8f5c05]",
  danger: "bg-[#fdebe9] text-[#b2433d]",
  info: "bg-[#e8f5fc] text-[#1676a8]",
} as const;

function TaskRow({
  icon,
  tone,
  title,
  detail,
  href,
  linkLabel,
}: {
  icon: string;
  tone: keyof typeof TASK_ICON;
  title: string;
  detail: string;
  href?: string;
  linkLabel?: string;
}) {
  return (
    <li className="flex items-center gap-3 border-t border-line py-3 first:border-t-0 first:pt-0">
      <span aria-hidden className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg text-base ${TASK_ICON[tone]}`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-ink">{title}</p>
        <p className="mt-0.5 text-xs text-muted">{detail}</p>
      </div>
      {href && (
        <Link href={href} className={`${linkText} inline-flex min-h-[44px] shrink-0 items-center`}>
          {linkLabel}
        </Link>
      )}
    </li>
  );
}

function DeliveryList({ rows }: { rows: any[] }) {
  if (rows.length === 0) return <EmptyState>ยังไม่มีรอบส่งของโปรเจกต์นี้</EmptyState>;
  const cols = "md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_60px]";
  return (
    <RowTable cols={cols} head={["เลขที่รอบส่ง", "สถานะ", "รายการ / จำนวน", "วันนัดส่ง", ""]}>
      {rows.map((d) => {
        const items = d.delivery_items_mf ?? [];
        const qty = items.reduce((n: number, i: any) => n + i.quantity, 0);
        return (
          <Row key={d.id} cols={cols} href={`/deliveries/${d.id}`}>
            <p className="font-mono text-sm font-semibold text-ink">{d.doc_no}</p>
            <div>
              <StatusPill tone={STATUS_BADGE[d.status as DeliveryStatus]}>{STATUS_LABEL[d.status as DeliveryStatus]}</StatusPill>
            </div>
            <p className="text-sm text-muted md:text-ink">
              {items.length} รายการ · {qty} ชิ้น
            </p>
            <p className="text-sm text-muted md:text-ink">{d.scheduled_date ? formatDate(d.scheduled_date) : "ยังไม่ระบุวันนัด"}</p>
            <span className={`${linkText} hidden md:block md:text-right`}>เปิด</span>
          </Row>
        );
      })}
    </RowTable>
  );
}

// one entry per quotation set, revisions newest first, sets in creation order
function groupSeries(quotes: any[]) {
  type Series = { id: string; name: string; created_at: string; revisions: any[] };
  const map = new Map<string, Series>();
  for (const x of quotes) {
    const s: Series = map.get(x.series_id) ?? { id: x.series_id, name: x.series?.name ?? "-", created_at: x.series?.created_at ?? "", revisions: [] };
    s.revisions.push(x);
    map.set(x.series_id, s);
  }
  return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
}
