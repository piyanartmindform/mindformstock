"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { PROJECT_STATUSES, PROJECT_STATUS_LABEL, friendlyDbError, type ProjectStatus } from "@/lib/projects";

type Customer = { id: string; name: string };
type User = { id: string; full_name: string | null };

export type ProjectFormValues = {
  id?: string;
  project_code?: string;
  customer_id: string;
  name: string;
  status: ProjectStatus;
  start_date: string;
  target_delivery_date: string;
  responsible_user_id: string;
  notes: string;
};

export function ProjectForm({
  customers,
  users,
  initial,
  hasLinkedRecords = false,
}: {
  customers: Customer[];
  users: User[];
  initial: ProjectFormValues;
  hasLinkedRecords?: boolean;
}) {
  const router = useRouter();
  const isEdit = Boolean(initial.id);
  const [values, setValues] = useState(initial);
  const [customerQuery, setCustomerQuery] = useState(
    customers.find((c) => c.id === initial.customer_id)?.name ?? ""
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [duplicateWarning, setDuplicateWarning] = useState("");

  const selectedCustomer = customers.find((c) => c.id === values.customer_id) ?? null;
  const matches = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    return (q ? customers.filter((c) => c.name.toLowerCase().includes(q)) : customers).slice(0, 8);
  }, [customerQuery, customers]);

  function set<K extends keyof ProjectFormValues>(key: K, v: ProjectFormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: v }));
    setDuplicateWarning("");
  }

  function pickCustomer(c: Customer) {
    set("customer_id", c.id);
    setCustomerQuery(c.name);
    setPickerOpen(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError("");

    const name = values.name.trim();
    if (!values.customer_id) return setError("กรุณาเลือกลูกค้าจากรายชื่อที่มีอยู่");
    if (!name) return setError("กรุณากรอกชื่อโปรเจกต์");
    if (values.start_date && values.target_delivery_date && values.target_delivery_date < values.start_date) {
      return setError("กำหนดส่งต้องไม่ก่อนวันเริ่ม");
    }

    setSaving(true);
    const supabase = createClient();

    // Same name for the same customer is allowed, but ask once so it is deliberate.
    if (!duplicateWarning) {
      let dupQuery = supabase
        .from("projects_mf")
        .select("project_code")
        .eq("customer_id", values.customer_id)
        .ilike("name", name.replace(/[%_\\]/g, "\\$&"))
        .limit(1);
      if (values.id) dupQuery = dupQuery.neq("id", values.id);
      const { data: dup } = await dupQuery;
      if (dup && dup.length > 0) {
        setDuplicateWarning(`ลูกค้านี้มีโปรเจกต์ชื่อเดียวกันแล้ว (${dup[0].project_code}) — กดบันทึกอีกครั้งถ้าต้องการสร้างแยก`);
        setSaving(false);
        return;
      }
    }

    const payload = {
      customer_id: values.customer_id,
      name,
      status: values.status,
      start_date: values.start_date || null,
      target_delivery_date: values.target_delivery_date || null,
      responsible_user_id: values.responsible_user_id || null,
      notes: values.notes.trim() || null,
    };

    const res = values.id
      ? await supabase.from("projects_mf").update(payload).eq("id", values.id).select("id").maybeSingle()
      : await supabase.from("projects_mf").insert(payload).select("id").maybeSingle();

    if (res.error || !res.data) {
      setSaving(false);
      setError(res.error ? friendlyDbError(res.error) : "บันทึกไม่สำเร็จ — บัญชีนี้ไม่มีสิทธิ์แก้ไขโปรเจกต์");
      return;
    }

    // Navigate only after the row is confirmed saved.
    router.push(`/projects/${res.data.id}?saved=1`);
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pb-28 md:pb-0" noValidate>
      {/* customer */}
      <div className="flex flex-col gap-1.5 relative">
        <label htmlFor="customer-search" className="text-sm font-medium text-gray-700">ลูกค้า *</label>
        {isEdit && hasLinkedRecords ? (
          <>
            <div className="h-12 flex items-center rounded-xl border border-gray-200 bg-gray-50 px-4 text-base text-gray-700">
              {selectedCustomer?.name ?? "-"}
            </div>
            <p className="text-xs text-gray-500">
              เปลี่ยนลูกค้าไม่ได้ เพราะมีรายการรอส่ง/ขายออก/รอบส่งเชื่อมกับโปรเจกต์นี้แล้ว
            </p>
          </>
        ) : (
          <>
            <input
              id="customer-search"
              type="text"
              autoComplete="off"
              value={customerQuery}
              onChange={(e) => {
                setCustomerQuery(e.target.value);
                setPickerOpen(true);
                if (selectedCustomer && e.target.value !== selectedCustomer.name) set("customer_id", "");
              }}
              onFocus={() => setPickerOpen(true)}
              placeholder="พิมพ์เพื่อค้นหาลูกค้าที่มีอยู่"
              className="h-12 w-full rounded-xl border border-gray-300 bg-white px-4 text-base focus:outline-none focus:ring-2 focus:ring-brand"
              role="combobox"
              aria-expanded={pickerOpen}
              aria-controls="customer-options"
            />
            {pickerOpen && (
              <ul
                id="customer-options"
                className="absolute top-full z-30 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-gray-200 bg-white py-1 shadow-lg"
              >
                {matches.length === 0 ? (
                  <li className="px-4 py-3 text-sm text-gray-500">
                    ไม่พบลูกค้า — เพิ่มลูกค้าใหม่ได้ที่หน้า &ldquo;ลูกค้า&rdquo; ก่อน แล้วกลับมาสร้างโปรเจกต์
                  </li>
                ) : (
                  matches.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => pickCustomer(c)}
                        className="block w-full px-4 py-3 text-left text-base hover:bg-sky-50 active:bg-sky-100"
                      >
                        {c.name}
                      </button>
                    </li>
                  ))
                )}
              </ul>
            )}
            {selectedCustomer ? (
              <p className="text-xs text-green-700">✓ เลือกลูกค้า: {selectedCustomer.name}</p>
            ) : (
              <p className="text-xs text-gray-500">ต้องเลือกจากรายชื่อ ระบบจะไม่สร้างลูกค้าใหม่</p>
            )}
          </>
        )}
      </div>

      <Input
        label="ชื่อโปรเจกต์ *"
        name="name"
        value={values.name}
        onChange={(e) => set("name", e.target.value)}
        placeholder="เช่น ราชวิถี ชั้น 5"
        maxLength={200}
      />

      <Select label="สถานะ" name="status" value={values.status} onChange={(e) => set("status", e.target.value as ProjectStatus)}>
        {PROJECT_STATUSES.map((s) => (
          <option key={s} value={s}>{PROJECT_STATUS_LABEL[s]}</option>
        ))}
      </Select>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Input
          label="วันเริ่ม"
          name="start_date"
          type="date"
          value={values.start_date}
          onChange={(e) => set("start_date", e.target.value)}
        />
        <Input
          label="กำหนดส่งมอบ"
          name="target_delivery_date"
          type="date"
          value={values.target_delivery_date}
          min={values.start_date || undefined}
          onChange={(e) => set("target_delivery_date", e.target.value)}
        />
      </div>
      <p className="-mt-2 text-xs text-gray-500">ยังไม่ทราบวันที่ เว้นว่างไว้ก่อนได้</p>

      <Select
        label="ผู้รับผิดชอบ"
        name="responsible_user_id"
        value={values.responsible_user_id}
        onChange={(e) => set("responsible_user_id", e.target.value)}
      >
        <option value="">ยังไม่ระบุ</option>
        {users.map((u) => (
          <option key={u.id} value={u.id}>{u.full_name ?? "(ไม่มีชื่อ)"}</option>
        ))}
      </Select>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="notes" className="text-sm font-medium text-gray-700">หมายเหตุ</label>
        <textarea
          id="notes"
          name="notes"
          rows={3}
          value={values.notes}
          onChange={(e) => set("notes", e.target.value)}
          className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-brand"
          placeholder="รายละเอียดเพิ่มเติม (ถ้ามี)"
        />
      </div>

      {duplicateWarning && (
        <p role="alert" className="rounded-xl bg-yellow-50 px-4 py-3 text-sm text-yellow-800">{duplicateWarning}</p>
      )}
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      <div className="fixed bottom-16 left-0 right-0 p-3 bg-white border-t border-gray-200 md:relative md:bottom-auto md:left-auto md:right-auto md:bg-transparent md:border-0 md:p-0">
        <Button type="submit" fullWidth loading={saving}>
          {isEdit ? "บันทึกการแก้ไข" : duplicateWarning ? "ยืนยันสร้างโปรเจกต์" : "สร้างโปรเจกต์"}
        </Button>
      </div>
    </form>
  );
}
