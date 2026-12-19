import { createClient } from "@/lib/supabase/server";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import Link from "next/link";
import Image from "next/image";
import { formatDate } from "@/lib/utils";
import { getCurrentUserRole } from "@/lib/auth";
import { DeleteExpectedButton } from "./DeleteExpectedButton";
import { registerHref } from "@/lib/warrantyRegister";

async function getExpected() {
  const supabase = createClient();
  const { data } = await supabase
    .from("stock_out_expected_mf")
    .select("*, products_mf(id, name, model, unit, image_urls), project:projects_mf(id, project_code)")
    .order("created_at", { ascending: false })
    .limit(100);
  return data ?? [];
}

async function getRegisteredCounts(items: any[]) {
  const expectedIds = items.map((i) => i.id).filter(Boolean);
  if (expectedIds.length === 0) return new Map<string, number>();

  const supabase = createClient();
  const { data } = await supabase
    .from("qr_codes_mf")
    .select("stock_out_expected_id")
    .eq("status", "registered")
    .in("stock_out_expected_id", expectedIds);

  const counts = new Map<string, number>();
  for (const row of data ?? []) {
    if (!row.stock_out_expected_id) continue;
    counts.set(row.stock_out_expected_id, (counts.get(row.stock_out_expected_id) ?? 0) + 1);
  }
  return counts;
}

type Planned = Map<string, { qty: number; rounds: { id: string; docNo: string; qty: number }[] }>;

// how much of each expected item is already in a delivery round, and which rounds
async function getPlanned(items: any[]): Promise<Planned> {
  const ids = items.map((i) => i.id).filter(Boolean);
  const planned: Planned = new Map();
  if (ids.length === 0) return planned;
  const supabase = createClient();
  const { data } = await supabase
    .from("delivery_items_mf")
    .select("expected_id, quantity, deliveries_mf(id, doc_no)")
    .in("expected_id", ids);
  for (const row of (data ?? []) as any[]) {
    if (!row.expected_id || !row.deliveries_mf) continue;
    const entry = planned.get(row.expected_id) ?? { qty: 0, rounds: [] };
    entry.qty += row.quantity;
    entry.rounds.push({ id: row.deliveries_mf.id, docNo: row.deliveries_mf.doc_no, qty: row.quantity });
    planned.set(row.expected_id, entry);
  }
  return planned;
}

type Group = {
  key: string;
  customer: string;
  project: string | null;
  projectId: string | null;
  projectCode: string | null;
  items: any[];
};

// Linked rows group by project UUID; name grouping only for rows not linked to a project.
function groupByCustomer(items: any[]) {
  const groups = new Map<string, Group>();
  for (const item of items) {
    const key = item.project_id ? `pid:${item.project_id}` : `name:${item.customer_name}|${item.project_name ?? ""}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        customer: item.customer_name,
        project: item.project_name,
        projectId: item.project_id ?? null,
        projectCode: item.project?.project_code ?? null,
        items: [],
      });
    }
    groups.get(key)!.items.push(item);
  }
  return Array.from(groups.values());
}

// query string that opens a form for the same customer + project (UUID when linked)
function groupParams(group: Group): string {
  return new URLSearchParams(
    group.projectId
      ? { customer: group.customer, projectId: group.projectId }
      : { customer: group.customer, ...(group.project ? { project: group.project } : {}) }
  ).toString();
}

function RegisterStatus({ item, registeredCounts }: { item: any; registeredCounts: Map<string, number> }) {
  const target = item.sold_quantity;
  if (target === 0) return null;
  const registered = registeredCounts.get(item.id) ?? 0;

  if (registered >= target) {
    return (
      <p className="text-xs text-green-600 mt-1 text-right">
        ✓ ลงทะเบียนประกันแล้ว {registered}/{target}
      </p>
    );
  }

  return (
    <div className="flex items-center justify-end gap-2 mt-1">
      {registered > 0 && <span className="text-xs text-amber-600">ลงทะเบียนแล้ว {registered}/{target}</span>}
      <Link href={registerHref(item)} className="inline-flex items-center justify-center h-8 px-2.5 rounded-lg border text-xs font-medium border-gray-300 bg-white text-gray-700 active:bg-gray-100">
        ลงทะเบียนประกัน →
      </Link>
    </div>
  );
}

const chip =
  "inline-flex items-center h-7 px-2 rounded-lg border border-sky-300 bg-sky-50 text-xs font-medium text-sky-800 active:bg-sky-100";

function RoundChips({ item, planned }: { item: any; planned: Planned }) {
  const rounds = planned.get(item.id)?.rounds ?? [];
  if (rounds.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 mt-3">
      {rounds.map((r) => (
        <Link key={r.id} href={`/deliveries/${r.id}`} className={chip}>
          🚚 {r.docNo} · {r.qty} {item.products_mf?.unit ?? "ชิ้น"}
        </Link>
      ))}
    </div>
  );
}

// create-round button only while something in the group is not in a round yet
function CreateRoundLink({ group, planned }: { group: Group; planned: Planned }) {
  const left = group.items.reduce(
    (n: number, i: any) => n + Math.max(0, i.expected_quantity - (planned.get(i.id)?.qty ?? 0)),
    0
  );
  if (left <= 0) {
    return <span className="text-xs text-gray-500 shrink-0">มีรอบส่งครบแล้ว</span>;
  }
  return (
    <Link
      href={`/deliveries/new?${groupParams(group)}`}
      className="inline-flex items-center justify-center h-8 px-2.5 rounded-lg border text-xs font-medium border-sky-300 bg-sky-50 text-sky-800 active:bg-sky-100"
    >
      🚚 สร้างรอบส่ง
    </Link>
  );
}

export default async function ExpectedStockOutPage() {
  const [items, role] = await Promise.all([getExpected(), getCurrentUserRole()]);
  const [registeredCounts, planned] = await Promise.all([getRegisteredCounts(items), getPlanned(items)]);
  const open = items.filter((i: any) => i.status === "open");
  const closed = items.filter((i: any) => i.status === "closed");
  const openGroups = groupByCustomer(open);
  const closedGroups = groupByCustomer(closed);

  return (
    <div className="p-4 space-y-4 max-w-2xl mx-auto w-full">
      <div className="flex items-center justify-between pt-2">
        <div>
          <Link href="/stock-out" className="text-sm text-brand block mb-2">← กลับ</Link>
          <h1 className="text-xl font-bold text-gray-900">รายการที่รอส่งออก</h1>
          <p className="text-gray-500 text-sm">{open.length} รายการค้างส่ง</p>
        </div>
        {role === "admin" && (
          <Link
            href="/stock-out/expected/new"
            className="h-10 px-4 bg-brand text-white rounded-xl text-sm font-medium flex items-center gap-1.5"
          >
            + แจ้งล่วงหน้า
          </Link>
        )}
      </div>

      {items.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-4xl mb-3">📋</p>
          <p className="text-gray-500">ยังไม่มีรายการแจ้งล่วงหน้า</p>
        </div>
      ) : (
        <div className="space-y-6">
          {openGroups.map((group) => (
            <div key={`open-${group.key}`}>
              <div className="flex items-center justify-between gap-2 mb-2">
                <h2 className="font-semibold text-gray-900">
                  {group.customer}{group.project ? ` · ${group.project}` : ""}
                  {group.projectId && (
                    <Link href={`/projects/${group.projectId}`} className="ml-2 align-middle text-xs font-mono font-normal text-brand">
                      {group.projectCode ?? "โปรเจกต์"}
                    </Link>
                  )}
                </h2>
                {role === "admin" && (
                  <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`/stock-out/expected/new?${groupParams(group)}`}
                    className="inline-flex items-center justify-center h-8 px-2.5 rounded-lg border text-xs font-medium border-gray-300 bg-white text-gray-700 active:bg-gray-100"
                  >
                    + เพิ่มสินค้า
                  </Link>
                  <CreateRoundLink group={group} planned={planned} />
                  </div>
                )}
              </div>
              <div className="space-y-2">
                {group.items.map((item: any) => {
                  const pct = Math.min(100, Math.round((item.sold_quantity / item.expected_quantity) * 100));
                  const remaining = item.expected_quantity - item.sold_quantity;
                  return (
                    <Card key={item.id} className="py-3">
                        <Link href={`/stock-out/new?expected=${item.id}`} className="block active:opacity-70">
                          <div className="flex items-center gap-3">
                            {item.products_mf?.image_urls?.[0] ? (
                              <Image src={item.products_mf.image_urls[0]} alt={item.products_mf.name} width={80} height={56} className="h-14 w-auto max-w-20 rounded-lg object-contain shrink-0 bg-gray-50" />
                            ) : (
                              <div className="w-14 h-14 rounded-lg bg-gray-100 flex items-center justify-center shrink-0 text-xl">📦</div>
                            )}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <p className="font-medium text-gray-900 text-sm truncate">
                                  {item.products_mf?.name ?? "-"}
                                  {item.products_mf?.model && <span className="text-gray-500 font-normal"> · {item.products_mf.model}</span>}
                                </p>
                                <span className="text-xs font-semibold text-brand shrink-0">
                                  {item.sold_quantity}/{item.expected_quantity}
                                </span>
                              </div>
                              <div className="h-2 rounded-full bg-gray-200 mt-2 overflow-hidden">
                                <div className="h-full bg-brand" style={{ width: `${pct}%` }} />
                              </div>
                              <p className="text-xs text-gray-500 mt-1">เหลืออีก {remaining} {item.products_mf?.unit}</p>
                              {item.note && <p className="text-xs text-gray-500 mt-0.5">{item.note}</p>}
                            </div>
                          </div>
                        </Link>
                        <RoundChips item={item} planned={planned} />
                        <div className="flex flex-wrap items-center justify-end gap-2 mt-3 pt-3 border-t border-gray-200">
                          <Link
                            href={`/stock-out/expected/print?${new URLSearchParams({
                              customer: group.customer,
                              ...(group.project ? { project: group.project } : {}),
                            }).toString()}`}
                            className="inline-flex items-center justify-center h-8 px-2.5 rounded-lg border text-xs font-medium border-gray-300 bg-white text-gray-700 active:bg-gray-100"
                          >
                            🖨️ {group.items.length > 1 ? "พิมพ์ใบงานทั้งกลุ่ม" : "พิมพ์ใบงาน"}
                          </Link>
                          {role === "admin" && (
                            <>
                              <Link href={`/stock-out/expected/${item.id}/edit`} className="inline-flex items-center justify-center h-8 px-2.5 rounded-lg border text-xs font-medium border-gray-300 bg-white text-gray-700 active:bg-gray-100">
                                แก้ไข
                              </Link>
                              {item.sold_quantity === 0 && <DeleteExpectedButton id={item.id} />}
                            </>
                          )}
                        </div>
                        <RegisterStatus item={item} registeredCounts={registeredCounts} />
                      </Card>
                    );
                  })}
                </div>
              </div>
            ))}

          {closedGroups.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-gray-500 mb-2">ปิดรายการแล้ว</h2>
              <div className="space-y-5">
                {closedGroups.map((group) => (
                  <div key={`closed-${group.key}`}>
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <h3 className="font-medium text-gray-700 text-sm">
                        {group.customer}{group.project ? ` · ${group.project}` : ""}
                      </h3>
                      {role === "admin" && (
                        <CreateRoundLink group={group} planned={planned} />
                      )}
                    </div>
                    <div className="space-y-2">
                      {group.items.map((item: any) => (
                        <Card key={item.id} className="py-3">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <p className="font-medium text-gray-900 text-sm truncate">
                                  {item.products_mf?.name ?? "-"}
                                  {item.products_mf?.model && <span className="text-gray-500 font-normal"> · {item.products_mf.model}</span>}
                                </p>
                                <p className="text-xs text-gray-500 mt-0.5">
                                  ส่งแล้ว {item.sold_quantity}/{item.expected_quantity} {item.products_mf?.unit}
                                  {item.closed_at && ` · ปิดเมื่อ ${formatDate(item.closed_at)}`}
                                </p>
                              </div>
                              <Badge variant={item.sold_quantity >= item.expected_quantity ? "success" : "warning"}>
                                {item.sold_quantity >= item.expected_quantity ? "ครบ" : "บางส่วน"}
                              </Badge>
                            </div>
                            <RoundChips item={item} planned={planned} />
                            {item.sold_quantity > 0 && (
                            <div className="mt-3 pt-3 border-t border-gray-200">
                              <RegisterStatus item={item} registeredCounts={registeredCounts} />
                            </div>
                          )}
                          </Card>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
