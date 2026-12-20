"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import { CUSTOMER_TYPE_LABEL, type CustomerType } from "@/lib/customers";
import { PageHeading, Panel, PanelHead, StatusPill, btnPrimary, btnSecondary } from "../../projects/ui";

interface Props {
  customerName: string;
  isAdmin: boolean;
  customer: {
    id: string;
    name: string;
    notes: string | null;
    contact_person: string | null;
    phone: string | null;
    address: string | null;
    tax_id: string | null;
    customer_type: CustomerType;
  } | null;
}

// Customer workspace heading: name, type, edit/delete and (admin) create project. Save/delete logic unchanged.
export function CustomerDetailActions({ customerName, isAdmin, customer }: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(customer?.name ?? customerName);
  const [editCustomerType, setEditCustomerType] = useState<CustomerType>(customer?.customer_type ?? "juristic");
  const [editContactPerson, setEditContactPerson] = useState(customer?.contact_person ?? "");
  const [editPhone, setEditPhone] = useState(customer?.phone ?? "");
  const [editAddress, setEditAddress] = useState(customer?.address ?? "");
  const [editTaxId, setEditTaxId] = useState(customer?.tax_id ?? "");
  const [editNotes, setEditNotes] = useState(customer?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");

  async function handleSave() {
    if (!customer) return;
    const trimmedName = editName.trim();
    if (!trimmedName) return;
    setSaving(true);
    setError("");
    const supabase = createClient();

    // 1) details other than the name (safe on their own)
    const { data: updated, error: updateError } = await supabase
      .from("customers_mf")
      .update({
        customer_type: editCustomerType,
        contact_person: editContactPerson.trim() || null,
        phone: editPhone.trim() || null,
        address: editAddress.trim() || null,
        tax_id: editTaxId.trim() || null,
        notes: editNotes.trim() || null,
      })
      .eq("id", customer.id)
      .select("id")
      .maybeSingle();

    if (updateError) {
      setSaving(false);
      setError(updateError.message);
      return;
    }
    if (!updated) {
      // no row affected (e.g. RLS blocked the write) — don't touch other tables
      setSaving(false);
      setError("บันทึกไม่สำเร็จ ไม่มีสิทธิ์แก้ไขข้อมูลนี้");
      return;
    }

    // 2) the name is copied as text into several tables (รายการรอส่ง ขายออก ประกัน รอบส่ง).
    //    rename_customer changes the customer and every copy in ONE transaction: all or nothing.
    if (trimmedName !== customerName) {
      const { error: renameError } = await supabase.rpc("rename_customer", {
        p_customer_id: customer.id,
        p_new_name: trimmedName,
      });
      if (renameError) {
        setSaving(false);
        setError(
          renameError.code === "23505"
            ? "ชื่อลูกค้านี้มีอยู่แล้ว — ข้อมูลอื่นบันทึกแล้ว ชื่อเดิมยังใช้อยู่ทุกรายการ"
            : `บันทึกข้อมูลอื่นแล้ว แต่เปลี่ยนชื่อไม่สำเร็จ (ชื่อเดิมยังใช้อยู่ทุกรายการ ไม่มีรายการไหนเปลี่ยนครึ่งทาง): ${friendlyDbError(renameError)}`
        );
        return;
      }
    }

    setSaving(false);
    router.push(`/customers/${encodeURIComponent(trimmedName)}`);
    router.refresh();
  }

  async function handleDelete() {
    if (!customer) return;
    if (!confirm(`ลบ "${customerName}" ออกจากรายชื่อ?`)) return;
    setDeleting(true);
    const supabase = createClient();
    const { error: deleteError } = await supabase.from("customers_mf").delete().eq("id", customer.id);
    if (deleteError) {
      setDeleting(false);
      setError(
        deleteError.code === "23503"
          ? "ลบลูกค้านี้ไม่ได้ เพราะมีโปรเจกต์อ้างอิงอยู่ — เปลี่ยนสถานะโปรเจกต์เป็น \"ยกเลิก\" แทนการลบ"
          : `ลบไม่สำเร็จ: ${deleteError.message}`
      );
      return;
    }
    router.push("/customers");
    router.refresh();
  }

  const input =
    "w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 py-3 text-base text-ink md:py-2 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";
  const typeButton = (t: CustomerType) =>
    `h-12 flex-1 rounded-[9px] border text-sm font-semibold md:h-10 ${
      editCustomerType === t ? "border-brand bg-brand text-white" : "border-[#d5dee7] bg-white text-ink"
    }`;
  const contact = [customer?.contact_person, customer?.phone].filter(Boolean).join(" · ");

  return (
    <div className="space-y-4">
      <PageHeading
        eyebrow="CUSTOMER"
        title={customerName}
        titleExtra={
          customer && (
            <StatusPill tone={customer.customer_type === "individual" ? "info" : "gray"}>
              {CUSTOMER_TYPE_LABEL[customer.customer_type]}
            </StatusPill>
          )
        }
        sub={customer ? contact || "ยังไม่มีข้อมูลผู้ติดต่อ" : "ชื่อนี้มีในประวัติขาย/ประกัน แต่ยังไม่อยู่ในรายชื่อลูกค้า"}
        actions={
          customer &&
          !editing && (
            <>
              {isAdmin && (
                <Link href={`/projects/new?customer=${customer.id}`} className={`${btnPrimary} h-12 md:h-10`}>
                  + สร้างโปรเจกต์
                </Link>
              )}
              <button type="button" onClick={() => setEditing(true)} className={`${btnSecondary} h-12 md:h-10`}>
                แก้ไขข้อมูล
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={deleting}
                className={`${btnSecondary} h-12 md:h-10 text-red-600 disabled:opacity-50`}
              >
                {deleting ? "กำลังลบ..." : "ลบ"}
              </button>
            </>
          )
        }
      />

      {!editing && error && (
        <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>
      )}

      {customer && editing && (
        <Panel className="border-[#b9def1]">
          <PanelHead
            title="แก้ไขข้อมูลลูกค้า"
            sub="เปลี่ยนชื่อแล้ว ประวัติขาย รายการรอส่ง ประกัน และรอบส่งจะเปลี่ยนตามทั้งหมดในครั้งเดียว"
          />
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block md:col-span-2">
              <span className="mb-1 block text-sm font-semibold text-ink">ชื่อลูกค้า / บริษัท *</span>
              <input value={editName} onChange={(e) => setEditName(e.target.value)} className={input} />
            </label>
            <div className="md:col-span-2">
              <span className="mb-1 block text-sm font-semibold text-ink">ประเภท</span>
              <div className="flex gap-2">
                <button type="button" aria-pressed={editCustomerType === "juristic"} onClick={() => setEditCustomerType("juristic")} className={typeButton("juristic")}>
                  {CUSTOMER_TYPE_LABEL.juristic}
                </button>
                <button type="button" aria-pressed={editCustomerType === "individual"} onClick={() => setEditCustomerType("individual")} className={typeButton("individual")}>
                  {CUSTOMER_TYPE_LABEL.individual}
                </button>
              </div>
            </div>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">ชื่อผู้ติดต่อ</span>
              <input value={editContactPerson} onChange={(e) => setEditContactPerson(e.target.value)} className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">เบอร์ติดต่อ</span>
              <input value={editPhone} onChange={(e) => setEditPhone(e.target.value)} inputMode="tel" className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">เลขประจำตัวผู้เสียภาษี (Tax ID)</span>
              <input value={editTaxId} onChange={(e) => setEditTaxId(e.target.value)} inputMode="numeric" className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">หมายเหตุ</span>
              <input value={editNotes} onChange={(e) => setEditNotes(e.target.value)} className={input} />
            </label>
            <label className="block md:col-span-2">
              <span className="mb-1 block text-sm font-semibold text-ink">ที่อยู่บริษัท</span>
              <textarea value={editAddress} onChange={(e) => setEditAddress(e.target.value)} rows={2} className={`${input} resize-none`} />
            </label>
            {error && <p role="alert" className="text-sm text-[#9b2f29] md:col-span-2">{error}</p>}
            <div className="flex gap-2 md:col-span-2 md:justify-end">
              <button
                type="button"
                onClick={() => { setEditing(false); setError(""); }}
                className={`${btnSecondary} h-12 md:h-10`}
              >
                ยกเลิก
              </button>
              <button type="button" onClick={handleSave} disabled={saving} className={`${btnPrimary} h-12 md:h-10 flex-1 disabled:opacity-50 md:flex-none`}>
                {saving ? "กำลังบันทึก..." : "บันทึก"}
              </button>
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
}
