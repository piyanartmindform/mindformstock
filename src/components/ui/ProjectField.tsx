"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/Input";
import { OPEN_PROJECT_STATUSES, PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/projects";

type ProjectOption = { id: string; project_code: string; name: string; status: ProjectStatus | null };
type LoadState = "idle" | "loading" | "ready" | "error";

/**
 * Optional link to a Project Master record for forms that still store customer/project as text.
 * Submits two fields:
 *  - project_id   : uuid or "" (no link — legacy behaviour)
 *  - project_name : the project's name as a snapshot when linked, otherwise the free text typed
 *
 * An existing link is never dropped silently: while the list is loading or if loading fails, the
 * current link stays selected and is submitted as is. It is only cleared after a successful load
 * shows the project does not belong to the customer now selected, and the user is told so.
 */
export function ProjectField({
  customerName,
  defaultProjectId = "",
  defaultProjectName = "",
  lockLink = false,
  lockReason,
}: {
  customerName: string;
  defaultProjectId?: string;
  defaultProjectName?: string;
  /** keep project_id as it is (e.g. a stock-out that follows its expected item) */
  lockLink?: boolean;
  lockReason?: string;
}) {
  // The saved link is always an option, so the <select> value is valid before/without a load.
  const savedOption: ProjectOption | null = defaultProjectId
    ? { id: defaultProjectId, project_code: "", name: defaultProjectName || "โปรเจกต์เดิม", status: null }
    : null;

  const [options, setOptions] = useState<ProjectOption[]>(savedOption ? [savedOption] : []);
  const [state, setState] = useState<LoadState>("idle");
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [freeText, setFreeText] = useState(defaultProjectId ? "" : defaultProjectName);
  const [notice, setNotice] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  // latest values for the async loader (avoids side effects inside state updaters)
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const customer = customerName.trim();

  useEffect(() => {
    if (lockLink) return;
    let cancelled = false;
    if (!customer) {
      setState("idle");
      return;
    }
    setState("loading");
    const t = setTimeout(async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("projects_mf")
        .select("id, project_code, name, status, customers_mf!inner(name)")
        .eq("customers_mf.name", customer)
        .order("created_at", { ascending: false });
      if (cancelled) return;
      if (error) {
        setState("error");
        return;
      }
      const list = ((data ?? []) as unknown as ProjectOption[]).filter(
        (p) => (p.status && OPEN_PROJECT_STATUSES.includes(p.status)) || p.id === defaultProjectId
      );
      const current = projectIdRef.current;
      const currentLabel = optionsRef.current.find((o) => o.id === current)?.name ?? "เดิม";
      setOptions(list);
      setState("ready");
      // Only now do we know the current link is not this customer's project.
      if (current && !list.some((p) => p.id === current)) {
        setProjectId("");
        setNotice(`ยกเลิกการเชื่อมโปรเจกต์ "${currentLabel}" เพราะไม่ใช่โปรเจกต์ของลูกค้า "${customer}"`);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [customer, defaultProjectId, lockLink, reloadKey]);

  const retry = useCallback(() => setReloadKey((k) => k + 1), []);

  const selected = options.find((p) => p.id === projectId) ?? null;
  // keep the saved snapshot when the link is unchanged, so editing a row never rewrites history
  const snapshotName = selected
    ? selected.id === defaultProjectId && defaultProjectName
      ? defaultProjectName
      : selected.name
    : "";

  if (lockLink) {
    return (
      <div className="space-y-3">
        <input type="hidden" name="project_id" value={defaultProjectId} />
        {defaultProjectId ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-gray-700 md:text-xs">โปรเจกต์</span>
            <div className="flex min-h-12 items-center rounded-xl border border-gray-200 bg-gray-50 px-4 text-base text-gray-700 md:min-h-10 md:text-sm">
              {defaultProjectName || "โปรเจกต์ที่เชื่อมไว้"}
            </div>
            <input type="hidden" name="project_name" value={defaultProjectName} />
          </div>
        ) : (
          <Input
            label="ชื่อโปรเจค"
            name="project_name"
            value={freeText}
            onChange={(e) => setFreeText(e.target.value)}
            placeholder="ชื่อโครงการ (ถ้ามี)"
          />
        )}
        {lockReason && <p className="-mt-2 text-xs text-gray-500">{lockReason}</p>}
      </div>
    );
  }

  const optionLabel = (p: ProjectOption) =>
    `${p.project_code ? `${p.project_code} · ` : ""}${p.name}${
      p.status && !OPEN_PROJECT_STATUSES.includes(p.status) ? ` (${PROJECT_STATUS_LABEL[p.status]})` : ""
    }`;

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="project_id" className="text-sm font-medium text-gray-700 md:text-xs">โปรเจกต์ (ไม่บังคับ)</label>
        <select
          id="project_id"
          name="project_id"
          value={projectId}
          disabled={!customer && !projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setNotice("");
          }}
          className="h-12 w-full rounded-xl border border-gray-300 bg-white px-4 text-base focus:outline-none focus:ring-2 focus:ring-brand disabled:bg-gray-50 disabled:text-gray-500 md:h-10 md:text-sm"
        >
          <option value="">{customer ? "ไม่เชื่อมโปรเจกต์ (บันทึกแบบเดิม)" : "เลือกลูกค้าก่อน"}</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>{optionLabel(p)}</option>
          ))}
        </select>
        {state === "error" ? (
          <p role="alert" className="text-xs text-red-600">
            โหลดรายการโปรเจกต์ไม่สำเร็จ{projectId ? " — การเชื่อมโปรเจกต์เดิมยังคงอยู่" : ""}{" "}
            <button type="button" onClick={retry} className="font-medium underline">ลองใหม่</button>
          </p>
        ) : (
          <p className="text-xs text-gray-500">
            {!customer
              ? "แสดงเฉพาะโปรเจกต์ของลูกค้าที่เลือก"
              : state === "loading"
                ? "กำลังโหลดโปรเจกต์ของลูกค้านี้…"
                : options.length === 0
                  ? "ลูกค้านี้ยังไม่มีโปรเจกต์ในระบบ — พิมพ์ชื่อโปรเจกต์ด้านล่างได้ตามเดิม"
                  : "เลือกโปรเจกต์เพื่อให้รายการนี้ไปแสดงในหน้าโปรเจกต์"}
          </p>
        )}
        {notice && <p role="status" className="text-xs text-amber-700">{notice}</p>}
      </div>

      {selected ? (
        <input type="hidden" name="project_name" value={snapshotName} />
      ) : (
        <Input
          label="ชื่อโปรเจค"
          name="project_name"
          value={freeText}
          onChange={(e) => setFreeText(e.target.value)}
          placeholder="ชื่อโครงการ (ถ้ามี)"
        />
      )}
    </div>
  );
}
