// Project documents (Phase 2B): file rules shared by the upload UI. The database and the storage bucket enforce
// the same rules (supabase/migrations/20261221000000_documents_phase2b.sql); this is for clear, early messages.

export const DOCS_BUCKET = "project-docs";
export const MAX_DOC_BYTES = 20 * 1024 * 1024;

export type DocKind = "pdf" | "xlsx" | "csv" | "json" | "image";
export type DocType = "sales_quote" | "supplier_quote" | "purchase_order" | "supplier_bill" | "other";

type FileRule = { mime: string; kind: DocKind; ext: string };
// by file extension; the mime type we send is ours, not the browser's guess (Windows reports CSV as Excel)
const RULES: Record<string, FileRule> = {
  pdf: { mime: "application/pdf", kind: "pdf", ext: "pdf" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "xlsx", ext: "xlsx" },
  csv: { mime: "text/csv", kind: "csv", ext: "csv" },
  json: { mime: "application/json", kind: "json", ext: "json" },
  jpg: { mime: "image/jpeg", kind: "image", ext: "jpg" },
  jpeg: { mime: "image/jpeg", kind: "image", ext: "jpg" },
  png: { mime: "image/png", kind: "image", ext: "png" },
};
export const ACCEPT_ATTR = ".pdf,.xlsx,.csv,.json,.jpg,.jpeg,.png";
// stored extension for each accepted mime type (the bucket path is <project>/<sha256>.<ext>)
export const EXT_FOR_MIME: Record<string, string> = Object.fromEntries(Object.values(RULES).map((r) => [r.mime, r.ext]));
export const ACCEPT_LABEL = "PDF, Excel (XLSX), CSV, JSON, JPG, PNG · ไม่เกิน 20 MB";

export const DOC_KIND_LABEL: Record<DocKind, string> = {
  pdf: "PDF",
  xlsx: "Excel",
  csv: "CSV",
  json: "JSON",
  image: "รูปภาพ",
};
export const DOC_TYPE_LABEL: Record<DocType, string> = {
  sales_quote: "ใบเสนอราคาขาย",
  supplier_quote: "ใบเสนอราคาจาก Supplier",
  purchase_order: "ใบสั่งซื้อ (PO)",
  supplier_bill: "บิล / ใบกำกับภาษีจาก Supplier",
  other: "เอกสารอื่น",
};
// what the type means, shown where it is chosen (supplier prices are costs: never part of the project's sales value)
export const DOC_TYPE_HINT: Record<DocType, string> = {
  sales_quote: "ราคาที่เราเสนอลูกค้า — นำเข้าเป็นใบเสนอราคาขายได้",
  supplier_quote: "ราคาที่ Supplier เสนอเรา (ต้นทุน) — ไม่นับรวมในมูลค่างานขาย",
  purchase_order: "ใบสั่งซื้อที่ออกนอกระบบ — เลือกใช้ได้ตอนบันทึกใบสั่งซื้อในแท็บจัดซื้อ",
  supplier_bill: "เก็บไว้เป็นหลักฐาน — ยังไม่นับเป็นต้นทุนจริง",
  other: "แบบ รูปหน้างาน หรือเอกสารประกอบ",
};
// papers of our costs: never linked to a sales quotation (the database refuses it too)
export const isCostDoc = (t: DocType) => t === "supplier_quote" || t === "purchase_order" || t === "supplier_bill";
// only prices are imported or read by AI; a purchase order or bill is kept as a file
export const isImportableType = (t: DocType) => t !== "purchase_order" && t !== "supplier_bill";
export const IMPORTABLE: DocKind[] = ["xlsx", "csv"];
// PDF/photo: read into a table first (Phase 2C: mock reader only, real AI after owner approval)
export const AI_READABLE: DocKind[] = ["pdf", "image"];

// first bytes of each binary type (text types are checked when read)
const MAGIC: Partial<Record<DocKind, number[][]>> = {
  pdf: [[0x25, 0x50, 0x44, 0x46]], // %PDF
  xlsx: [[0x50, 0x4b, 0x03, 0x04]], // zip
  image: [
    [0xff, 0xd8, 0xff], // jpeg
    [0x89, 0x50, 0x4e, 0x47], // png
  ],
};

export type CheckedFile = { mime: string; kind: DocKind; ext: string };

// Returns the rule for the file, or a Thai message saying why it can't be uploaded.
export async function checkFile(file: File): Promise<CheckedFile | string> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const rule = RULES[ext];
  if (!rule) return `"${file.name}": ชนิดไฟล์ไม่รองรับ (รับ ${ACCEPT_LABEL})`;
  if (file.size === 0) return `"${file.name}": ไฟล์ว่างเปล่า`;
  if (file.size > MAX_DOC_BYTES) return `"${file.name}": ขนาด ${formatBytes(file.size)} เกิน 20 MB`;
  const magic = MAGIC[rule.kind];
  if (magic) {
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const ok = magic.some((sig) => sig.every((b, i) => head[i] === b));
    if (!ok) return `"${file.name}": เนื้อไฟล์ไม่ตรงกับนามสกุล .${ext} (ไฟล์อาจเสียหรือเปลี่ยนนามสกุลมา)`;
  }
  return rule;
}

export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const storagePath = (projectId: string, sha: string, ext: string) => `${projectId}/${sha}.${ext}`;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
