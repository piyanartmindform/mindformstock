"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import Link from "next/link";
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
  cancelHref,
}: {
  customers: Customer[];
  users: User[];
  initial: ProjectFormValues;
  hasLinkedRecords?: boolean;
  cancelHref: string;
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

  const field = "flex min-w-0 flex-col gap-1";
  const label = "text-[13px] font-semibold text-ink md:text-xs";
  const control =
    "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm placeholder:text-[#8793a2] focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4] disabled:bg-gray-50";
  const hint = "text-xs text-muted";

  return (
    <form onSubmit={handleSubmit} className="pb-28 md:pb-0" noValidate>
      <div className="grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-2">
        <div className={`${field} sm:col-span-2`}>
          <label htmlFor="project-name" className={label}>ชื่อโปรเจกต์ *</label>
          <input
            id="project-name"
            name="name"
            value={values.name}
            onChange={(e) => set("name", e.target.value)}
            placeholder="เช่น ราชวิถี ชั้น 5"
            maxLength={200}
            className={control}
          />
        </div>

        {/* customer */}
        <div className={`${field} relative`}>
          <label htmlFor="customer-search" className={label}>ลูกค้า *</label>
          {isEdit && hasLinkedRecords ? (
            <>
              <div className="flex h-12 items-center rounded-[9px] border border-line bg-[#f7f9fb] px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm">
                {selectedCustomer?.name ?? "-"}
              </div>
              <p className={hint}>เปลี่ยนลูกค้าไม่ได้ เพราะมีรายการรอส่ง/ขายออก/รอบส่งเชื่อมกับโปรเจกต์นี้แล้ว</p>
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
                className={control}
                role="combobox"
                aria-expanded={pickerOpen}
                aria-controls="customer-options"
              />
              {pickerOpen && (
                <ul
                  id="customer-options"
                  className="absolute top-[74px] z-30 max-h-72 w-full overflow-auto rounded-[10px] border border-line bg-white py-1 shadow-lg"
                >
                  {matches.length === 0 ? (
                    <li className="px-4 py-3 text-sm text-muted">
                      ไม่พบลูกค้า — เพิ่มลูกค้าใหม่ได้ที่หน้า &ldquo;ลูกค้า&rdquo; ก่อน แล้วกลับมาสร้างโปรเจกต์
                    </li>
                  ) : (
                    matches.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => pickCustomer(c)}
                          className="block min-h-[44px] w-full px-4 py-3 text-left text-base text-ink md:min-h-9 md:py-2 md:text-sm hover:bg-[#f0f8fc] active:bg-[#e7f4fc]"
                        >
                          {c.name}
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              )}
              {selectedCustomer ? (
                <p className="text-xs text-[#16835a]">✓ เลือกลูกค้า: {selectedCustomer.name}</p>
              ) : (
                <p className={hint}>ต้องเลือกจากรายชื่อ ระบบจะไม่สร้างลูกค้าใหม่</p>
              )}
            </>
          )}
        </div>

        <div className={field}>
          <label htmlFor="responsible_user_id" className={label}>ผู้รับผิดชอบ</label>
          <select
            id="responsible_user_id"
            name="responsible_user_id"
            value={values.responsible_user_id}
            onChange={(e) => set("responsible_user_id", e.target.value)}
            className={control}
          >
            <option value="">ยังไม่ระบุ</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>{u.full_name ?? "(ไม่มีชื่อ)"}</option>
            ))}
          </select>
        </div>

        <div className={field}>
          <label htmlFor="start_date" className={label}>วันเริ่ม</label>
          <input
            id="start_date"
            name="start_date"
            type="date"
            value={values.start_date}
            onChange={(e) => set("start_date", e.target.value)}
            className={control}
          />
        </div>

        <div className={field}>
          <label htmlFor="target_delivery_date" className={label}>กำหนดส่งมอบ</label>
          <input
            id="target_delivery_date"
            name="target_delivery_date"
            type="date"
            value={values.target_delivery_date}
            min={values.start_date || undefined}
            onChange={(e) => set("target_delivery_date", e.target.value)}
            className={control}
          />
        </div>
        <p className={`${hint} -mt-2 sm:col-span-2`}>ยังไม่ทราบวันที่ เว้นว่างไว้ก่อนได้</p>

        <div className={field}>
          <label htmlFor="status" className={label}>สถานะ</label>
          <select
            id="status"
            name="status"
            value={values.status}
            onChange={(e) => set("status", e.target.value as ProjectStatus)}
            className={control}
          >
            {PROJECT_STATUSES.map((s) => (
              <option key={s} value={s}>{PROJECT_STATUS_LABEL[s]}</option>
            ))}
          </select>
        </div>

        <div className={`${field} sm:col-span-2`}>
          <label htmlFor="notes" className={label}>หมายเหตุ</label>
          <textarea
            id="notes"
            name="notes"
            rows={3}
            value={values.notes}
            onChange={(e) => set("notes", e.target.value)}
            className={`${control} h-auto py-3 md:h-auto md:py-2`}
            placeholder="รายละเอียดเพิ่มเติม (ถ้ามี)"
          />
        </div>
      </div>

      {(duplicateWarning || error) && (
        <div className="mt-4 space-y-2">
          {duplicateWarning && (
            <p role="alert" className="rounded-[10px] border border-[#f4e3bc] bg-[#fff6e3] px-4 py-3 text-sm text-[#7a5410]">{duplicateWarning}</p>
          )}
          {error && <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>}
        </div>
      )}

      <div className="fixed bottom-above-nav left-0 right-0 z-30 flex gap-2 border-t border-line bg-white p-3 md:static md:mt-6 md:justify-end md:border-t md:bg-transparent md:px-0 md:pb-0 md:pt-5">
        <Link href={cancelHref} className="hidden min-h-[48px] items-center justify-center rounded-[9px] border border-line bg-white px-5 md:min-h-10 md:px-4 text-sm font-semibold text-ink hover:bg-[#f1f7fb] md:inline-flex">
          ยกเลิก
        </Link>
        <button
          type="submit"
          disabled={saving}
          aria-busy={saving}
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[9px] border border-brand bg-brand px-6 text-base font-semibold md:min-h-10 md:px-5 md:text-sm text-white hover:bg-[#1676a8] disabled:cursor-not-allowed disabled:opacity-60 md:w-auto"
        >
          {saving && <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
          {isEdit ? "บันทึกการแก้ไข" : duplicateWarning ? "ยืนยันสร้างโปรเจกต์" : "สร้างโปรเจกต์"}
        </button>
      </div>
    </form>
  );
}
