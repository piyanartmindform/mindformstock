// Read spreadsheets in the browser without third-party libraries:
//   XLSX = a ZIP of XML files -> unzip with DecompressionStream("deflate-raw"), read the XML with small regexes
//   CSV  = RFC 4180 (quoted fields, "" escapes, CR/LF), delimiter , ; or tab; UTF-8 (with/without BOM) or Thai
//          Windows-874 as saved by older Excel
// Values come back as text (numeric cells as the 15-digit number Excel shows, without formatting, except that a
// cell formatted as a percentage comes back as Excel shows it: 0.1 -> "10%"); mapping and number parsing are done
// elsewhere.
// Limits keep a hostile or huge file (zip bomb, millions of cells) from freezing the page, phones included:
// the work stops as soon as a limit is passed, and anything left out is reported in `notes`.
import { excelNumberText, expandExponent, type Merge } from "@/lib/importMapping";

// merges: merged cell blocks (0-based, inclusive), used to read two-level table headers
export type Sheet = { name: string; rows: string[][]; notes: string[]; merges?: Merge[] };

export const MAX_ROWS = 2000; // rows with data, per sheet (a quotation is far smaller)
export const MAX_COLS = 60;
export const MAX_CELL_CHARS = 1000;
export const MAX_SHEETS = 20;
export const MAX_SHARED_STRINGS = 100_000;
export const MAX_PART_BYTES = 16 * 1024 * 1024; // uncompressed size of one XML part
export const MAX_TOTAL_BYTES = 40 * 1024 * 1024; // uncompressed bytes read from one file, all parts together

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

export function parseCsv(text: string, notes: string[] = []): string[][] {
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
      if (rows.length > MAX_ROWS && rows[rows.length - 1].some((c) => c.trim() !== ""))
        throw new SheetError(`ไฟล์มีข้อมูลมากกว่า ${MAX_ROWS} แถว — แยกไฟล์ให้เล็กลงก่อนนำเข้า`);
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return limitCells(trimRows(rows), notes);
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

const TOO_BIG = "ไฟล์ Excel มีข้อมูลมากเกินกว่าจะอ่านบนหน้าเว็บได้ — ลบชีตหรือแถวที่ไม่ใช้ หรือบันทึกเป็น CSV เฉพาะตารางรายการ";

// budget = bytes still allowed for this file (shared by all parts), checked while inflating
async function readZipText(buf: Uint8Array, e: ZipEntry, budget: { left: number }): Promise<string> {
  const cap = Math.min(MAX_PART_BYTES, budget.left);
  if (e.size > cap) throw new SheetError(TOO_BIG);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(e.offset, true) !== 0x04034b50) throw new SheetError("ไฟล์ Excel เสียหาย");
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = buf.subarray(start, start + e.compSize);
  if (e.method === 0) {
    if (data.length > cap) throw new SheetError(TOO_BIG);
    budget.left -= data.length;
    return new TextDecoder().decode(data);
  }
  if (e.method !== 8) throw new SheetError("ไฟล์ Excel ใช้การบีบอัดที่ไม่รองรับ");
  const stream = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      // the size in the zip header can lie (zip bomb): stop inflating as soon as the real size passes the cap
      await reader.cancel();
      throw new SheetError(TOO_BIG);
    }
    parts.push(value);
  }
  const all = new Uint8Array(total);
  let o = 0;
  for (const part of parts) {
    all.set(part, o);
    o += part.length;
  }
  budget.left -= total;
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

// one match at a time (a lazy matchAll): a limit that throws stops it without building the full list of matches
function forEachMatch(text: string, re: RegExp, fn: (m: RegExpExecArray) => void): void {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === "") re.lastIndex++;
    fn(m);
  }
}

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Some writers (e.g. the OpenXML SDK) prefix every element: <x:sheet>, <x:row>, <x:c>. Drop element prefixes so the
// same patterns read both; attribute names such as r:id are left as they are.
const unprefix = (xml: string) => xml.replace(/<(\/?)[A-Za-z_][\w.-]*:(?=[A-Za-z_])/g, "<$1");

// cell styles (index into <cellXfs>) whose number format is a percentage: built-in 9 "0%" / 10 "0.00%", or a custom
// format with % outside quotes and escapes
function percentStyles(styles: string): Set<number> {
  const custom = new Set<number>();
  forEachMatch(styles, /<numFmt\b[^>]*>/g, (m) => {
    const id = Number(attr(m[0], "numFmtId"));
    const code = unescapeXml(attr(m[0], "formatCode") ?? "").replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
    if (code.includes("%")) custom.add(id);
  });
  const out = new Set<number>();
  const xfs = styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "";
  let i = 0;
  forEachMatch(xfs, /<xf\b[^>]*>/g, (m) => {
    const id = Number(attr(m[0], "numFmtId") ?? 0);
    if (id === 9 || id === 10 || custom.has(id)) out.add(i);
    i++;
  });
  return out;
}
const styleTarget = (rels: string) => {
  const m = Array.from(rels.matchAll(/<Relationship\b[^>]*>/g)).find((r) => /\/styles"/.test(attr(r[0], "Type") ?? "") || /\/styles$/.test(attr(r[0], "Type") ?? ""));
  const t = m ? attr(m[0], "Target") : undefined;
  return t ? (t.startsWith("/") ? t.slice(1) : `xl/${t}`) : "xl/styles.xml";
};
// "0.1" -> "10%", "0.125" -> "12.5%", "-0.05" -> "-5%": the decimal point moved two places on the digits
function percentText(v: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(v)) return v;
  const neg = v.startsWith("-");
  const p = expandExponent(`${neg ? v.slice(1) : v}e2`);
  return p === null ? v : `${neg && p !== "0" ? "-" : ""}${p}%`;
}

export async function readXlsx(input: ArrayBuffer | Uint8Array): Promise<Sheet[]> {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  const zip = readZipDirectory(buf);
  const budget = { left: MAX_TOTAL_BYTES };
  const get = async (name: string) => {
    const e = zip.get(name);
    const text = e ? await readZipText(buf, e, budget) : null;
    return text === null ? null : unprefix(text);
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
  const percentXf = percentStyles((await get(styleTarget(rels))) ?? "");
  const shared: string[] = [];
  const sst = await get("xl/sharedStrings.xml");
  if (sst)
    forEachMatch(sst, /<si>([\s\S]*?)<\/si>/g, (m) => {
      if (shared.length >= MAX_SHARED_STRINGS) throw new SheetError(TOO_BIG);
      shared.push(textOf(m[1]).slice(0, MAX_CELL_CHARS + 1));
    });

  const sheets: Sheet[] = [];
  const sheetTags = Array.from(workbook.matchAll(/<sheet\b[^>]*>/g));
  for (const m of sheetTags.slice(0, MAX_SHEETS)) {
    const name = unescapeXml(attr(m[0], "name") ?? `Sheet${sheets.length + 1}`);
    const rid = attr(m[0], "r:id");
    const path = (rid && target.get(rid)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const xml = await get(path);
    if (!xml) continue;
    const rows: string[][] = [];
    const notes: string[] = [];
    let wideCells = 0;
    let lastRow = 0;
    forEachMatch(xml, /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g, (r) => {
      const rowNo = Number(attr(r[1] ? ` ${r[1]}` : "", "r")) || lastRow + 1;
      lastRow = rowNo;
      const cells: string[] = [];
      forEachMatch(r[2] ?? "", /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (c) => {
        const tag = ` ${c[1]}`;
        const ref = attr(tag, "r");
        const idx = ref ? colIndex(ref) : cells.length;
        if (idx >= MAX_COLS) {
          if (/<v>|<is>/.test(c[2] ?? "")) wideCells++;
          return;
        }
        const type = attr(tag, "t");
        const body = c[2] ?? "";
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let value = "";
        if (type === "s") value = v !== undefined ? shared[Number(v)] ?? "" : "";
        else if (type === "inlineStr") value = textOf(body.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? "");
        else if (type === "b") value = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
        else if (type === "str" || type === "e") value = v !== undefined ? unescapeXml(v) : "";
        else if (v !== undefined) {
          // number (no type or t="n"); a percentage format shows the value × 100 with "%"
          value = excelNumberText(unescapeXml(v));
          if (percentXf.has(Number(attr(tag, "s") ?? -1))) value = percentText(value);
        }
        while (cells.length < idx) cells.push("");
        cells[idx] = value;
      });
      if (!cells.some((c) => c.trim() !== "")) return; // empty or formatting-only row: nothing to keep
      // only rows that hold data count: a formatted empty row far down (r="1048576") must not fail the file
      if (rowNo > MAX_ROWS) throw new SheetError(`ชีต "${name}" มีข้อมูลเกิน ${MAX_ROWS} แถว — แยกไฟล์หรือลบแถวที่ไม่ใช้ก่อนนำเข้า`);
      while (rows.length < rowNo - 1) rows.push([]);
      rows[rowNo - 1] = cells;
    });
    if (wideCells) notes.push(`มีข้อมูลเกินคอลัมน์ ${MAX_COLS} (${wideCells} ช่อง) — ไม่ได้อ่านส่วนนั้น`);
    const merges: Merge[] = [];
    forEachMatch(xml.match(/<mergeCells\b[\s\S]*?<\/mergeCells>/)?.[0] ?? "", /<mergeCell\b[^>]*\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g, (m) => {
      if (merges.length >= 5000) return;
      const r1 = Number(m[2]) - 1;
      const r2 = Number(m[4]) - 1;
      const c1 = colIndex(m[1]);
      const c2 = colIndex(m[3]);
      if (r1 <= r2 && c1 <= c2 && r1 < MAX_ROWS && c1 < MAX_COLS) merges.push({ r1, c1, r2: Math.min(r2, MAX_ROWS), c2: Math.min(c2, MAX_COLS - 1) });
    });
    sheets.push({ name, rows: limitCells(trimRows(rows), notes), notes, merges });
  }
  if (!sheets.length) throw new SheetError("ไม่พบชีตในไฟล์ Excel");
  if (sheetTags.length > MAX_SHEETS) sheets[0].notes.push(`ไฟล์มี ${sheetTags.length} ชีต — อ่านเฉพาะ ${MAX_SHEETS} ชีตแรก`);
  return sheets;
}

// cut very long cells and columns past MAX_COLS (CSV), and say so
function limitCells(rows: string[][], notes: string[]): string[][] {
  let longCells = 0;
  let wide = 0;
  const out = rows.map((r) => {
    if (r.length > MAX_COLS && r.slice(MAX_COLS).some((c) => c !== "")) wide++;
    return r.slice(0, MAX_COLS).map((c) => {
      if (c.length <= MAX_CELL_CHARS) return c;
      longCells++;
      return c.slice(0, MAX_CELL_CHARS);
    });
  });
  if (wide) notes.push(`${wide} แถวมีข้อมูลเกินคอลัมน์ ${MAX_COLS} — ไม่ได้อ่านส่วนนั้น`);
  if (longCells) notes.push(`${longCells} ช่องมีข้อความยาวเกิน ${MAX_CELL_CHARS} ตัวอักษร — ตัดส่วนเกินออก`);
  return out;
}

// drop trailing empty rows, trim cell whitespace
function trimRows(rows: string[][]): string[][] {
  const out = rows.map((r) => r.map((c) => (c ?? "").replace(/\u00a0/g, " ").trim()));
  while (out.length && out[out.length - 1].every((c) => c === "")) out.pop();
  return out;
}

export async function readSpreadsheet(kind: "xlsx" | "csv", data: ArrayBuffer): Promise<Sheet[]> {
  if (kind === "csv") {
    const notes: string[] = [];
    return [{ name: "CSV", rows: parseCsv(decodeText(new Uint8Array(data)), notes), notes }];
  }
  return readXlsx(data);
}
