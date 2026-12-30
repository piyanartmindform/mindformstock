"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import type { LineToMove } from "@/lib/purchasing";

// Sends one purchasing command. The same command sent again (a lost connection, a second click) keeps its request id,
// so the database does it once and gives the first answer back.
export function useCommand() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toMove, setToMove] = useState<LineToMove[]>([]);
  const running = useRef(false);
  const last = useRef({ key: "", id: "" });

  async function run<T = { id: string }>(fn: string, args: Record<string, unknown>): Promise<T | null> {
    if (running.current) return null;
    const key = fn + JSON.stringify(args);
    if (last.current.key !== key) last.current = { key, id: crypto.randomUUID() };
    running.current = true;
    setBusy(true);
    setError("");
    const { data, error: e } = await createClient().rpc(fn, { ...args, p_request_id: last.current.id });
    running.current = false;
    setBusy(false);
    if (!e) {
      last.current = { key: "", id: "" };
      setToMove([]);
      return data as T;
    }
    const lines = linesToMove(e.details);
    if (lines.length) setToMove(lines);
    setError(!e.code && /fetch|network/i.test(e.message) ? "เชื่อมต่อไม่สำเร็จ ยังไม่แน่ใจว่าบันทึกแล้วหรือไม่ — กดอีกครั้งได้ ระบบไม่บันทึกซ้ำ" : friendlyDbError(e));
    return null;
  }
  return { run, busy, error, setError, toMove, setToMove };
}

function linesToMove(details: string | null | undefined): LineToMove[] {
  if (!details?.startsWith("[")) return [];
  try {
    const v = JSON.parse(details);
    return Array.isArray(v) && v.every((x) => x?.line_id) ? v : [];
  } catch {
    return [];
  }
}
