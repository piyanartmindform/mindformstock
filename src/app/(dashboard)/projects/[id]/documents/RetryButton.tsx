"use client";

// "ลองอีกครั้ง" for a server page whose data failed to load: re-runs the page's queries without losing the URL.
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export function RetryButton({ className }: { className: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [tried, setTried] = useState(false);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        setTried(true);
        start(() => router.refresh());
      }}
      className={className}
    >
      {pending ? "กำลังโหลดใหม่…" : tried ? "ลองอีกครั้ง" : "โหลดใหม่"}
    </button>
  );
}
