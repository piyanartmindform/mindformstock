"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/Input";
import { OPEN_PROJECT_STATUSES, PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/projects";

type ProjectOption = { id: string; project_code: string; name: string; status: ProjectStatus };

/**
 * Optional link to a Project Master record for forms that still store customer/project as text.
 * Submits two fields:
 *  - project_id   : uuid or "" (no link — legacy behaviour)
 *  - project_name : the project's name as a snapshot when linked, otherwise the free text typed
 * Only projects of the selected customer are offered; the DB trigger rejects mismatches anyway.
 */
export function ProjectField({
  customerName,
  defaultProjectId = "",
  defaultProjectName = "",
  readOnly = false,
}: {
  customerName: string;
  defaultProjectId?: string;
  defaultProjectName?: string;
  readOnly?: boolean;
}) {
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [freeText, setFreeText] = useState(defaultProjectId ? "" : defaultProjectName);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  const customer = customerName.trim();

  useEffect(() => {
    let cancelled = false;
    if (!customer) {
      setProjects([]);
      setLoadedFor("");
      return;
    }
    setLoading(true);
    const t = setTimeout(async () => {
      const supabase = createClient();
      const { data } = await supabase
        .from("projects_mf")
        .select("id, project_code, name, status, customers_mf!inner(name)")
        .eq("customers_mf.name", customer)
        .order("created_at", { ascending: false });
      if (cancelled) return;
      const list = ((data ?? []) as unknown as ProjectOption[]).filter(
        (p) => OPEN_PROJECT_STATUSES.includes(p.status) || p.id === defaultProjectId
      );
      setProjects(list);
      setLoadedFor(customer);
      setLoading(false);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [customer, defaultProjectId]);

  // Customer changed so the chosen project no longer belongs to them: drop the link.
  useEffect(() => {
    if (loadedFor === customer && projectId && !projects.some((p) => p.id === projectId)) {
      setProjectId("");
    }
  }, [projects, projectId, loadedFor, customer]);

  const selected = projects.find((p) => p.id === projectId) ?? null;

  if (readOnly) {
    return (
      <>
        <input type="hidden" name="project_id" value={defaultProjectId} />
        <input type="hidden" name="project_name" value={defaultProjectName} />
      </>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="project_id" className="text-sm font-medium text-gray-700">โปรเจกต์ (ไม่บังคับ)</label>
        <select
          id="project_id"
          name="project_id"
          value={projectId}
          disabled={!customer}
          onChange={(e) => setProjectId(e.target.value)}
          className="h-12 w-full rounded-xl border border-gray-300 bg-white px-4 text-base focus:outline-none focus:ring-2 focus:ring-brand disabled:bg-gray-50 disabled:text-gray-500"
        >
          <option value="">{customer ? "ไม่เชื่อมโปรเจกต์ (บันทึกแบบเดิม)" : "เลือกลูกค้าก่อน"}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.project_code} · {p.name}
              {!OPEN_PROJECT_STATUSES.includes(p.status) ? ` (${PROJECT_STATUS_LABEL[p.status]})` : ""}
            </option>
          ))}
        </select>
        <p className="text-xs text-gray-500">
          {!customer
            ? "แสดงเฉพาะโปรเจกต์ของลูกค้าที่เลือก"
            : loading
              ? "กำลังโหลดโปรเจกต์ของลูกค้านี้…"
              : projects.length === 0
                ? "ลูกค้านี้ยังไม่มีโปรเจกต์ในระบบ — พิมพ์ชื่อโปรเจกต์ด้านล่างได้ตามเดิม"
                : "เลือกโปรเจกต์เพื่อให้รายการนี้ไปแสดงในหน้าโปรเจกต์"}
        </p>
      </div>

      {selected ? (
        // keep the saved snapshot when the link is unchanged, so editing a row never rewrites history
        <input
          type="hidden"
          name="project_name"
          value={selected.id === defaultProjectId && defaultProjectName ? defaultProjectName : selected.name}
        />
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
