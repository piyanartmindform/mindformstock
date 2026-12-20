"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { CUSTOMER_TYPE_LABEL, fetchAllRows, type CustomerType } from "@/lib/customers";
import { PageHeading, Panel, PanelHead, btnPrimary, btnSecondary } from "../projects/ui";

const CSV_HEADERS = ["ชื่อลูกค้า/บริษัท", "ประเภท (นิติบุคคล/บุคคลธรรมดา)", "ชื่อผู้ติดต่อ", "เบอร์ติดต่อ", "ที่อยู่บริษัท", "Tax ID", "หมายเหตุ"];

function parseCustomerType(value: string): CustomerType | null {
  const v = value.trim();
  if (!v) return null;
  return v === "บุคคลธรรมดา" || v.toLowerCase() === "individual" ? "individual" : "juristic";
}

// ตัดคำต่อท้ายบริษัท/เครื่องหมายวรรคตอนออกก่อนเทียบชื่อ เพื่อจับคู่ชื่อที่พิมพ์ต่างกันเล็กน้อยกับชื่อที่มีอยู่แล้ว
const SUFFIX_WORDS = ["บริษัท", "จำกัด (มหาชน)", "จำกัด", "หจก.", "co.,ltd.", "co., ltd.", "co ltd", "ltd.", "ltd", "limited", "inc.", "inc", "corp.", "corp"];

function normalizeName(raw: string): string {
  let s = raw.toLowerCase();
  for (const w of SUFFIX_WORDS) s = s.split(w.toLowerCase()).join("");
  return s.replace(/[()., \-]/g, "").trim();
}

function findBestMatch(name: string, candidates: string[]): string {
  const norm = normalizeName(name);
  if (!norm) return "";
  const exact = candidates.find((c) => normalizeName(c) === norm);
  if (exact) return exact;
  const partial = candidates.find((c) => {
    const cn = normalizeName(c);
    return cn.length >= 4 && norm.length >= 4 && (cn.includes(norm) || norm.includes(cn));
  });
  return partial ?? "";
}

function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

interface ImportRow {
  name: string;
  customer_type: CustomerType | null;
  contact_person: string | null;
  phone: string | null;
  address: string | null;
  tax_id: string | null;
  notes: string | null;
  matchTarget: string; // "" = สร้างลูกค้าใหม่, ไม่ว่าง = รวมเข้ากับลูกค้าเดิมชื่อนี้
}

type Message = { type: "success" | "error"; text: string };

const input =
  "w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 py-3 text-base text-ink md:py-2 md:text-sm placeholder:text-[#8793a2] focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";

// Page heading with "+ เพิ่มลูกค้า" and a secondary "เพิ่มเติม" menu (CSV template / import),
// plus the add form and the import review. Saved changes refresh the server-rendered list and counts.
export function CustomerToolbar({ customers }: { customers: { id: string; name: string }[] }) {
  const router = useRouter();
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCustomerType, setNewCustomerType] = useState<CustomerType>("juristic");
  const [newContactPerson, setNewContactPerson] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [newTaxId, setNewTaxId] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");
  const [message, setMessage] = useState<Message | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [pendingImport, setPendingImport] = useState<ImportRow[] | null>(null);
  const [mappingOptions, setMappingOptions] = useState<string[]>([]);
  const [confirmingImport, setConfirmingImport] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menuOpen]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setAdding(true);
    setAddError("");
    const supabase = createClient();
    const { error } = await supabase.from("customers_mf").insert({
      name: newName.trim(),
      customer_type: newCustomerType,
      contact_person: newContactPerson.trim() || null,
      phone: newPhone.trim() || null,
      address: newAddress.trim() || null,
      tax_id: newTaxId.trim() || null,
      notes: newNotes.trim() || null,
    });
    setAdding(false);
    if (error) {
      setAddError(error.code === "23505" ? "ชื่อลูกค้านี้มีอยู่แล้ว" : error.message);
      return;
    }
    setMessage({ type: "success", text: `เพิ่มลูกค้า "${newName.trim()}" แล้ว` });
    setNewName("");
    setNewCustomerType("juristic");
    setNewContactPerson("");
    setNewPhone("");
    setNewAddress("");
    setNewTaxId("");
    setNewNotes("");
    setShowAdd(false);
    router.refresh();
  }

  function handleDownloadTemplate() {
    setMenuOpen(false);
    const csv = "﻿" + CSV_HEADERS.join(",") + "\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "customers_template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    setMessage(null);

    const text = await file.text();
    const rows = parseCSV(text.replace(/^﻿/, ""));
    const dataRows = rows.slice(1); // skip header row
    const parsedRows = dataRows
      .map((r) => ({
        name: (r[0] ?? "").trim(),
        customer_type: parseCustomerType(r[1] ?? ""),
        contact_person: (r[2] ?? "").trim() || null,
        phone: (r[3] ?? "").trim() || null,
        address: (r[4] ?? "").trim() || null,
        tax_id: (r[5] ?? "").trim() || null,
        notes: (r[6] ?? "").trim() || null,
      }))
      .filter((r) => r.name);

    // ชื่อซ้ำกันในไฟล์เดียวกัน — เก็บแถวสุดท้ายไว้
    const byName = new Map(parsedRows.map((r) => [r.name, r]));
    const uniqueRows = Array.from(byName.values());

    if (uniqueRows.length === 0) {
      setImporting(false);
      setMessage({ type: "error", text: "ไม่พบข้อมูลลูกค้าที่นำเข้าได้ในไฟล์" });
      return;
    }

    // รวบรวมชื่อลูกค้าที่มีอยู่แล้วในระบบ ทั้งจาก customers_mf และประวัติการขาย/ประกัน
    // เพื่อเสนอให้ผู้ใช้ map ชื่อในไฟล์เข้ากับลูกค้าเดิม แทนที่จะสร้างซ้ำ
    const supabase = createClient();
    const [fromSales, fromWarranty] = await Promise.all([
      fetchAllRows<{ customer_name: string | null }>((a, b) =>
        supabase.from("stock_out_mf").select("customer_name").not("customer_name", "is", null).order("id").range(a, b)
      ),
      fetchAllRows<{ customer_name: string | null }>((a, b) =>
        supabase
          .from("qr_codes_mf")
          .select("customer_name")
          .eq("status", "registered")
          .not("customer_name", "is", null)
          .order("id")
          .range(a, b)
      ),
    ]);
    const known = new Set<string>();
    customers.forEach((c) => known.add(c.name));
    fromSales.data.forEach((r) => r.customer_name && known.add(r.customer_name));
    fromWarranty.data.forEach((r) => r.customer_name && known.add(r.customer_name));
    const knownNames = Array.from(known).sort((a, b) => a.localeCompare(b, "th"));

    setMappingOptions(knownNames);
    setPendingImport(uniqueRows.map((r) => ({ ...r, matchTarget: findBestMatch(r.name, knownNames) })));
    setImporting(false);
  }

  function updateMatchTarget(index: number, value: string) {
    setPendingImport((prev) => (prev ? prev.map((r, i) => (i === index ? { ...r, matchTarget: value } : r)) : prev));
  }

  async function handleConfirmImport() {
    if (!pendingImport) return;
    setConfirmingImport(true);
    const supabase = createClient();

    const newRows = pendingImport.filter((r) => !r.matchTarget);
    const mergeRows = pendingImport.filter((r) => r.matchTarget);
    const errors: string[] = [];
    let mergedCount = 0;
    let createdCount = 0;

    for (const row of mergeRows) {
      const fields: Record<string, unknown> = {};
      if (row.customer_type) fields.customer_type = row.customer_type;
      if (row.contact_person) fields.contact_person = row.contact_person;
      if (row.phone) fields.phone = row.phone;
      if (row.address) fields.address = row.address;
      if (row.tax_id) fields.tax_id = row.tax_id;
      if (row.notes) fields.notes = row.notes;

      const existing = customers.find((c) => c.name === row.matchTarget);
      const { error } = existing
        ? await supabase.from("customers_mf").update(fields).eq("id", existing.id)
        : await supabase.from("customers_mf").insert({ name: row.matchTarget, customer_type: row.customer_type ?? "juristic", ...fields });

      if (error) errors.push(`${row.name}: ${error.message}`);
      else mergedCount++;
    }

    if (newRows.length > 0) {
      const payload = newRows.map((r) => ({
        name: r.name,
        customer_type: r.customer_type ?? "juristic",
        contact_person: r.contact_person,
        phone: r.phone,
        address: r.address,
        tax_id: r.tax_id,
        notes: r.notes,
      }));
      const { data, error } = await supabase.from("customers_mf").upsert(payload, { onConflict: "name" }).select("id");
      if (error) errors.push(`สร้างใหม่: ${error.message}`);
      else createdCount += data?.length ?? 0;
    }

    setConfirmingImport(false);
    setPendingImport(null);
    setMessage(
      errors.length > 0
        ? { type: "error", text: `นำเข้าไม่สำเร็จบางรายการ: ${errors.join("; ")}` }
        : { type: "success", text: `นำเข้าสำเร็จ — สร้างใหม่ ${createdCount} ราย, รวมเข้าลูกค้าเดิม ${mergedCount} ราย` }
    );
    router.refresh();
  }

  const typeButton = (t: CustomerType) =>
    `h-12 flex-1 rounded-[9px] border text-sm font-semibold md:h-10 ${
      newCustomerType === t ? "border-brand bg-brand text-white" : "border-[#d5dee7] bg-white text-ink"
    }`;

  return (
    <div className="space-y-4">
      <PageHeading
        eyebrow="CUSTOMERS"
        title="ลูกค้า"
        sub="รายชื่อลูกค้า ผู้ติดต่อ และงานที่เกี่ยวข้อง"
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                setShowAdd((v) => !v);
                setAddError("");
                setMessage(null);
              }}
              aria-expanded={showAdd}
              className={`${btnPrimary} h-12 md:h-10 flex-1 md:flex-none`}
            >
              + เพิ่มลูกค้า
            </button>
            <div ref={menuRef} className="relative">
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                disabled={importing || !!pendingImport}
                className={`${btnSecondary} h-12 md:h-10 disabled:opacity-50`}
              >
                {importing ? "กำลังอ่านไฟล์..." : "เพิ่มเติม"}
                <svg aria-hidden className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
                </svg>
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  aria-label="เพิ่มเติม"
                  className="absolute right-0 z-30 mt-1.5 w-60 overflow-hidden rounded-[11px] border border-line bg-white py-1 shadow-lg"
                >
                  <button type="button" role="menuitem" onClick={handleDownloadTemplate} className="block min-h-[48px] w-full px-4 text-left text-sm md:min-h-10 text-ink hover:bg-[#f0f8fc]">
                    ดาวน์โหลดแม่แบบ CSV
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="block min-h-[48px] w-full px-4 text-left text-sm md:min-h-10 text-ink hover:bg-[#f0f8fc]"
                  >
                    นำเข้ารายชื่อจาก CSV
                  </button>
                </div>
              )}
              <input ref={fileInputRef} type="file" accept=".csv" onChange={handleImportFile} className="hidden" aria-label="ไฟล์ CSV รายชื่อลูกค้า" />
            </div>
          </>
        }
      />

      {message && (
        <p
          role={message.type === "error" ? "alert" : "status"}
          className={`rounded-[10px] border px-4 py-3 text-sm ${
            message.type === "success" ? "border-[#bfe5cf] bg-[#e5f6ed] text-[#16683f]" : "border-[#f3c9c5] bg-[#fdebe9] text-[#9b2f29]"
          }`}
        >
          {message.text}
        </p>
      )}

      {/* Import mapping review */}
      {pendingImport && (
        <Panel className="border-[#b9def1]">
          <PanelHead
            title={`ตรวจสอบก่อนนำเข้า (${pendingImport.length} รายชื่อ)`}
            sub="ถ้าชื่อนี้เป็นลูกค้าที่มีอยู่แล้ว (เช่น ชื่อย่อ/ชื่อเต็มต่างกัน) เลือก “ลูกค้าเดิม” เพื่อรวมข้อมูลเข้าไปแทนการสร้างซ้ำ"
          />
          <div className="grid max-h-96 gap-2 overflow-y-auto md:grid-cols-2">
            {pendingImport.map((row, idx) => (
              <div key={idx} className="space-y-1.5 rounded-[11px] border border-line p-3">
                <p className="text-sm font-semibold text-ink">{row.name}</p>
                <select
                  value={row.matchTarget}
                  onChange={(e) => updateMatchTarget(idx, e.target.value)}
                  aria-label={`จับคู่ ${row.name}`}
                  className="h-11 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-sm md:h-10 focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]"
                >
                  <option value="">— สร้างเป็นลูกค้าใหม่ —</option>
                  {mappingOptions.map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
                {row.matchTarget && row.matchTarget !== row.name && (
                  <p className="text-xs text-[#1676a8]">จะรวมข้อมูลเข้ากับลูกค้าเดิม &quot;{row.matchTarget}&quot;</p>
                )}
              </div>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <button type="button" onClick={handleConfirmImport} disabled={confirmingImport} className={`${btnPrimary} h-12 md:h-10 flex-1 disabled:opacity-50 md:flex-none`}>
              {confirmingImport ? "กำลังนำเข้า..." : `ยืนยันนำเข้า (${pendingImport.length})`}
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingImport(null);
              }}
              disabled={confirmingImport}
              className={`${btnSecondary} h-12 md:h-10 disabled:opacity-50`}
            >
              ยกเลิก
            </button>
          </div>
        </Panel>
      )}

      {/* Add form */}
      {showAdd && (
        <Panel className="border-[#b9def1]">
          <PanelHead title="เพิ่มลูกค้าใหม่" sub="ชื่อลูกค้าใช้ซ้ำกันไม่ได้" />
          <form onSubmit={handleAdd} className="grid gap-3 md:grid-cols-2">
            <label className="block md:col-span-2">
              <span className="mb-1 block text-sm font-semibold text-ink">ชื่อลูกค้า / บริษัท *</span>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} required className={input} />
            </label>
            <div className="md:col-span-2">
              <span className="mb-1 block text-sm font-semibold text-ink">ประเภท</span>
              <div className="flex gap-2">
                <button type="button" aria-pressed={newCustomerType === "juristic"} onClick={() => setNewCustomerType("juristic")} className={typeButton("juristic")}>
                  {CUSTOMER_TYPE_LABEL.juristic}
                </button>
                <button type="button" aria-pressed={newCustomerType === "individual"} onClick={() => setNewCustomerType("individual")} className={typeButton("individual")}>
                  {CUSTOMER_TYPE_LABEL.individual}
                </button>
              </div>
            </div>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">ชื่อผู้ติดต่อ</span>
              <input value={newContactPerson} onChange={(e) => setNewContactPerson(e.target.value)} className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">เบอร์ติดต่อ</span>
              <input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} inputMode="tel" className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">เลขประจำตัวผู้เสียภาษี (Tax ID)</span>
              <input value={newTaxId} onChange={(e) => setNewTaxId(e.target.value)} inputMode="numeric" className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">หมายเหตุ</span>
              <input value={newNotes} onChange={(e) => setNewNotes(e.target.value)} className={input} />
            </label>
            <label className="block md:col-span-2">
              <span className="mb-1 block text-sm font-semibold text-ink">ที่อยู่บริษัท</span>
              <textarea value={newAddress} onChange={(e) => setNewAddress(e.target.value)} rows={2} className={`${input} resize-none`} />
            </label>
            {addError && (
              <p role="alert" className="text-sm text-[#9b2f29] md:col-span-2">{addError}</p>
            )}
            <div className="flex gap-2 md:col-span-2 md:justify-end">
              <button type="button" onClick={() => setShowAdd(false)} className={`${btnSecondary} h-12 md:h-10`}>
                ยกเลิก
              </button>
              <button type="submit" disabled={adding} className={`${btnPrimary} h-12 md:h-10 flex-1 disabled:opacity-50 md:flex-none`}>
                {adding ? "กำลังบันทึก..." : "บันทึกลูกค้า"}
              </button>
            </div>
          </form>
        </Panel>
      )}
    </div>
  );
}
