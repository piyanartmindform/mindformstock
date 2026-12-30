"use client";

import { useState } from "react";
import type { Supplier } from "@/lib/purchasing";
import { btnPrimary, btnSecondary } from "../../ui";
import { useCommand } from "./useCommand";
import { alertBox, control, label } from "./styles";

const EMPTY = { name: "", tax_id: "", branch: "", address: "", contact_name: "", phone: "", email: "", is_active: true };
type Draft = typeof EMPTY;
const plain = (s: string) => s.toLowerCase().replace(/บริษัท|จำกัด|\(มหาชน\)|หจก\.?|ห้างหุ้นส่วน|co\.?,?|ltd\.?|limited|[\s.,()]/g, "");

// Pick a supplier from the list, or add / correct one here. Not a <form>: it sits inside the PO form.
export function SupplierPicker({ initial, value, onChange, locked }: { initial: Supplier[]; value: string; onChange: (id: string) => void; locked: boolean }) {
  const [list, setList] = useState(initial);
  const [editing, setEditing] = useState<null | "new" | "edit">(null);
  const [d, setD] = useState<Draft>(EMPTY);
  const { run, busy, error, setError } = useCommand();
  const current = list.find((s) => s.id === value);
  const key = plain(d.name);
  const similar = key.length < 2 ? [] : list.filter((s) => !(editing === "edit" && s.id === value) && (plain(s.name).includes(key) || (plain(s.name).length > 1 && key.includes(plain(s.name))))).slice(0, 3);

  function open(mode: "new" | "edit") {
    setError("");
    setD(mode === "edit" && current ? { name: current.name, tax_id: current.tax_id ?? "", branch: current.branch, address: current.address ?? "", contact_name: current.contact_name ?? "", phone: current.phone ?? "", email: current.email ?? "", is_active: current.is_active } : EMPTY);
    setEditing(mode);
  }
  async function save() {
    if (!d.name.trim()) return setError("ต้องระบุชื่อ Supplier");
    const old = editing === "edit" ? current : undefined;
    const r = await run<{ id: string; version: number }>("save_supplier", { p_id: old?.id ?? null, p_version: old?.version ?? null, p_supplier: d });
    if (!r) return;
    const saved: Supplier = { ...d, name: d.name.trim(), id: r.id, version: r.version };
    setList((l) => [...l.filter((s) => s.id !== r.id), saved].sort((a, b) => a.name.localeCompare(b.name, "th")));
    onChange(r.id);
    setEditing(null);
  }
  const field = (k: Exclude<keyof Draft, "is_active">, text: string, wide = false) => (
    <div className={wide ? "sm:col-span-2" : ""}>
      <label htmlFor={`sup-${k}`} className={label}>{text}</label>
      <input id={`sup-${k}`} value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} className={`${control} mt-1`} />
    </div>
  );

  return (
    <div>
      <label htmlFor="po-supplier" className={label}>Supplier *</label>
      <div className="mt-1 flex flex-wrap gap-2">
        <select id="po-supplier" value={value} disabled={locked} onChange={(e) => { onChange(e.target.value); setEditing(null); }} className={`${control} min-w-0 flex-1 basis-52`}>
          <option value="">เลือก Supplier</option>
          {list.filter((s) => s.is_active || s.id === value).map((s) => <option key={s.id} value={s.id}>{s.name}{s.branch ? ` (สาขา ${s.branch})` : ""}</option>)}
        </select>
        {!locked && <button type="button" onClick={() => open("new")} className={btnSecondary}>+ เพิ่มใหม่</button>}
        {current && <button type="button" onClick={() => open("edit")} className={btnSecondary}>แก้ข้อมูล</button>}
      </div>
      {editing && (
        <div
          className="mt-3 rounded-[12px] border border-line bg-[#f7f9fb] p-4"
          data-testid="supplier-editor"
          onKeyDown={(e) => {
            if (e.key !== "Enter" || (e.target as HTMLElement).tagName !== "INPUT") return;
            e.preventDefault();
            save();
          }}
        >
          <p className="text-sm font-bold text-ink">{editing === "new" ? "เพิ่ม Supplier" : "แก้ข้อมูล Supplier"}</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {field("name", "ชื่อ *", true)}
            {similar.length > 0 && (
              <p className="text-sm text-[#8f5c05] sm:col-span-2" data-testid="similar-suppliers">
                มีชื่อคล้ายกันแล้ว: {similar.map((s, i) => (
                  <span key={s.id}>{i > 0 && ", "}<button type="button" className="font-semibold underline" onClick={() => { onChange(s.id); setEditing(null); }} disabled={locked}>{s.name}</button></span>
                ))} — ถ้าเป็นเจ้าเดียวกันให้เลือกชื่อนั้น
              </p>
            )}
            {field("tax_id", "เลขผู้เสียภาษี")}
            {field("branch", "สาขา")}
            {field("address", "ที่อยู่", true)}
            {field("contact_name", "ผู้ติดต่อ")}
            {field("phone", "โทร.")}
            {field("email", "อีเมล")}
            {editing === "edit" && (
              <label className="flex min-h-[44px] items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={d.is_active} onChange={(e) => setD({ ...d, is_active: e.target.checked })} className="h-5 w-5" /> ยังใช้งานอยู่
              </label>
            )}
          </div>
          {error && <p role="alert" className={`${alertBox} mt-3`}>{error}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={busy} onClick={save} className={btnPrimary}>{busy ? "กำลังบันทึก…" : "บันทึก Supplier"}</button>
            <button type="button" onClick={() => setEditing(null)} className={btnSecondary}>ปิด</button>
          </div>
        </div>
      )}
    </div>
  );
}
