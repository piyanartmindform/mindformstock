import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { formatBaht } from "@/lib/quotations";
import { warningText, type Budget, type BudgetDiff, type BudgetSnapshot } from "@/lib/costing";
import { PageHeading, Panel, PanelHead, linkText } from "../../../../ui";
import { when } from "../BudgetBox";
import { BudgetCards, BudgetChanges, BudgetLines } from "../BudgetParts";

export const dynamic = "force-dynamic";

type Loaded = { budget: Budget & { snapshot: BudgetSnapshot; keep_reasons: Record<string, string> }; is_complete: boolean; diff: BudgetDiff };

// One confirmed budget, exactly as it was, and how today differs from it. Admin only (also in the database).
export default async function BudgetPage(props: { params: Promise<{ id: string; budgetId: string }>; searchParams: Promise<{ confirmed?: string }> }) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${params.id}`);
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(params.budgetId)) notFound();
  const supabase = createClient();
  const [res, versionsRes, directoryRes] = await Promise.all([
    supabase.rpc("get_project_budget", { p_id: params.budgetId }),
    supabase.from("project_cost_budgets_mf").select("id, version, total_cost, profit, confirmed_at").eq("project_id", params.id).order("version", { ascending: false }),
    supabase.rpc("mf_user_directory"),
  ]);
  if (res.error || versionsRes.error) throw new Error("โหลดงบต้นทุนไม่สำเร็จ");
  const data = res.data as Loaded | null;
  if (!data || data.budget.project_id !== params.id) notFound();
  const { budget: b, diff } = data;
  const s = b.snapshot;
  const versions = versionsRes.data as Pick<Budget, "id" | "version" | "total_cost" | "profit" | "confirmed_at">[];
  const who = ((directoryRes.data ?? []) as { id: string; full_name: string | null }[]).find((u) => u.id === b.confirmed_by)?.full_name;
  const lineOf = new Map(s.lines.map((l) => [l.line_id, l]));
  const costOf = new Map(s.costs.map((x) => [x.id, x]));

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 px-3 pb-28 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={`/projects/${params.id}?tab=cost`} className={linkText}>← กลับไปที่ต้นทุนและกำไร</Link>
      {searchParams.confirmed === "1" && (
        <p role="status" className="rounded-[10px] border border-[#bfe6d2] bg-[#e5f6ed] px-4 py-3 text-sm text-[#105f41]">✓ ยืนยันงบต้นทุนฉบับ {b.version} แล้ว ถ้าต้นทุนเปลี่ยนภายหลัง หน้านี้จะแสดงส่วนต่างให้</p>
      )}
      <PageHeading
        eyebrow="ต้นทุนและกำไร"
        title={`งบต้นทุนฉบับ ${b.version}`}
        sub={<>ยืนยันโดย {who || "ผู้ดูแลระบบ"} · {when(b.confirmed_at)}{versions[0]?.version > b.version && ` · มีฉบับ ${versions[0].version} แล้ว`}</>}
      />
      <BudgetCards s={s} />
      {(b.note || s.warnings.length > 0) && (
        <Panel>
          {b.note && <><PanelHead title={b.version > 1 ? "เหตุผลที่ยืนยันฉบับนี้" : "หมายเหตุ"} /><p className="-mt-2 whitespace-pre-wrap break-words text-sm text-ink">{b.note}</p></>}
          {s.warnings.length > 0 && (
            <div className={b.note ? "mt-4" : ""}>
              <h2 className="text-sm font-bold text-ink">เรื่องที่รับทราบตอนยืนยัน</h2>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[#3b4a5c]">{s.warnings.map((w, i) => <li key={i}>{warningText(w, lineOf, costOf)}</li>)}</ul>
            </div>
          )}
        </Panel>
      )}
      {diff.changed ? (
        <BudgetChanges d={diff} title="ปัจจุบันต่างจากงบนี้" sub="งบนี้ → ปัจจุบัน" incomplete={!data.is_complete} />
      ) : !data.is_complete ? (
        <p className="rounded-[10px] border border-[#f1d9a6] bg-[#fff8e8] px-4 py-3 text-sm text-[#6b4a07]" data-testid="budget-incomplete">
          <span className="font-semibold">ต้นทุนปัจจุบันยังไม่ครบ</span> — ยอดยังตรงกับงบนี้ แต่อาจเปลี่ยนอีก ดูสิ่งที่ต้องทำในแท็บต้นทุนและกำไร
        </p>
      ) : (
        <p className="rounded-[10px] border border-line bg-white px-4 py-3 text-sm text-ink" data-testid="budget-same">ต้นทุนปัจจุบันตรงกับงบนี้</p>
      )}
      <BudgetLines s={s} keepReasons={b.keep_reasons} />
      {versions.length > 1 && (
        <Panel>
          <PanelHead title={`งบทั้งหมด ${versions.length} ฉบับ`} />
          <ul className="divide-y divide-line rounded-[11px] border border-line text-sm" data-testid="budget-versions">
            {versions.map((v) => (
              <li key={v.id}>
                <Link href={`/projects/${params.id}/costs/budget/${v.id}`} aria-current={v.id === b.id ? "page" : undefined} className={`flex min-h-[48px] flex-wrap items-center justify-between gap-x-4 px-4 py-2 hover:bg-[#f0f8fc] ${v.id === b.id ? "bg-[#f2faff] font-semibold" : ""}`}>
                  <span className="text-ink">ฉบับ {v.version}{v.id === b.id && " (ฉบับนี้)"} <span className="font-normal text-muted">· {when(v.confirmed_at)}</span></span>
                  <span className="tabular-nums text-ink">ต้นทุน {formatBaht(v.total_cost)} · กำไร {formatBaht(v.profit)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
