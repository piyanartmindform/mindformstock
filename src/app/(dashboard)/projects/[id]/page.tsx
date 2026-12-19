import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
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

export const dynamic = "force-dynamic";

const actionLink =
  "inline-flex h-12 items-center justify-center rounded-xl border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 active:bg-gray-100";

export default async function ProjectDetailPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { saved?: string };
}) {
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
      <div className="p-4 max-w-lg mx-auto w-full">
        <Card className="mt-4 border-red-200 bg-red-50 text-sm text-red-700">
          โหลดโปรเจกต์ไม่สำเร็จ: {error.message} — <Link href="/projects" className="underline">กลับไปหน้าโปรเจกต์</Link>
        </Card>
      </div>
    );
  }
  if (!project) notFound();

  const isAdmin = role === "admin";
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
      .select("id, sold_date, quantity, products_mf(name, model, unit)")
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
  const expected = (expectedRes.data ?? []) as any[];
  const outs = (outsRes.data ?? []) as any[];
  const deliveries = (deliveriesRes.data ?? []) as any[];
  const responsible =
    ((directoryRes.data ?? []) as { id: string; full_name: string | null }[]).find(
      (u) => u.id === project.responsible_user_id
    )?.full_name ?? null;
  const openExpected = expected.filter((e) => e.status === "open").length;
  const loadFailed = expectedRes.error || outsRes.error || deliveriesRes.error;

  const customerParam = encodeURIComponent(customerName);

  return (
    <div className="p-4 max-w-5xl mx-auto w-full space-y-4 pb-8">
      {/* header */}
      <div className="pt-2">
        <Link href="/projects" className="text-sm text-brand block mb-2">← โปรเจกต์</Link>
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <p className="font-mono text-xs text-gray-500">{project.project_code}</p>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-gray-900 break-words">{project.name}</h1>
              <Badge variant={PROJECT_STATUS_BADGE[status]}>{PROJECT_STATUS_LABEL[status]}</Badge>
              {due && <Badge variant={due.tone}>{due.label}</Badge>}
            </div>
            <p className="mt-1 text-sm text-gray-600">
              {project.customer ? (
                <Link href={`/customers/${customerParam}`} className="text-brand">{customerName}</Link>
              ) : (
                customerName
              )}
              {" · "}
              {formatProjectDate(project.start_date)} – {formatProjectDate(project.target_delivery_date)}
              {" · ผู้รับผิดชอบ "}
              {responsible ?? "ยังไม่ระบุ"}
            </p>
          </div>
          {isAdmin && (
            <Link href={`/projects/${project.id}/edit`} className={`${actionLink} shrink-0`}>
              ✏️ แก้ไขโปรเจกต์
            </Link>
          )}
        </div>
      </div>

      {searchParams.saved === "1" && (
        <p role="status" className="rounded-xl bg-green-50 px-4 py-3 text-sm text-green-800">
          ✓ บันทึกโปรเจกต์เรียบร้อยแล้ว
        </p>
      )}

      {/* next actions in existing modules, prefilled with this customer + project */}
      {isOpen && (
        <Card>
          <h2 className="font-semibold text-gray-900">ดำเนินการต่อ</h2>
          <p className="text-xs text-gray-500 mb-3">เปิดหน้างานเดิม โดยเลือกลูกค้าและโปรเจกต์นี้ไว้ให้แล้ว</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {isAdmin && (
              <Link href={`/stock-out/expected/new?projectId=${project.id}`} className={actionLink}>
                📋 แจ้งขายล่วงหน้า
              </Link>
            )}
            <Link href={`/stock-out/new?project=${project.id}`} className={actionLink}>
              🛒 บันทึกขายออก
            </Link>
            {isAdmin && (
              <Link href={`/deliveries/new?projectId=${project.id}`} className={actionLink}>
                🚚 สร้างรอบส่ง
              </Link>
            )}
          </div>
        </Card>
      )}

      {loadFailed && (
        <Card className="border-red-200 bg-red-50 text-sm text-red-700">
          โหลดรายการที่เชื่อมกับโปรเจกต์ไม่ครบ — ลองรีเฟรชหน้าอีกครั้ง
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* project info */}
        <Card className="lg:col-span-1 space-y-3 text-sm">
          <h2 className="font-semibold text-gray-900">ข้อมูลโครงการ</h2>
          <dl className="grid grid-cols-2 gap-3">
            <div><dt className="text-xs text-gray-500">ลูกค้า</dt><dd className="text-gray-900">{customerName}</dd></div>
            <div><dt className="text-xs text-gray-500">ผู้รับผิดชอบ</dt><dd className="text-gray-900">{responsible ?? "ยังไม่ระบุ"}</dd></div>
            <div><dt className="text-xs text-gray-500">วันเริ่ม</dt><dd className="text-gray-900">{formatProjectDate(project.start_date)}</dd></div>
            <div><dt className="text-xs text-gray-500">กำหนดส่งมอบ</dt><dd className="text-gray-900">{formatProjectDate(project.target_delivery_date)}</dd></div>
            <div><dt className="text-xs text-gray-500">รายการรอส่งค้าง</dt><dd className="text-gray-900">{openExpected} รายการ</dd></div>
            <div><dt className="text-xs text-gray-500">รอบส่ง</dt><dd className="text-gray-900">{deliveries.length} รอบ</dd></div>
          </dl>
          <div>
            <p className="text-xs text-gray-500">หมายเหตุ</p>
            <p className="whitespace-pre-wrap text-gray-900">{project.notes || "-"}</p>
          </div>
          <p className="text-xs text-gray-400">สร้างเมื่อ {formatDate(project.created_at)}</p>
        </Card>

        <div className="lg:col-span-2 space-y-4">
          {/* expected */}
          <section>
            <h2 className="font-semibold text-gray-900 mb-2">รายการรอส่ง ({expected.length})</h2>
            {expected.length === 0 ? (
              <EmptyBox text="ยังไม่มีรายการรอส่งที่เชื่อมกับโปรเจกต์นี้" />
            ) : (
              <div className="space-y-2">
                {expected.map((e) => (
                  <Link
                    key={e.id}
                    href={e.status === "open" ? `/stock-out/new?expected=${e.id}` : "/stock-out/expected"}
                    className="block"
                  >
                    <Card className="py-3 active:bg-gray-50">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-medium text-gray-900 text-sm">
                          {e.products_mf?.name ?? "-"}
                          {e.products_mf?.model && <span className="text-gray-500 font-normal"> · {e.products_mf.model}</span>}
                        </p>
                        <Badge variant={e.status === "open" ? "warning" : "gray"}>
                          {e.status === "open" ? "ค้างส่ง" : "ปิดรายการแล้ว"}
                        </Badge>
                      </div>
                      <p className="text-xs text-gray-500 mt-1">
                        ส่งแล้ว {e.sold_quantity}/{e.expected_quantity} {e.products_mf?.unit ?? ""}
                      </p>
                    </Card>
                  </Link>
                ))}
              </div>
            )}
          </section>

          {/* deliveries */}
          <section>
            <h2 className="font-semibold text-gray-900 mb-2">รอบส่ง ({deliveries.length})</h2>
            {deliveries.length === 0 ? (
              <EmptyBox text="ยังไม่มีรอบส่งของโปรเจกต์นี้" />
            ) : (
              <div className="space-y-2">
                {deliveries.map((d) => {
                  const qty = (d.delivery_items_mf ?? []).reduce((n: number, i: any) => n + i.quantity, 0);
                  return (
                    <Link key={d.id} href={`/deliveries/${d.id}`} className="block">
                      <Card className="py-3 active:bg-gray-50">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-mono text-xs text-gray-500">{d.doc_no}</p>
                          <Badge variant={STATUS_BADGE[d.status as DeliveryStatus]}>{STATUS_LABEL[d.status as DeliveryStatus]}</Badge>
                        </div>
                        <p className="text-xs text-gray-500 mt-1">
                          {(d.delivery_items_mf ?? []).length} รายการ · {qty} ชิ้น
                          {d.scheduled_date ? ` · นัดส่ง ${formatDate(d.scheduled_date)}` : " · ยังไม่ระบุวันนัด"}
                        </p>
                      </Card>
                    </Link>
                  );
                })}
              </div>
            )}
          </section>

          {/* stock-out history */}
          <section>
            <h2 className="font-semibold text-gray-900 mb-2">ประวัติขายออก ({outs.length})</h2>
            {outs.length === 0 ? (
              <EmptyBox text="ยังไม่มีการขายออกที่เชื่อมกับโปรเจกต์นี้" />
            ) : (
              <div className="space-y-2">
                {outs.map((o) => (
                  <Link key={o.id} href={`/stock-out/${o.id}`} className="block">
                    <Card className="py-3 active:bg-gray-50">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-medium text-gray-900 text-sm">
                          {o.products_mf?.name ?? "-"}
                          {o.products_mf?.model && <span className="text-gray-500 font-normal"> · {o.products_mf.model}</span>}
                        </p>
                        <p className="shrink-0 text-sm font-semibold text-gray-900">
                          {o.quantity} {o.products_mf?.unit ?? ""}
                        </p>
                      </div>
                      <p className="text-xs text-gray-500 mt-1">{formatDate(o.sold_date)}</p>
                    </Card>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <p className="text-xs text-gray-400">
        แสดงเฉพาะรายการที่เลือกโปรเจกต์นี้ไว้ รายการเก่าที่บันทึกด้วยชื่อโปรเจกต์อย่างเดียวจะไม่ถูกจับคู่อัตโนมัติ
      </p>
    </div>
  );
}

function EmptyBox({ text }: { text: string }) {
  return <div className="rounded-2xl border border-dashed border-gray-300 bg-white px-4 py-6 text-center text-sm text-gray-500">{text}</div>;
}
