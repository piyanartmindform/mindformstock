"use client";

// Opens a private project document through a signed URL that expires after 60 seconds (admin only: the storage
// policy refuses to sign for anyone else). The tab is opened inside the click so pop-up blockers allow it.
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { DOCS_BUCKET } from "@/lib/documents";

export const SIGNED_URL_SECONDS = 60;

export function OpenDocumentButton({ path, className, children = "เปิดไฟล์", label }: { path: string; className: string; children?: React.ReactNode; label?: string }) {
  const [error, setError] = useState("");
  async function open() {
    setError("");
    const win = window.open("", "_blank");
    const { data, error } = await createClient().storage.from(DOCS_BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS);
    if (error || !data) {
      win?.close();
      setError(`เปิดไฟล์ไม่สำเร็จ: ${error?.message ?? "ไม่พบไฟล์"}`);
      return;
    }
    if (win) win.location.href = data.signedUrl;
    else window.location.href = data.signedUrl;
  }
  return (
    <>
      <button type="button" onClick={open} className={className} aria-label={label}>
        {children}
      </button>
      {error && (
        <span role="alert" className="basis-full text-sm text-[#b2433d]">
          {error}
        </span>
      )}
    </>
  );
}
