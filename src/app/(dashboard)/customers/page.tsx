import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import {
  CUSTOMER_TYPE_LABEL,
  countBy,
  displayCustomerName,
  fetchAllRows,
  isCustomerType,
  type CustomerType,
} from "@/lib/customers";
import { StatCard, Panel, StatusPill, EmptyState, btnSecondary, linkText } from "../projects/ui";
import { CustomerToolbar } from "./CustomerList";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 20;

const SORTS = [
  ["name", "ชื่อ ก–ฮ"],
  ["recent", "เพิ่มล่าสุด"],
  ["projects", "โปรเจกต์มากสุด"],
  ["sales", "รายการขายมากสุด"],
  ["warranty", "ประกันมากสุด"],
] as const;
type Sort = (typeof SORTS)[number][0];

type Customer = {
  id: string;
  name: string;
  notes: string | null;
  contact_person: string | null;
  phone: string | null;
  customer_type: CustomerType;
  created_at: string;
};

// one grid for the header and every row: stacked card on phones and tablets, table-like from lg up (the
// sidebar leaves too little room before that); the type column is always as wide as its badge
const COLS =
  "lg:grid lg:grid-cols-[minmax(0,2.2fr)_minmax(112px,0.9fr)_minmax(0,1.6fr)_56px_56px_56px_40px] lg:items-center lg:gap-3 xl:gap-4";

const field =
  "h-12 rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";

export default async function CustomersPage(
  props: {
    searchParams: Promise<{ q?: string; type?: string; sort?: string; page?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const q = (searchParams.q ?? "").trim();
  const type = isCustomerType(searchParams.type) ? searchParams.type : "";
  const sort: Sort = SORTS.some(([k]) => k === searchParams.sort) ? (searchParams.sort as Sort) : "name";
  const supabase = createClient();

  // counts use the same rules as before: sales and registered warranties by customer name, projects by customer id
  const [custRes, warrantyRes, salesRes, projectRes] = await Promise.all([
    fetchAllRows<Customer>((a, b) =>
      supabase
        .from("customers_mf")
        .select("id, name, notes, contact_person, phone, customer_type, created_at")
        .order("name")
        .order("id")
        .range(a, b)
    ),
    fetchAllRows<{ customer_name: string }>((a, b) =>
      supabase
        .from("qr_codes_mf")
        .select("customer_name")
        .eq("status", "registered")
        .not("customer_name", "is", null)
        .order("id")
        .range(a, b)
    ),
    fetchAllRows<{ customer_name: string }>((a, b) =>
      supabase.from("stock_out_mf").select("customer_name").not("customer_name", "is", null).order("id").range(a, b)
    ),
    fetchAllRows<{ customer_id: string }>((a, b) =>
      supabase.from("projects_mf").select("customer_id").order("id").range(a, b)
    ),
  ]);
  const loadError = custRes.error ?? warrantyRes.error ?? salesRes.error ?? projectRes.error;

  const warranties = countBy(warrantyRes.data, (r) => r.customer_name);
  const sales = countBy(salesRes.data, (r) => r.customer_name);
  const projects = countBy(projectRes.data, (r) => r.customer_id);
  const all = custRes.data.map((c) => ({
    ...c,
    projectCount: projects.get(c.id) ?? 0,
    saleCount: sales.get(c.name) ?? 0,
    warrantyCount: warranties.get(c.name) ?? 0,
  }));

  // search: name, contact person or phone (phone also matches with spaces/dashes left out)
  const needle = q.toLowerCase();
  const digits = q.replace(/\D/g, "");
  const rows = all
    .filter((c) => !type || c.customer_type === type)
    .filter(
      (c) =>
        !needle ||
        c.name.toLowerCase().includes(needle) ||
        (c.contact_person ?? "").toLowerCase().includes(needle) ||
        (c.phone ?? "").toLowerCase().includes(needle) ||
        (digits.length >= 3 && (c.phone ?? "").replace(/\D/g, "").includes(digits))
    )
    .sort((a, b) => {
      const byName = a.name.localeCompare(b.name, "th");
      if (sort === "recent") return b.created_at.localeCompare(a.created_at) || byName;
      if (sort === "projects") return b.projectCount - a.projectCount || byName;
      if (sort === "sales") return b.saleCount - a.saleCount || byName;
      if (sort === "warranty") return b.warrantyCount - a.warrantyCount || byName;
      return byName;
    });

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number.parseInt(searchParams.page ?? "1", 10) || 1), pages);
  const shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const filtered = Boolean(q || type);
  const pageHref = (p: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set("q", q);
    if (type) sp.set("type", type);
    if (sort !== "name") sp.set("sort", sort);
    if (p > 1) sp.set("page", String(p));
    const s = sp.toString();
    return s ? `/customers?${s}` : "/customers";
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-3 pb-10 pt-5 sm:px-5 md:px-8 md:pt-7">
      <CustomerToolbar customers={all.map((c) => ({ id: c.id, name: c.name }))} />

      {!loadError && (
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3">
          <StatCard label="ลูกค้าทั้งหมด" value={`${all.length} ราย`} detail="ในรายชื่อลูกค้า" accent />
          <StatCard
            label="นิติบุคคล"
            value={`${all.filter((c) => c.customer_type === "juristic").length} ราย`}
            detail="บริษัท / ห้างร้าน"
          />
          <StatCard
            label="บุคคลธรรมดา"
            value={`${all.filter((c) => c.customer_type === "individual").length} ราย`}
            detail="ลูกค้ารายบุคคล"
          />
          <StatCard
            label="มีโปรเจกต์"
            value={`${all.filter((c) => c.projectCount > 0).length} ราย`}
            detail="อย่างน้อย 1 โปรเจกต์"
          />
        </div>
      )}

      <Panel>
        <form method="get" className="mb-4 flex flex-col gap-2.5 lg:flex-row lg:flex-wrap lg:items-center">
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="ค้นหาชื่อลูกค้า ผู้ติดต่อ หรือเบอร์โทร"
            aria-label="ค้นหาลูกค้า"
            className={`${field} w-full placeholder:text-[#8793a2] lg:w-auto lg:min-w-[260px] lg:max-w-sm lg:flex-1`}
          />
          <div className="grid grid-cols-2 gap-2.5 sm:flex">
            <select name="type" defaultValue={type} aria-label="กรองประเภทลูกค้า" className={`${field} min-w-0 sm:w-40`}>
              <option value="">ทุกประเภท</option>
              <option value="juristic">{CUSTOMER_TYPE_LABEL.juristic}</option>
              <option value="individual">{CUSTOMER_TYPE_LABEL.individual}</option>
            </select>
            <select name="sort" defaultValue={sort} aria-label="เรียงลำดับ" className={`${field} min-w-0 sm:w-44`}>
              {SORTS.map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </select>
            <button type="submit" className={`${btnSecondary} col-span-2 h-12 md:h-10`}>ค้นหา</button>
          </div>
          <p className="text-sm text-muted lg:ml-auto">
            {loadError ? "โหลดข้อมูลไม่สำเร็จ" : `${rows.length} ราย${filtered ? " (ตามตัวกรอง)" : ""}`}
          </p>
        </form>

        {loadError ? (
          <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">
            โหลดรายชื่อลูกค้าไม่สำเร็จ: {loadError.message} — ลองรีเฟรชหน้าอีกครั้ง
          </p>
        ) : rows.length === 0 ? (
          <EmptyState>
            <p className="font-medium text-ink">{filtered ? "ไม่พบลูกค้าที่ตรงกับการค้นหา" : "ยังไม่มีรายชื่อลูกค้า"}</p>
            <p className="mt-1">
              {filtered ? (
                <Link href="/customers" className={linkText}>ล้างตัวกรอง</Link>
              ) : (
                "กด \u201c+ เพิ่มลูกค้า\u201d หรือนำเข้าจาก CSV ในเมนู \u201cเพิ่มเติม\u201d"
              )}
            </p>
          </EmptyState>
        ) : (
          <>
            <div className="overflow-hidden rounded-[11px] border border-line">
              <div className={`hidden bg-[#f7f9fb] px-4 py-2.5 text-xs font-semibold text-muted ${COLS}`}>
                <span>ลูกค้า</span>
                <span>ประเภท</span>
                <span>ผู้ติดต่อ</span>
                <span className="text-right">โปรเจกต์</span>
                <span className="text-right">การขาย</span>
                <span className="text-right">ประกัน</span>
                <span />
              </div>
              <ul>
                {shown.map((c) => (
                  <li key={c.id} className="border-t border-line first:border-t-0 lg:first:border-t">
                    <Link
                      href={`/customers/${encodeURIComponent(c.name)}`}
                      className={`block px-4 py-3.5 hover:bg-[#f0f8fc] active:bg-[#e7f4fc] ${COLS}`}
                    >
                      <div className="flex items-start justify-between gap-3 lg:block">
                        <div className="min-w-0">
                          <p className="break-words font-semibold text-ink lg:text-sm">{displayCustomerName(c.name)}</p>
                          {c.notes && <p className="mt-0.5 truncate text-xs text-muted">{c.notes}</p>}
                        </div>
                        <StatusPill tone={c.customer_type === "individual" ? "info" : "gray"} className="lg:hidden">
                          {CUSTOMER_TYPE_LABEL[c.customer_type]}
                        </StatusPill>
                      </div>
                      <div className="hidden lg:block">
                        <StatusPill tone={c.customer_type === "individual" ? "info" : "gray"}>
                          {CUSTOMER_TYPE_LABEL[c.customer_type]}
                        </StatusPill>
                      </div>
                      <div className="mt-1.5 min-w-0 text-xs text-muted lg:mt-0 lg:text-sm">
                        {c.contact_person || c.phone ? (
                          <>
                            <p className="truncate lg:text-ink">{c.contact_person ?? "-"}</p>
                            {c.phone && <p className="truncate tabular-nums">{c.phone}</p>}
                          </>
                        ) : (
                          <p>ยังไม่มีผู้ติดต่อ</p>
                        )}
                      </div>
                      {/* mobile: one line of counts; desktop: three right-aligned columns */}
                      <p className="mt-1.5 text-xs text-muted lg:hidden">
                        {c.projectCount} โปรเจกต์ · {c.saleCount} รายการขาย · {c.warrantyCount} ประกัน
                      </p>
                      <Count n={c.projectCount} />
                      <Count n={c.saleCount} />
                      <Count n={c.warrantyCount} />
                      <span className={`hidden lg:block lg:text-right ${linkText}`}>เปิด</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            {pages > 1 && (
              <nav aria-label="เลือกหน้า" className="mt-4 flex items-center justify-between gap-3">
                {page > 1 ? (
                  <Link href={pageHref(page - 1)} className={btnSecondary}>← ก่อนหน้า</Link>
                ) : (
                  <span />
                )}
                <p className="text-sm text-muted">
                  หน้า {page} จาก {pages}
                </p>
                {page < pages ? (
                  <Link href={pageHref(page + 1)} className={btnSecondary}>ถัดไป →</Link>
                ) : (
                  <span />
                )}
              </nav>
            )}
          </>
        )}
      </Panel>
    </div>
  );
}

function Count({ n }: { n: number }) {
  return <p className={`hidden text-right text-sm tabular-nums lg:block ${n ? "font-semibold text-ink" : "text-[#9aa6b4]"}`}>{n}</p>;
}
