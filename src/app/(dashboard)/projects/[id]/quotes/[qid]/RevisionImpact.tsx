import Link from "next/link";
import { formatBaht, formatQty } from "@/lib/quotations";
import { lineName } from "@/lib/costing";
import { Panel, PanelHead, StatusPill, linkText } from "../../../ui";

type Line = {
  line_id: string;
  kind: "same" | "changed" | "added" | "removed";
  item_code: string | null;
  description: string;
  unit: string | null;
  old_quantity: number | null;
  new_quantity: number | null;
  old_total: number | null;
  new_total: number | null;
  cost: number;
  cost_count: number;
};
export type Impact = { preview: boolean; base_doc_no: string; base_revision: number; revenue_before: number | null; revenue_after: number | null; total_cost: number; lines: Line[] };

const KIND = { changed: { label: "แก้ไข", tone: "warning" }, added: { label: "เพิ่มใหม่", tone: "info" }, removed: { label: "ตัดออก", tone: "danger" } } as const;

// What this revision changes, against the revision it replaces: lines, project value, and profit with today's costs.
export function RevisionImpact({ projectId, impact: m }: { projectId: string; impact: Impact }) {
  const changed = m.lines.filter((l) => l.kind !== "same");
  const same = m.lines.length - changed.length;
  const hasCost = m.total_cost > 0;
  const profit = (v: number | null) => (v === null ? "—" : formatBaht((Math.round(v * 100) - Math.round(m.total_cost * 100)) / 100));
  const effect = (l: Line) => {
    if (l.kind === "added") return "ยังไม่มีต้นทุน";
    if (!l.cost_count) return "ไม่มีต้นทุนผูกอยู่";
    return l.kind === "removed" ? `ต้นทุน ${formatBaht(l.cost)} ยังนับรวม จนกว่าจะย้ายหรือนำออก` : `ต้นทุน ${formatBaht(l.cost)} ตามมาเท่าเดิม ต้องทวน`;
  };

  return (
    <Panel>
      <div data-testid="revision-impact">
        <PanelHead
          title={m.preview ? "ถ้ายืนยันฉบับนี้ จะเปลี่ยนอะไร" : "ฉบับนี้เปลี่ยนอะไร"}
          sub={`เทียบกับ ${m.base_doc_no} Rev.${m.base_revision} · คิดจากต้นทุนที่บันทึกไว้ตอนนี้`}
          action={hasCost ? <Link href={`/projects/${projectId}?tab=cost`} className={`${linkText} shrink-0`}>{m.preview ? "ดูต้นทุน" : "ไปทวนต้นทุน"}</Link> : undefined}
        />
        <dl className="grid gap-x-8 gap-y-1.5 text-sm sm:grid-cols-2">
          <Pair label="มูลค่างานของโปรเจกต์" from={m.revenue_before === null ? "—" : formatBaht(m.revenue_before)} to={m.revenue_after === null ? "—" : formatBaht(m.revenue_after)} />
          {hasCost && <Pair label="กำไรประมาณการ" from={profit(m.revenue_before)} to={profit(m.revenue_after)} />}
        </dl>
        {changed.length > 0 ? (
          <ul className="mt-3 divide-y divide-line border-t border-line">
            {changed.map((l) => (
              <li key={l.line_id} className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:gap-4">
                <StatusPill tone={KIND[l.kind as keyof typeof KIND].tone} className="self-start sm:w-20 sm:justify-center sm:self-center">{KIND[l.kind as keyof typeof KIND].label}</StatusPill>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-ink">{lineName(l)}</p>
                  <p className="text-xs text-muted">{difference(l)}</p>
                </div>
                <p className={`text-xs sm:max-w-[45%] sm:text-right ${l.kind !== "added" && !l.cost_count ? "text-muted" : "text-[#8f5c05]"}`}>{effect(l)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-muted">รายการเหมือนเดิมทั้งหมด</p>
        )}
        {changed.length > 0 && same > 0 && <p className="border-t border-line pt-2.5 text-xs text-muted">อีก {same} รายการไม่เปลี่ยน ต้นทุนตามมาครบ</p>}
      </div>
    </Panel>
  );
}

function difference(l: Line): string {
  const qty = (n: number | null) => `${formatQty(n ?? 0)} ${l.unit ?? ""}`.trim();
  if (l.kind === "added") return `${qty(l.new_quantity)} · ${formatBaht(l.new_total)}`;
  if (l.kind === "removed") return `${qty(l.old_quantity)} · ${formatBaht(l.old_total)}`;
  const parts = [];
  if (Number(l.old_quantity) !== Number(l.new_quantity)) parts.push(`จำนวน ${formatQty(l.old_quantity ?? 0)} → ${qty(l.new_quantity)}`);
  if (Number(l.old_total) !== Number(l.new_total)) parts.push(`มูลค่า ${formatBaht(l.old_total)} → ${formatBaht(l.new_total)}`);
  return parts.join(" · ") || "รหัส รายละเอียด หรือหน่วยเปลี่ยน";
}

function Pair({ label, from, to }: { label: string; from: string; to: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular-nums text-ink">{from === to ? <>{to} <span className="text-muted">(เท่าเดิม)</span></> : <>{from} → <strong>{to}</strong></>}</dd>
    </div>
  );
}
