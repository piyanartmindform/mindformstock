"use client";

// "Original document next to the data taken from it", for checking an import line by line.
//  - Desktop / tablet landscape (lg, 1024px+): two columns; the original stays in view (sticky) while the data scrolls.
//  - Phone / tablet portrait: one column with a two-way switch "ข้อมูลที่นำเข้า | เอกสารต้นฉบับ", so neither is squeezed.
// The original is shown from private storage through a short-lived signed link (admin only: the storage policy
// refuses anyone else). It is loaded only when the original pane is actually visible.
import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { DOCS_BUCKET, type DocKind } from "@/lib/documents";
import { OpenDocumentButton } from "./OpenDocumentButton";

// long enough for the browser's PDF viewer to load the file once; the link is never shown or stored
const EMBED_URL_SECONDS = 300;

const tabBtn =
  "flex-1 min-h-[44px] rounded-[8px] px-3 text-sm font-semibold focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#9dd8f4]";
const smallBtn =
  "inline-flex min-h-[40px] items-center justify-center whitespace-nowrap rounded-[9px] border border-[#d5dee7] bg-white px-3 text-sm font-semibold text-ink hover:bg-[#f3f7fa] md:min-h-9";

export type SourceFile = { path: string; fileName: string; kind: DocKind };

export function SourceSplit({ source, dataLabel = "ข้อมูลที่นำเข้า", children }: { source: SourceFile; dataLabel?: string; children: React.ReactNode }) {
  const [view, setView] = useState<"data" | "source">("data");
  const wide = useWide();
  const showSource = wide || view === "source";

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start lg:gap-5" data-testid="source-split">
      <div role="tablist" aria-label="สลับมุมมอง" className="mb-3 flex gap-1 rounded-[10px] border border-line bg-[#f3f6f9] p-1 lg:hidden">
        {(["data", "source"] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            id={`tab-${v}`}
            aria-selected={view === v}
            aria-controls={`pane-${v}`}
            onClick={() => setView(v)}
            className={`${tabBtn} ${view === v ? "bg-white text-[#1676a8] shadow-sm" : "text-muted"}`}
          >
            {v === "data" ? dataLabel : "เอกสารต้นฉบับ"}
          </button>
        ))}
      </div>
      <section
        id="pane-source"
        role="tabpanel"
        aria-labelledby="tab-source"
        aria-label="เอกสารต้นฉบับ"
        className={`${view === "source" ? "block" : "hidden"} lg:sticky lg:top-4 lg:block`}
        data-testid="source-pane"
      >
        <SourceViewer source={source} active={showSource} />
      </section>
      <div id="pane-data" role="tabpanel" aria-labelledby="tab-data" className={`${view === "data" ? "block" : "hidden"} min-w-0 lg:block`}>
        {children}
      </div>
    </div>
  );
}

function useWide() {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

export function SourceViewer({ source, active = true }: { source: SourceFile; active?: boolean }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [fit, setFit] = useState(true);
  const loading = useRef(false);
  const visual = source.kind === "pdf" || source.kind === "image";

  async function load() {
    if (loading.current) return;
    loading.current = true;
    setError("");
    const { data, error } = await createClient().storage.from(DOCS_BUCKET).createSignedUrl(source.path, EMBED_URL_SECONDS);
    loading.current = false;
    if (error || !data) {
      const missing = error ? /not.?found/i.test(error.message) : true; // no error but no link = nothing to sign
      return setError(
        missing
          ? "ไม่พบไฟล์ต้นฉบับในที่เก็บเอกสาร — ข้อมูลที่นำเข้ายังอยู่ครบ แจ้งผู้ดูแลระบบให้ตรวจไฟล์นี้"
          : "แสดงเอกสารต้นฉบับไม่สำเร็จ (การเชื่อมต่อขัดข้อง) — ไฟล์ยังอยู่ในระบบ ลองอีกครั้ง หรือกด “เปิดในแท็บใหม่”",
      );
    }
    setUrl(data.signedUrl);
  }
  useEffect(() => {
    if (active && visual && !url) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, visual]);

  return (
    <div className="overflow-hidden rounded-[12px] border border-line bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <p className="min-w-0 flex-1 truncate text-sm font-semibold text-ink" title={source.fileName}>
          ต้นฉบับ: {source.fileName}
        </p>
        {source.kind === "image" && url && (
          <button type="button" onClick={() => setFit(!fit)} className={smallBtn} aria-pressed={!fit}>
            {fit ? "ขยายเต็มขนาด" : "พอดีกรอบ"}
          </button>
        )}
        <OpenDocumentButton path={source.path} className={smallBtn} label={`เปิด ${source.fileName} ในแท็บใหม่`}>
          เปิดในแท็บใหม่
        </OpenDocumentButton>
      </div>
      <div className="h-[70vh] bg-[#eef2f6] lg:h-[calc(100vh-8rem)]">
        {!visual ? (
          <p className="p-4 text-sm text-muted">
            ไฟล์ตาราง ({source.kind.toUpperCase()}) — แสดงตัวอย่างในหน้านี้ไม่ได้ กด &ldquo;เปิดในแท็บใหม่&rdquo; เพื่อดูไฟล์ต้นฉบับ
          </p>
        ) : error ? (
          <div className="p-4" role="alert" data-testid="source-error">
            <p className="text-sm text-[#8e2f2a]">{error}</p>
            <button type="button" onClick={load} className={`${smallBtn} mt-2`}>ลองอีกครั้ง</button>
          </div>
        ) : !url ? (
          <p className="p-4 text-sm text-muted" aria-live="polite">กำลังโหลดเอกสาร…</p>
        ) : source.kind === "pdf" ? (
          <iframe src={`${url}#view=FitH`} title={`เอกสารต้นฉบับ ${source.fileName}`} className="h-full w-full bg-white" data-testid="source-pdf" />
        ) : (
          <div className="h-full overflow-auto">
            {/* eslint-disable-next-line @next/next/no-img-element -- private signed link, not optimisable */}
            <img
              src={url}
              alt={`เอกสารต้นฉบับ ${source.fileName}`}
              className={fit ? "mx-auto h-full w-full object-contain" : "max-w-none"}
              data-testid="source-image"
            />
          </div>
        )}
      </div>
      {source.kind === "pdf" && (
        <p className="border-t border-line px-3 py-1.5 text-xs text-muted lg:hidden">บนมือถือบางรุ่นจะเห็นเฉพาะหน้าแรก — กด &ldquo;เปิดในแท็บใหม่&rdquo; เพื่อดูครบทุกหน้า</p>
      )}
    </div>
  );
}
