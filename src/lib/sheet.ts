// Read spreadsheets in the browser without third-party libraries:
//   XLSX = a ZIP of XML files -> unzip with DecompressionStream("deflate-raw"), read the XML with small regexes
//   CSV  = RFC 4180 (quoted fields, "" escapes, CR/LF), delimiter , ; or tab; UTF-8 (with/without BOM) or Thai
//          Windows-874 as saved by older Excel
// Values come back as text exactly as stored (numbers unformatted); mapping/number parsing is done elsewhere.
// Limits keep a hostile or huge file from freezing the page.

export type Sheet = { name: string; rows: string[][] };

export const MAX_ROWS = 5000;
export const MAX_COLS = 60;
const MAX_ENTRY_BYTES = 60 * 1024 * 1024; // uncompressed size of one XML part

export class SheetError extends Error {}

// ---------- CSV ----------
export function decodeText(bytes: Uint8Array): string {
  let b = bytes;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return new TextDecoder("windows-874").decode(b); // Thai Excel "CSV" without UTF-8
  }
}

export function parseCsv(text: string): string[][] {
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const delim = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (rows.length > MAX_ROWS) throw new SheetError(`ไฟล์มีมากกว่า ${MAX_ROWS} แถว`);
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return trimRows(rows);
}

// ---------- XLSX ----------
type ZipEntry = { name: string; method: number; compSize: number; size: number; offset: number };

function readZipDirectory(buf: Uint8Array): Map<string, ZipEntry> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new SheetError("ไฟล์ Excel เสียหรือไม่ใช่ไฟล์ .xlsx");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new SheetError("ไฟล์ Excel เสียหาย");
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    out.set(name, { name, method, compSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function readZipText(buf: Uint8Array, e: ZipEntry): Promise<string> {
  if (e.size > MAX_ENTRY_BYTES) throw new SheetError("ไฟล์ Excel ใหญ่เกินกว่าจะอ่านได้");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(e.offset, true) !== 0x04034b50) throw new SheetError("ไฟล์ Excel เสียหาย");
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return new TextDecoder().decode(data);
  if (e.method !== 8) throw new SheetError("ไฟล์ Excel ใช้การบีบอัดที่ไม่รองรับ");
  const stream = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_ENTRY_BYTES) {
      await reader.cancel();
      throw new SheetError("ไฟล์ Excel ใหญ่เกินกว่าจะอ่านได้");
    }
    parts.push(value);
  }
  const all = new Uint8Array(total);
  let o = 0;
  for (const part of parts) {
    all.set(part, o);
    o += part.length;
  }
  return new TextDecoder().decode(all);
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITY[e.toLowerCase()],
  );
}
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
// all <t> text inside a fragment (rich text has several runs; phonetic <rPh> runs are skipped)
const textOf = (frag: string) =>
  unescapeXml(
    Array.from(frag.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g), (m) => m[1] ?? "").join(""),
  );

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export async function readXlsx(input: ArrayBuffer | Uint8Array): Promise<Sheet[]> {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  const zip = readZipDirectory(buf);
  const get = async (name: string) => {
    const e = zip.get(name);
    return e ? readZipText(buf, e) : null;
  };
  const workbook = await get("xl/workbook.xml");
  if (!workbook) throw new SheetError("ไม่ใช่ไฟล์ Excel (.xlsx) — ถ้าเป็นไฟล์ .xls รุ่นเก่า ให้บันทึกเป็น .xlsx หรือ CSV ก่อน");
  const rels = (await get("xl/_rels/workbook.xml.rels")) ?? "";
  const target = new Map<string, string>();
  for (const m of Array.from(rels.matchAll(/<Relationship\b[^>]*>/g))) {
    const id = attr(m[0], "Id");
    let t = attr(m[0], "Target");
    if (id && t) {
      t = t.startsWith("/") ? t.slice(1) : `xl/${t}`;
      target.set(id, t);
    }
  }
  const shared: string[] = [];
  const sst = await get("xl/sharedStrings.xml");
  if (sst) for (const m of Array.from(sst.matchAll(/<si>([\s\S]*?)<\/si>/g))) shared.push(textOf(m[1]));

  const sheets: Sheet[] = [];
  for (const m of Array.from(workbook.matchAll(/<sheet\b[^>]*>/g))) {
    const name = unescapeXml(attr(m[0], "name") ?? `Sheet${sheets.length + 1}`);
    const rid = attr(m[0], "r:id");
    const path = (rid && target.get(rid)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const xml = await get(path);
    if (!xml) continue;
    const rows: string[][] = [];
    for (const r of Array.from(xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g))) {
      const rowNo = Number(attr(r[1] ? ` ${r[1]}` : "", "r")) || rows.length + 1;
      if (rowNo > MAX_ROWS) throw new SheetError(`ชีต "${name}" มีมากกว่า ${MAX_ROWS} แถว`);
      const cells: string[] = [];
      for (const c of Array.from((r[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g))) {
        const tag = ` ${c[1]}`;
        const ref = attr(tag, "r");
        const idx = ref ? colIndex(ref) : cells.length;
        if (idx >= MAX_COLS) continue;
        const type = attr(tag, "t");
        const body = c[2] ?? "";
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let value = "";
        if (type === "s") value = v !== undefined ? shared[Number(v)] ?? "" : "";
        else if (type === "inlineStr") value = textOf(body.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? "");
        else if (type === "b") value = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
        else value = v !== undefined ? unescapeXml(v) : "";
        while (cells.length < idx) cells.push("");
        cells[idx] = value;
      }
      while (rows.length < rowNo - 1) rows.push([]);
      rows[rowNo - 1] = cells;
    }
    sheets.push({ name, rows: trimRows(rows) });
  }
  if (!sheets.length) throw new SheetError("ไม่พบชีตในไฟล์ Excel");
  return sheets;
}

// drop trailing empty rows, trim cell whitespace
function trimRows(rows: string[][]): string[][] {
  const out = rows.map((r) => r.map((c) => (c ?? "").replace(/\u00a0/g, " ").trim()));
  while (out.length && out[out.length - 1].every((c) => c === "")) out.pop();
  return out;
}

export async function readSpreadsheet(kind: "xlsx" | "csv", data: ArrayBuffer): Promise<Sheet[]> {
  if (kind === "csv") return [{ name: "CSV", rows: parseCsv(decodeText(new Uint8Array(data))) }];
  return readXlsx(data);
}
