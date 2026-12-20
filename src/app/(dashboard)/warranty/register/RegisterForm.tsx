"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { CustomerCombobox } from "@/components/ui/CustomerCombobox";
import { ProductPicker } from "@/components/ui/ProductPicker";
import { AlertDialog, type AlertInfo } from "@/components/ui/AlertDialog";
import { formatDate } from "@/lib/utils";

const QrScanner = dynamic(() => import("@/components/ui/QrScanner").then((mod) => mod.QrScanner), { ssr: false });

interface Product {
  id: string;
  name: string;
  model: string | null;
  default_warranty_months: number;
  image_urls?: string[];
  categories_mf?: { name: string; sort_order: number } | null;
}

// what to tell the user when a scanned / typed code cannot be registered; null = code is free to use
function describeExistingCode(code: string, existing: any): AlertInfo | null {
  if (existing?.status === "registered") {
    const product = Array.isArray(existing.products_mf) ? existing.products_mf[0] : existing.products_mf;
    const details = [
      existing.customer_name && `ลูกค้า: ${existing.customer_name}${existing.project_name ? ` · ${existing.project_name}` : ""}`,
      product?.name && `สินค้า: ${product.name}`,
      existing.registered_at && `ลงทะเบียนเมื่อ ${formatDate(existing.registered_at)}`,
    ].filter(Boolean) as string[];
    return { title: "รหัสนี้ลงทะเบียนไปแล้ว", message: `รหัส ${code} ถูกลงทะเบียนไว้แล้ว ไม่สามารถลงซ้ำได้`, details };
  }
  if (existing?.status === "in_stock") {
    return {
      title: "รหัสนี้อยู่ในสต็อก",
      message: `รหัส ${code} เป็นสินค้าที่อยู่ในสต็อกแล้ว กรุณาใช้หน้า "ขายออก" เพื่อสแกนออกแทน จะได้ตัดสต็อกให้ถูกต้อง`,
    };
  }
  if (existing?.status === "sold") {
    return {
      title: "รหัสนี้ใช้ตัดสต็อกไปแล้ว",
      message: `รหัส ${code} เป็นบาร์โค้ดกล่องที่ใช้ตัดสต็อกไปแล้ว กรุณาใช้ QR สติ๊กเกอร์ใหม่สำหรับติดตั้งหน้างานแทน`,
    };
  }
  return null;
}

const CODE_SELECT = "id, status, customer_name, project_name, registered_at, products_mf(name)";

export function RegisterForm({
  products,
  defaultProductId,
  defaultCustomerName,
  defaultProjectName,
  expectedId,
  targetQuantity,
  initialRegistered = 0,
  stockOutBatches = [],
}: {
  products: Product[];
  defaultProductId?: string;
  defaultCustomerName?: string;
  defaultProjectName?: string;
  expectedId?: string;
  targetQuantity?: number;
  initialRegistered?: number;
  stockOutBatches?: { id: string; quantity: number; sold_date: string }[];
}) {
  function batchForIndex(index: number) {
    let offset = index;
    for (const batch of stockOutBatches) {
      if (offset < batch.quantity) return batch;
      offset -= batch.quantity;
    }
    return stockOutBatches[stockOutBatches.length - 1];
  }

  const initialBatch = batchForIndex(initialRegistered);
  const [showScanner, setShowScanner] = useState(false);
  const [code, setCode] = useState("");
  const [selectedProductId, setSelectedProductId] = useState(defaultProductId ?? "");
  const [warrantyYears, setWarrantyYears] = useState(() => {
    const p = products.find((x) => x.id === defaultProductId);
    return p ? p.default_warranty_months / 12 : 0;
  });
  const [purchaseDate, setPurchaseDate] = useState(initialBatch?.sold_date ?? new Date().toISOString().split("T")[0]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [alertInfo, setAlertInfo] = useState<AlertInfo | null>(null);
  const [success, setSuccess] = useState(false);
  const [savedCode, setSavedCode] = useState("");
  const [registeredCount, setRegisteredCount] = useState(initialRegistered);
  const isBatch = Boolean(expectedId && targetQuantity);
  const isComplete = isBatch && registeredCount >= (targetQuantity ?? 0);
  const currentStockOut = batchForIndex(registeredCount);

  // Auto-fill warranty years when product changes
  function handleProductChange(id: string) {
    setSelectedProductId(id);
    const p = products.find((x) => x.id === id);
    if (p) setWarrantyYears(p.default_warranty_months / 12);
  }

  // Calculate expiry date for display
  function calcExpiry(): string {
    if (!warrantyYears || warrantyYears <= 0) return "ไม่มีประกัน";
    const d = new Date(purchaseDate);
    d.setMonth(d.getMonth() + Math.round(warrantyYears * 12));
    return d.toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setLoading(true);

    const supabase = createClient();
    const trimmedCode = code.trim().toUpperCase();

    const fd = new FormData(e.currentTarget);
    const warrantyMonths = Math.round(warrantyYears * 12);
    let warrantyExpiresAt: string | null = null;
    if (warrantyMonths > 0) {
      const d = new Date(purchaseDate);
      d.setMonth(d.getMonth() + warrantyMonths);
      warrantyExpiresAt = d.toISOString();
    }

    // when registering against a stock-out order, take customer / project from the order itself
    // right now: this form stays open between units, so its fields can be stale if the order
    // was renamed meanwhile
    let customerName = fd.get("customer_name") as string;
    let projectName = (fd.get("project_name") as string) || null;
    if (expectedId) {
      const { data: order } = await supabase
        .from("stock_out_expected_mf")
        .select("customer_name, project_name")
        .eq("id", expectedId)
        .maybeSingle();
      if (order) {
        customerName = order.customer_name;
        projectName = order.project_name;
      }
    }

    const payload = {
      status: "registered",
      product_id: selectedProductId || null,
      customer_name: customerName,
      project_name: projectName,
      purchase_date: purchaseDate,
      warranty_months: warrantyMonths,
      warranty_expires_at: warrantyExpiresAt,
      notes: (fd.get("notes") as string) || null,
      registered_at: new Date().toISOString(),
      stock_out_expected_id: expectedId ?? null,
      stock_out_id: currentStockOut?.id ?? null,
    };

    // Check if code already exists
    const { data: existing } = await supabase
      .from("qr_codes_mf")
      .select(CODE_SELECT)
      .eq("code", trimmedCode)
      .maybeSingle();

    const blocked = describeExistingCode(trimmedCode, existing);
    if (blocked) {
      setAlertInfo(blocked);
      setLoading(false);
      return;
    }

    let updateErr: any;
    if (existing) {
      // Code exists (unused) — update it
      const res = await supabase
        .from("qr_codes_mf")
        .update(payload)
        .eq("id", existing.id);
      updateErr = res.error;
    } else {
      // Code not in system — insert new record for external QR codes
      const numMatch = trimmedCode.match(/(\d+)$/);
      const qrNumber = numMatch ? parseInt(numMatch[1], 10) : 0;
      const prefixMatch = trimmedCode.match(/^([A-Z]+)/i);
      const prefix = prefixMatch ? prefixMatch[1].toUpperCase() : "EXT";
      // Use a fixed batch_id to represent manually-registered external codes
      const EXTERNAL_BATCH_ID = "00000000-0000-0000-0000-000000000000";
      const res = await supabase
        .from("qr_codes_mf")
        .insert({ code: trimmedCode, qr_number: qrNumber, prefix, batch_id: EXTERNAL_BATCH_ID, ...payload });
      updateErr = res.error;
    }

    if (updateErr) {
      setError(updateErr.message);
      setLoading(false);
      return;
    }

    setSavedCode(trimmedCode);
    setRegisteredCount((count) => count + 1);
    setSuccess(true);
  }

  async function handleScan(scannedCode: string) {
    setShowScanner(false);
    const scanned = scannedCode.trim().toUpperCase();
    // warn right away, before the user fills in the rest of the form
    const { data: existing } = await createClient()
      .from("qr_codes_mf")
      .select(CODE_SELECT)
      .eq("code", scanned)
      .maybeSingle();
    const blocked = describeExistingCode(scanned, existing);
    if (blocked) {
      setCode("");
      setAlertInfo(blocked);
      return;
    }
    setCode(scanned);
  }

  function resetForm() {
    setSuccess(false);
    setLoading(false);
    setCode("");
    if (!isBatch) {
      setSelectedProductId("");
      setWarrantyYears(0);
      setPurchaseDate(new Date().toISOString().split("T")[0]);
    } else {
      const nextBatch = batchForIndex(registeredCount);
      if (nextBatch) setPurchaseDate(nextBatch.sold_date);
    }
    setError("");
    setSavedCode("");
  }

  if (isComplete && !success) {
    return (
      <div className="text-center py-12">
        <p className="text-5xl mb-4">✅</p>
        <h2 className="text-xl font-bold text-gray-900 mb-2">ลงทะเบียนครบแล้ว</h2>
        <p className="text-gray-500 mb-6">ครบ {registeredCount}/{targetQuantity} ชิ้น</p>
        <a href="/stock-out/expected" className="inline-flex h-12 px-6 items-center bg-green-600 text-white rounded-xl font-medium text-sm md:h-10">
          กลับหน้ารายการ
        </a>
      </div>
    );
  }

  if (success) {
    return (
      <div className="text-center py-12">
        <p className="text-5xl mb-4">✅</p>
        <h2 className="text-xl font-bold text-gray-900 mb-2">ลงทะเบียนสำเร็จ</h2>
        <p className="text-gray-500 mb-6">{savedCode} ถูกผูกกับข้อมูลลูกค้าแล้ว</p>
        {isBatch && (
          <div className="max-w-xs mx-auto mb-6">
            <p className={`text-lg font-bold ${isComplete ? "text-green-600" : "text-brand"}`}>
              ลงทะเบียนแล้ว {registeredCount}/{targetQuantity} ชิ้น
            </p>
            <div className="h-2 rounded-full bg-gray-200 mt-2 overflow-hidden">
              <div
                className={`h-full ${isComplete ? "bg-green-500" : "bg-brand"}`}
                style={{ width: `${Math.min(100, (registeredCount / (targetQuantity ?? 1)) * 100)}%` }}
              />
            </div>
          </div>
        )}
        {isComplete ? (
          <a href="/stock-out/expected" className="inline-flex h-12 px-6 items-center bg-green-600 text-white rounded-xl font-medium text-sm md:h-10">
            ครบแล้ว กลับหน้ารายการ
          </a>
        ) : (
          <button
            onClick={resetForm}
            className="h-12 px-6 bg-brand text-white rounded-xl font-medium text-sm md:h-10"
          >
            {isBatch ? `ลงทะเบียนชิ้นที่ ${registeredCount + 1}` : "ลงทะเบียนรายการถัดไป"}
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      {showScanner && (
        <QrScanner onScan={handleScan} onClose={() => setShowScanner(false)} />
      )}
      <AlertDialog alert={alertInfo} onClose={() => setAlertInfo(null)} />

      <form onSubmit={handleSubmit} className="space-y-4 pb-28">
        {isBatch && (
          <div className="rounded-xl border border-sky-300 bg-sky-50 px-4 py-3">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-medium text-sky-900">ความคืบหน้างานนี้</span>
              <span className="font-bold text-sky-900">{registeredCount}/{targetQuantity} ชิ้น</span>
            </div>
            <div className="h-2 rounded-full bg-sky-100 mt-2 overflow-hidden">
              <div className="h-full bg-brand" style={{ width: `${Math.min(100, (registeredCount / (targetQuantity ?? 1)) * 100)}%` }} />
            </div>
          </div>
        )}
        {/* QR Code */}
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-gray-700 md:text-xs">รหัส QR สติ๊กเกอร์ *</label>
          <div className="flex gap-2">
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              className="flex-1 rounded-xl border border-gray-300 bg-white px-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-brand md:py-2 md:text-sm"
              placeholder="เช่น MF-00001"
              required
            />
            <button
              type="button"
              onClick={() => setShowScanner(true)}
              className="h-[50px] px-3 bg-gray-100 text-gray-700 rounded-xl text-sm font-medium flex items-center gap-1.5 active:bg-gray-200"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 013.75 9.375v-4.5zM3.75 14.625c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5a1.125 1.125 0 01-1.125-1.125v-4.5zM13.5 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0113.5 9.375v-4.5z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 6.75h.75v.75h-.75v-.75zM6.75 16.5h.75v.75h-.75v-.75zM16.5 6.75h.75v.75h-.75v-.75zM13.5 13.5h.75v.75h-.75v-.75zM13.5 19.5h.75v.75h-.75v-.75zM19.5 13.5h.75v.75h-.75v-.75zM19.5 19.5h.75v.75h-.75v-.75zM16.5 16.5h.75v.75h-.75v-.75z" />
              </svg>
              สแกน
            </button>
          </div>
        </div>

        {/* Product */}
        <ProductPicker label="สินค้า" products={products} value={selectedProductId} onChange={handleProductChange} disabled={isBatch} />

        {/* Customer */}
        <CustomerCombobox label="ชื่อลูกค้า" name="customer_name" defaultValue={defaultCustomerName} required readOnly={isBatch} />
        <Input label="ชื่อโปรเจค" name="project_name" defaultValue={defaultProjectName} placeholder="ชื่อโครงการ (ถ้ามี)" readOnly={isBatch} />

        {/* Dates */}
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-gray-700 md:text-xs">วันที่เริ่มรับประกัน *</label>
          <input
            type="date"
            value={purchaseDate}
            onChange={(e) => setPurchaseDate(e.target.value)}
            readOnly={isBatch}
            className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-brand read-only:bg-gray-50 read-only:text-gray-600 md:py-2 md:text-sm"
            required
          />
          {isBatch && <p className="text-xs text-gray-500">อ้างอิงจากวันที่บันทึกขายออกของรอบนี้</p>}
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-gray-700 md:text-xs">ระยะประกัน (ปี)</label>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="0.5"
            value={warrantyYears}
            onChange={(e) => setWarrantyYears(Number(e.target.value))}
            className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-brand md:py-2 md:text-sm"
            placeholder="0 = ไม่มีประกัน"
          />
        </div>

        {/* Expiry preview */}
        <div className="rounded-xl bg-gray-50 border border-gray-200 px-4 py-3 flex items-center justify-between">
          <span className="text-sm text-gray-500">หมดประกัน</span>
          <span className={`text-sm font-semibold ${warrantyYears > 0 ? "text-gray-900" : "text-gray-400"}`}>
            {calcExpiry()}
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-gray-700 md:text-xs">หมายเหตุ</label>
          <textarea
            name="notes"
            rows={2}
            className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-brand md:py-2 md:text-sm"
            placeholder="หมายเหตุ (ถ้ามี)"
          />
        </div>

        {error && <p className="text-sm text-red-500">{error}</p>}

        <div className="fixed bottom-above-nav left-0 right-0 p-4 bg-white border-t border-gray-200 md:relative md:bottom-auto md:left-auto md:right-auto md:bg-transparent md:border-0 md:p-0">
          <Button type="submit" fullWidth loading={loading}>
            ลงทะเบียนประกัน
          </Button>
        </div>
      </form>
    </>
  );
}
