import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { formatDate, isWarrantyActive } from "@/lib/utils";
import { CustomerDetailActions } from "./CustomerDetailActions";
import { BranchManager } from "./BranchManager";
import { getCurrentUserRole } from "@/lib/auth";
import { STATUS_BADGE, STATUS_LABEL, type DeliveryStatus } from "@/lib/deliveries";
import { CUSTOMER_TYPE_LABEL } from "@/lib/customers";
import {
  PROJECT_STATUS_BADGE,
  PROJECT_STATUS_LABEL,
  OPEN_PROJECT_STATUSES,
  dueState,
  formatProjectDate,
  type ProjectStatus,
} from "@/lib/projects";
import { formatBaht } from "@/lib/quotations";
import { OpenDocumentButton } from "../../projects/[id]/documents/OpenDocumentButton";
import { DOC_KIND_LABEL, DOC_TYPE_LABEL, type DocKind, type DocType } from "@/lib/documents";
import { StatCard, Panel, PanelHead, StatusPill, EmptyState, RowTable, Row, btnPrimary, linkText } from "../../projects/ui";

export const dynamic = "force-dynamic";

const TABS = [
  ["overview", "ภาพรวม"],
  ["projects", "โปรเจกต์"],
  ["sales", "ประวัติการขาย"],
  ["deliveries", "การส่งมอบ"],
  ["warranty", "การรับประกัน"],
] as const;
type Tab = (typeof TABS)[number][0];

const DONE_DELIVERY: DeliveryStatus[] = ["delivered", "billed"];
const LIST_LIMIT = 100;

// status columns get a minimum width so their pills never overlap the next column on tablets
const PROJECT_COLS = "md:grid-cols-[minmax(0,2.2fr)_minmax(150px,1fr)_minmax(0,1.2fr)_56px]";
const PROJECT_COLS_ADMIN = "md:grid-cols-[minmax(0,2fr)_minmax(150px,1fr)_minmax(0,1.1fr)_minmax(110px,1fr)_56px]";
const SALE_COLS = "md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,1fr)_56px]";
const DELIVERY_COLS = "md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.5fr)_minmax(130px,1fr)_minmax(0,1fr)_minmax(0,1fr)_56px]";
const WARRANTY_COLS = "md:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1.4fr)_minmax(110px,1fr)_56px]";

export default async function CustomerDetailPage(
  props: {
    params: Promise<{ name: string }>;
    searchParams: Promise<{ tab?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const customerName = decodeURIComponent(params.name);
  const tab: Tab = TABS.some(([k]) => k === searchParams.tab) ? (searchParams.tab as Tab) : "overview";
  const base = `/customers/${encodeURIComponent(customerName)}`;
  const supabase = createClient();
  const nowIso = new Date().toISOString();

  // sales, deliveries and warranties belong to the customer by name (kept in step by rename_customer);
  // projects and branches by customer id
  const [customerRes, salesRes, deliveriesRes, doneRes, warrantyRes, activeRes, role] = await Promise.all([
    supabase
      .from("customers_mf")
      .select("id, name, notes, contact_person, phone, address, tax_id, customer_type")
      .eq("name", customerName)
      .maybeSingle(),
    supabase
      .from("stock_out_mf")
      .select("id, sold_date, quantity, project_name, products_mf(name, model, unit)", { count: "exact" })
      .eq("customer_name", customerName)
      .order("sold_date", { ascending: false })
      .limit(LIST_LIMIT),
    supabase
      .from("deliveries_mf")
      .select("id, doc_no, status, scheduled_date, project_name, delivery_items_mf(quantity)", { count: "exact" })
      .eq("customer_name", customerName)
      .order("created_at", { ascending: false })
      .limit(LIST_LIMIT),
    supabase
      .from("deliveries_mf")
      .select("id", { count: "exact", head: true })
      .eq("customer_name", customerName)
      .in("status", DONE_DELIVERY),
    supabase
      .from("qr_codes_mf")
      .select("id, code, purchase_date, warranty_expires_at, project_name, products_mf(name, model)", { count: "exact" })
      .eq("status", "registered")
      .eq("customer_name", customerName)
      .order("purchase_date", { ascending: false })
      .limit(LIST_LIMIT),
    supabase
      .from("qr_codes_mf")
      .select("id", { count: "exact", head: true })
      .eq("status", "registered")
      .eq("customer_name", customerName)
      .gt("warranty_expires_at", nowIso),
    getCurrentUserRole(),
  ]);

  const customer = customerRes.data;
  const isAdmin = role === "admin";
  const [branchesRes, projectsRes] = customer
    ? await Promise.all([
        supabase.from("customer_branches_mf").select("id, name").eq("customer_id", customer.id).order("name"),
        supabase
          .from("projects_mf")
          .select("id, project_code, name, status, target_delivery_date")
          .eq("customer_id", customer.id)
          .order("created_at", { ascending: false }),
      ])
    : [null, null];

  const branches = branchesRes?.data ?? [];
  const projects = (projectsRes?.data ?? []) as any[];
  // confirmed quotation value per project: admins only (RLS gives others no rows; we don't even ask)
  const valuesRes =
    isAdmin && projects.length
      ? await supabase.from("project_values_mf").select("project_id, value_before_vat").in("project_id", projects.map((p) => p.id))
      : null;
  // original documents of this customer's projects: admins only (private bucket, RLS gives others no rows)
  const docsRes =
    isAdmin && projects.length
      ? await supabase
          .from("project_documents_mf")
          .select("id, project_id, file_name, file_kind, doc_type, storage_path, created_at", { count: "exact" })
          .in("project_id", projects.map((p) => p.id))
          .is("archived_at", null)
          .order("created_at", { ascending: false })
          .limit(10)
      : null;
  const customerDocs = (docsRes?.data ?? []) as any[];
  const projectById = new Map<string, any>(projects.map((p) => [p.id, p]));
  const values = isAdmin
    ? new Map<string, number>(((valuesRes?.data ?? []) as any[]).map((v) => [v.project_id, Number(v.value_before_vat)]))
    : null;
  const customerValue = values ? Array.from(values.values()).reduce((n, v) => n + v, 0) : 0;
  const sales = (salesRes.data ?? []) as any[];
  const salesCount = salesRes.count ?? sales.length;
  const deliveries = (deliveriesRes.data ?? []) as any[];
  const deliveriesCount = deliveriesRes.count ?? deliveries.length;
  const warranties = (warrantyRes.data ?? []) as any[];
  const warrantyCount = warrantyRes.count ?? warranties.length;
  const openProjects = projects.filter((p) => OPEN_PROJECT_STATUSES.includes(p.status)).length;
  const loadError =
    customerRes.error ?? salesRes.error ?? deliveriesRes.error ?? warrantyRes.error ?? projectsRes?.error ?? branchesRes?.error ?? valuesRes?.error ?? docsRes?.error;

  const counts: Record<Tab, number | null> = {
    overview: null,
    projects: customer ? projects.length : null,
    sales: salesCount,
    deliveries: deliveriesCount,
    warranty: warrantyCount,
  };
  const shownOf = (shown: number, total: number, all: string) =>
    total > shown ? `แสดงล่าสุด ${shown} จาก ${total} รายการ` : all;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-10 pt-5 sm:px-5 md:px-8 md:pt-7">
      <Link href="/customers" className={linkText}>← ลูกค้า</Link>

      <CustomerDetailActions customerName={customerName} isAdmin={isAdmin} customer={customer} />

      {loadError && (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
          โหลดข้อมูลบางส่วนไม่สำเร็จ: {loadError.message} — ลองรีเฟรชหน้าอีกครั้ง
        </p>
      )}

      {values && customer && (
        <StatCard
          label="มูลค่างานที่ยืนยัน (ก่อน VAT)"
          value={values.size ? formatBaht(customerValue) : "ยังไม่มีใบที่ยืนยัน"}
          detail={`รวมใบเสนอราคาที่ลูกค้ายืนยัน ${values.size} โปรเจกต์ · เห็นเฉพาะ Admin`}
          accent
        />
      )}

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3">
        <StatCard
          label="โปรเจกต์"
          value={customer ? `${projects.length} งาน` : "-"}
          detail={customer ? `ยังเปิดอยู่ ${openProjects} งาน` : "ยังไม่อยู่ในรายชื่อลูกค้า"}
          accent
        />
        <StatCard
          label="ประวัติการขาย"
          value={`${salesCount} รายการ`}
          detail={sales[0] ? `ขายล่าสุด ${formatDate(sales[0].sold_date)}` : "ยังไม่มีการขาย"}
        />
        <StatCard label="การส่งมอบ" value={`${deliveriesCount} รอบ`} detail={`ส่งมอบแล้ว ${doneRes.count ?? 0} รอบ`} />
        <StatCard label="การรับประกัน" value={`${warrantyCount} รายการ`} detail={`ยังอยู่ในประกัน ${activeRes.count ?? 0} รายการ`} />
      </div>

      <nav aria-label="เมนูลูกค้า" className="flex overflow-x-auto rounded-t-xl border-b border-line bg-white px-1.5">
        {TABS.map(([key, label]) => {
          const active = key === tab;
          return (
            <Link
              key={key}
              href={key === "overview" ? base : `${base}?tab=${key}`}
              aria-current={active ? "page" : undefined}
              className={`flex min-h-[48px] shrink-0 items-center gap-1.5 border-b-[3px] px-4 text-sm md:min-h-10 md:px-3 ${
                active ? "border-brand font-bold text-[#1677a9]" : "border-transparent font-medium text-muted hover:text-ink"
              }`}
            >
              {label}
              {counts[key] !== null && (
                <span className="rounded-full bg-[#eef2f6] px-1.5 text-xs font-semibold text-[#56657a]">{counts[key]}</span>
              )}
            </Link>
          );
        })}
      </nav>

      {tab === "overview" && (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel>
              <PanelHead title="ข้อมูลลูกค้า" />
              {customer ? (
                <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                  <Meta label="ประเภท" value={CUSTOMER_TYPE_LABEL[customer.customer_type as keyof typeof CUSTOMER_TYPE_LABEL]} />
                  <Meta label="ผู้ติดต่อ" value={customer.contact_person} />
                  <Meta label="เบอร์ติดต่อ" value={customer.phone} />
                  <Meta label="เลขประจำตัวผู้เสียภาษี" value={customer.tax_id} />
                  <Meta label="ที่อยู่" value={customer.address} wide />
                  <Meta label="หมายเหตุ" value={customer.notes} wide />
                </dl>
              ) : (
                <EmptyState>ชื่อนี้ยังไม่อยู่ในรายชื่อลูกค้า จึงยังไม่มีข้อมูลติดต่อและสาขา</EmptyState>
              )}
            </Panel>
            {customer && <BranchManager customerId={customer.id} initialBranches={branches} />}
          </div>

          {customer && (
            <Panel>
              <PanelHead
                title="โปรเจกต์ล่าสุด"
                action={projects.length > 0 && <Link href={`${base}?tab=projects`} className={linkText}>ดูทั้งหมด</Link>}
              />
              <ProjectList rows={projects.slice(0, 5)} values={values} />
            </Panel>
          )}

          <Panel>
            <PanelHead
              title="ขายล่าสุด"
              action={sales.length > 0 && <Link href={`${base}?tab=sales`} className={linkText}>ดูทั้งหมด</Link>}
            />
            <SaleList rows={sales.slice(0, 5)} />
          </Panel>
        </>
      )}

      {tab === "projects" && (
        <Panel>
          <PanelHead
            title="โปรเจกต์"
            sub="โปรเจกต์ทั้งหมดของลูกค้านี้"
            action={
              customer &&
              isAdmin && (
                <Link href={`/projects/new?customer=${customer.id}`} className={btnPrimary}>
                  + สร้างโปรเจกต์
                </Link>
              )
            }
          />
          {customer ? <ProjectList rows={projects} values={values} /> : <EmptyState>ชื่อนี้ยังไม่อยู่ในรายชื่อลูกค้า จึงยังสร้างโปรเจกต์ไม่ได้</EmptyState>}
        </Panel>
      )}

      {tab === "projects" && isAdmin && customerDocs.length > 0 && (
        <Panel>
          <PanelHead
            title="เอกสารล่าสุด"
            sub={shownOf(customerDocs.length, docsRes?.count ?? customerDocs.length, "ไฟล์ต้นฉบับจากทุกโปรเจกต์ของลูกค้านี้ — เห็นเฉพาะ Admin")}
          />
          <ul className="divide-y divide-line">
            {customerDocs.map((d) => {
              const proj = projectById.get(d.project_id);
              return (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="min-w-0 text-sm">
                    <StatusPill className="mr-2">{DOC_KIND_LABEL[d.file_kind as DocKind]}</StatusPill>
                    <span className="break-all font-semibold text-ink">{d.file_name}</span>
                    <span className="block text-muted">
                      {DOC_TYPE_LABEL[d.doc_type as DocType]} · {formatDate(d.created_at)} ·{" "}
                      <Link href={`/projects/${d.project_id}?tab=documents`} className="font-medium text-[#1676a8] hover:underline">
                        {proj?.project_code} {proj?.name}
                      </Link>
                    </span>
                  </span>
                  <OpenDocumentButton path={d.storage_path} className={linkText} label={`เปิดไฟล์ ${d.file_name}`} />
                </li>
              );
            })}
          </ul>
        </Panel>
      )}

      {tab === "sales" && (
        <Panel>
          <PanelHead title="ประวัติการขาย" sub={shownOf(sales.length, salesCount, "รายการขายออกของลูกค้านี้ ใหม่สุดก่อน")} />
          <SaleList rows={sales} />
        </Panel>
      )}

      {tab === "deliveries" && (
        <Panel>
          <PanelHead
            title="การส่งมอบ"
            sub={shownOf(deliveries.length, deliveriesCount, "รอบส่งของลูกค้านี้ เปิดเพื่อดูใบเตรียมของ/ใบส่งของ")}
          />
          {deliveries.length === 0 ? (
            <EmptyState>ยังไม่มีรอบส่งของลูกค้านี้</EmptyState>
          ) : (
            <RowTable cols={DELIVERY_COLS} head={["เลขที่รอบส่ง", "โปรเจกต์", "สถานะ", "รายการ / จำนวน", "วันนัดส่ง", ""]}>
              {deliveries.map((d) => {
                const items = d.delivery_items_mf ?? [];
                const qty = items.reduce((n: number, i: any) => n + i.quantity, 0);
                return (
                  <Row key={d.id} cols={DELIVERY_COLS} href={`/deliveries/${d.id}`}>
                    <p className="font-mono text-sm font-semibold text-ink">{d.doc_no}</p>
                    <p className="text-sm text-muted md:text-ink">{d.project_name || "-"}</p>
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
          )}
        </Panel>
      )}

      {tab === "warranty" && (
        <Panel>
          <PanelHead
            title="การรับประกัน"
            sub={shownOf(warranties.length, warrantyCount, "สินค้าที่ลงทะเบียนประกันในชื่อลูกค้านี้ เปิดหน้าประกันในแท็บใหม่")}
          />
          {warranties.length === 0 ? (
            <EmptyState>ยังไม่มีสินค้าที่ลงทะเบียนประกันในชื่อลูกค้านี้</EmptyState>
          ) : (
            <RowTable cols={WARRANTY_COLS} head={["รหัส QR", "สินค้า", "ซื้อ – หมดประกัน", "สถานะ", ""]}>
              {warranties.map((w) => {
                const status = !w.warranty_expires_at
                  ? { tone: "gray" as const, label: "ไม่มีประกัน" }
                  : isWarrantyActive(w.warranty_expires_at)
                    ? { tone: "success" as const, label: "มีประกัน" }
                    : { tone: "danger" as const, label: "หมดประกัน" };
                return (
                  <li key={w.id} className="border-t border-line first:border-t-0 md:first:border-t">
                    {/* the existing warranty page, as before: opens in a new tab */}
                    <a
                      href={`/warranty/${w.code}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`flex flex-col gap-1 px-4 py-3.5 hover:bg-[#f0f8fc] active:bg-[#e7f4fc] md:grid md:items-center md:gap-4 ${WARRANTY_COLS}`}
                    >
                      <p className="font-mono text-sm font-semibold text-ink">{w.code}</p>
                      <div className="min-w-0">
                        <p className="font-semibold text-ink md:text-sm">{productLabel(w.products_mf)}</p>
                        {w.project_name && <p className="text-xs text-muted">{w.project_name}</p>}
                      </div>
                      <p className="text-sm text-muted md:text-ink">
                        {formatDate(w.purchase_date)}
                        {w.warranty_expires_at && ` – ${formatDate(w.warranty_expires_at)}`}
                      </p>
                      <div>
                        <StatusPill tone={status.tone}>{status.label}</StatusPill>
                      </div>
                      <span className={`${linkText} hidden md:block md:text-right`}>เปิด</span>
                    </a>
                  </li>
                );
              })}
            </RowTable>
          )}
        </Panel>
      )}
    </div>
  );
}

function productLabel(p: { name?: string; model?: string | null } | null) {
  if (!p?.name) return "-";
  return p.model ? `${p.name} · ${p.model}` : p.name;
}

function Meta({ label, value, wide = false }: { label: string; value: string | null; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? "sm:col-span-2" : ""}`}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`mt-0.5 whitespace-pre-line break-words text-sm ${value ? "font-semibold text-ink" : "text-[#9aa6b4]"}`}>
        {value || "ไม่ได้ระบุ"}
      </dd>
    </div>
  );
}

// values: confirmed value per project, passed only for admins (null = column hidden)
function ProjectList({ rows, values }: { rows: any[]; values: Map<string, number> | null }) {
  if (rows.length === 0) return <EmptyState>ยังไม่มีโปรเจกต์ของลูกค้านี้</EmptyState>;
  const cols = values ? PROJECT_COLS_ADMIN : PROJECT_COLS;
  return (
    <RowTable cols={cols} head={values ? ["โปรเจกต์", "สถานะ", "กำหนดส่ง", "มูลค่างาน", ""] : ["โปรเจกต์", "สถานะ", "กำหนดส่ง", ""]}>
      {rows.map((p) => {
        const status = p.status as ProjectStatus;
        const due = dueState(p.target_delivery_date, status);
        return (
          <Row key={p.id} cols={cols} href={`/projects/${p.id}`}>
            <div className="min-w-0">
              <p className="font-semibold text-ink md:text-sm">{p.name}</p>
              <p className="font-mono text-xs text-muted">{p.project_code}</p>
            </div>
            <div>
              <StatusPill tone={PROJECT_STATUS_BADGE[status]}>{PROJECT_STATUS_LABEL[status]}</StatusPill>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted md:text-ink">
              <span className="whitespace-nowrap">{formatProjectDate(p.target_delivery_date)}</span>
              {due && <StatusPill tone={due.tone}>{due.label}</StatusPill>}
            </div>
            {values && (
              <p className="text-sm text-muted md:text-right">
                <span className="md:hidden">มูลค่างาน </span>
                {values.has(p.id) ? <span className="font-semibold tabular-nums text-ink">{formatBaht(values.get(p.id))}</span> : "-"}
              </p>
            )}
            <span className={`${linkText} hidden md:block md:text-right`}>เปิด</span>
          </Row>
        );
      })}
    </RowTable>
  );
}

function SaleList({ rows }: { rows: any[] }) {
  if (rows.length === 0) return <EmptyState>ยังไม่มีประวัติการขายของลูกค้านี้</EmptyState>;
  return (
    <RowTable cols={SALE_COLS} head={["สินค้า", "โปรเจกต์", "จำนวน", "วันที่ขาย", ""]}>
      {rows.map((s) => (
        <Row key={s.id} cols={SALE_COLS} href={`/stock-out/${s.id}`}>
          <p className="font-semibold text-ink md:text-sm">{productLabel(s.products_mf)}</p>
          <p className="text-sm text-muted md:text-ink">{s.project_name || "-"}</p>
          <p className="text-sm tabular-nums text-ink">
            {s.quantity} {s.products_mf?.unit ?? ""}
          </p>
          <p className="text-sm text-muted md:text-ink">{formatDate(s.sold_date)}</p>
          <span className={`${linkText} hidden md:block md:text-right`}>เปิด</span>
        </Row>
      ))}
    </RowTable>
  );
}
