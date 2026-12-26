import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRole } from "@/lib/auth";
import { lineName, type Costing } from "@/lib/costing";
import { PageHeading, linkText } from "../../../../ui";
import { CompareSetForm } from "../CompareSetForm";

export const dynamic = "force-dynamic";

export default async function NewComparePage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ line?: string }> }) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  if ((await getCurrentUserRole()) !== "admin") redirect(`/projects/${params.id}`);
  const { data, error } = await createClient().rpc("get_project_costing", { p_project_id: params.id });
  if (error) throw new Error("โหลดต้นทุนไม่สำเร็จ");
  const costing = data as Costing;
  // from a sales line with several supplier quotes: one option per quote, for the admin to check and correct
  const line = costing.lines.find((l) => l.line_id === searchParams.line);
  const members: Record<string, number> = {};
  if (line) {
    const quotes: string[] = [];
    for (const c of costing.costs.filter((x) => x.supplier_quote_id && !x.compare_set_id && x.shares.some((s) => s.line_id === line.line_id))) {
      if (!quotes.includes(c.supplier_quote_id!)) quotes.push(c.supplier_quote_id!);
      members[c.id] = Math.min(9, quotes.indexOf(c.supplier_quote_id!) + 1);
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 px-3 pb-28 pt-5 sm:px-5 md:px-8 md:pb-8 md:pt-7">
      <Link href={`/projects/${params.id}?tab=cost`} className={linkText}>← กลับไปที่ต้นทุนและกำไร</Link>
      <PageHeading eyebrow="ต้นทุนและกำไร" title="เทียบราคา" sub="เริ่มจากต้นทุนที่บันทึกไว้ เลือกไว้ทางเดียวก่อนก็ได้ แล้วเพิ่มราคาของเจ้าอื่นในหน้าถัดไป" />
      <CompareSetForm projectId={params.id} costing={costing} initialName={line ? lineName(line).slice(0, 120) : ""} initialMembers={members} />
    </div>
  );
}
