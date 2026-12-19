"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { CustomerCombobox } from "@/components/ui/CustomerCombobox";
import { ProjectField } from "@/components/ui/ProjectField";
import { friendlyDbError } from "@/lib/projects";

export function EditStockOutForm({ item }: { item: any }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [customerInput, setCustomerInput] = useState<string>(item.customer_name ?? "");
  // a stock-out made from an expected item keeps that item's project link
  const projectLocked = Boolean(item.stock_out_expected_id && item.project_id);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError("");

    const fd = new FormData(e.currentTarget);
    const newQty = Number(fd.get("quantity"));
    const oldQty = item.quantity;
    const diff = newQty - oldQty;

    const supabase = createClient();

    const { error: updateError } = await supabase
      .from("stock_out_mf")
      .update({
        quantity: newQty,
        sold_date: fd.get("sold_date") as string,
        customer_name: fd.get("customer_name") as string,
        project_name: (fd.get("project_name") as string) || null,
        project_id: (fd.get("project_id") as string) || null,
        price: fd.get("price") ? Number(fd.get("price")) : null,
        notes: (fd.get("notes") as string) || null,
      })
      .eq("id", item.id);

    if (updateError) {
      setError(friendlyDbError(updateError));
      setLoading(false);
      return;
    }

    // names are copied into several tables; rename the whole customer + project pair together
    const newCustomer = (fd.get("customer_name") as string).trim();
    const newProject = ((fd.get("project_name") as string) || "").trim();
    const namesChanged =
      newCustomer !== (item.customer_name ?? "") || newProject !== (item.project_name ?? "");
    // Picking/removing a project link is not a rename; don't relabel other rows by name.
    const linkChanged = ((fd.get("project_id") as string) || "") !== (item.project_id ?? "");
    if (namesChanged && !linkChanged && fd.get("propagate")) {
      const { error: renameError } = await supabase.rpc("rename_customer_project", {
        p_old_customer: item.customer_name,
        p_old_project: item.project_name ?? "",
        p_new_customer: newCustomer,
        p_new_project: newProject,
      });
      if (renameError) {
        setError(`บันทึกรายการนี้แล้ว แต่เปลี่ยนชื่อที่อื่นไม่สำเร็จ: ${friendlyDbError(renameError)}`);
        setLoading(false);
        return;
      }
    }

    // Adjust stock if quantity changed
    if (diff !== 0) {
      if (diff > 0) {
        // Sold more → decrement stock further
        await supabase.rpc("decrement_stock", { p_id: item.product_id, amount: diff });
      } else {
        // Sold less → return to stock
        await supabase.rpc("increment_stock", { p_id: item.product_id, amount: -diff });
      }
    }

    router.push("/stock-out");
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pb-28">
      <div className="rounded-xl bg-gray-50 px-4 py-3 text-sm text-gray-600">
        สต็อกปัจจุบัน: <strong className="text-gray-900">{item.products_mf?.current_stock} {item.products_mf?.unit}</strong>
        <span className="text-gray-400 ml-2">(ก่อนปรับ)</span>
      </div>

      <Input
        label="จำนวนขาย *"
        name="quantity"
        type="number"
        inputMode="numeric"
        required
        min="1"
        defaultValue={item.quantity}
      />
      <Input
        label="วันที่ขาย *"
        name="sold_date"
        type="date"
        required
        defaultValue={item.sold_date}
      />
      <CustomerCombobox
        label="ชื่อลูกค้า"
        name="customer_name"
        required
        defaultValue={item.customer_name ?? ""}
        onValueChange={setCustomerInput}
      />
      <ProjectField
        customerName={customerInput}
        defaultProjectId={item.project_id ?? ""}
        defaultProjectName={item.project_name ?? ""}
        readOnly={projectLocked}
      />
      {projectLocked && (
        <p className="-mt-2 text-xs text-gray-500">
          โปรเจกต์: {item.project_name} — ตามรายการรอส่งที่ใช้ตัดสต็อก (แก้ที่รายการรอส่ง)
        </p>
      )}
      <label className="flex items-start gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
        <input type="checkbox" name="propagate" defaultChecked className="mt-0.5 h-5 w-5 shrink-0" />
        <span>
          ถ้าแก้ชื่อลูกค้า/โปรเจค ให้เปลี่ยนที่อื่นที่เชื่อมโยงด้วย (รายการที่รอส่งออก รายการขายอื่น การลงทะเบียนประกัน
          และรอบส่ง ของลูกค้า+โปรเจคเดิมนี้) ถ้าเป็นการแก้ชื่อลูกค้าเป็นชื่อใหม่ที่ยังไม่มีในรายชื่อลูกค้า
          ชื่อในหน้า &ldquo;ลูกค้า&rdquo; จะเปลี่ยนตามด้วย เอาติ๊กออกถ้าจะแก้เฉพาะรายการนี้
        </span>
      </label>
      <Input
        label="ราคา (บาท)"
        name="price"
        type="number"
        inputMode="numeric"
        defaultValue={item.price ?? ""}
        placeholder="ไม่บังคับ"
      />
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium text-gray-700">หมายเหตุ</label>
        <textarea
          name="notes"
          rows={2}
          defaultValue={item.notes ?? ""}
          className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-brand focus:border-transparent"
          placeholder="หมายเหตุ..."
        />
      </div>

      {error && <p className="text-sm text-red-500">{error}</p>}

      <div className="fixed bottom-16 left-0 right-0 p-4 bg-white border-t border-gray-200 md:relative md:bottom-auto md:left-auto md:right-auto md:bg-transparent md:border-0 md:p-0">
        <Button type="submit" fullWidth loading={loading}>
          บันทึกการแก้ไข
        </Button>
      </div>
    </form>
  );
}
