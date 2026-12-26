import { createClient } from "@/lib/supabase/server";
import { notFound } from "next/navigation";
import { EditStockInForm } from "./EditStockInForm";
import Link from "next/link";

async function getData(id: string) {
  const supabase = createClient();
  const { data } = await supabase
    .from("stock_in_mf")
    .select("*, products_mf(name, model, unit)")
    .eq("id", id)
    .single();
  return data;
}

async function getLinkedCodes(id: string) {
  const supabase = createClient();
  const { data } = await supabase
    .from("qr_codes_mf")
    .select("code")
    .eq("stock_in_id", id)
    .order("code");
  return data?.map((r) => r.code) ?? [];
}

export default async function EditStockInPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const item = await getData(params.id);
  if (!item) notFound();
  const linkedCodes = await getLinkedCodes(params.id);

  return (
    <div className="p-4 max-w-lg mx-auto w-full">
      <div className="pt-2 mb-6">
        <Link href={`/stock-in/${params.id}`} className="text-sm text-brand block mb-2">← กลับ</Link>
        <h1 className="text-xl font-bold text-gray-900">แก้ไขรายการรับเข้า</h1>
        <p className="text-sm text-gray-500 mt-0.5">
          {item.products_mf?.name ?? "-"}
          {item.products_mf?.model && ` · ${item.products_mf.model}`}
        </p>
      </div>
      <EditStockInForm item={item} linkedCodes={linkedCodes} />
    </div>
  );
}
