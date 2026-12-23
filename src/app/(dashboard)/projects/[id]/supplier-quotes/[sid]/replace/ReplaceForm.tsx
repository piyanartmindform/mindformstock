"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { friendlyDbError } from "@/lib/projects";
import { formatBaht, formatQty } from "@/lib/quotations";
import { formatMoney } from "@/lib/supplierQuotes";
import { suggestLineMatches, supplierNet, type Costing, type ProjectCost } from "@/lib/costing";
import { Panel, PanelHead, btnPrimary, btnSecondary } from "../../../../ui";

export type NewItem = { id: string; item_code: string | null; group_name: string | null; description: string; quantity: number; unit: string | null; unit_price: number; net: number };

const control =
  "h-12 w-full rounded-[9px] border border-[#d5dee7] bg-white px-3 text-base text-ink md:h-10 md:px-2.5 md:text-sm focus:outline-none focus:ring-[3px] focus:ring-[#9dd8f4]";
const label = "text-[13px] font-semibold text-ink md:text-xs";
const KEEP = "keep"; // no such line in the new price: the cost stays on the old one
const first = (s: string) => s.split("\n")[0];

// Pairs are suggested from code / description; nothing is saved until the admin ticks that they were checked. The amounts
// are a preview: the database computes them again and refuses the whole step if a cost changed meanwhile.
export function ReplaceForm({ projectId, quoteId, currency, costing, costs, items }: { projectId: string; quoteId: string; currency: string; costing: Costing; costs: ProjectCost[]; items: NewItem[] }) {
  const router = useRouter();
  const [match, setMatch] = useState<Record<string, string>>(() => {
    const s = suggestLineMatches(
      costs.map((c) => ({ item_code: c.supplier_item_code ?? "", description: c.description })),
      items.map((i) => ({ line_id: i.id, item_code: i.item_code, description: i.description }))
    );
    return Object.fromEntries(costs.map((c, i) => [c.id, s[i]]));
  });
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(costs.map((c) => [c.id, String(c.quantity)])));
  const [fx, setFx] = useState({ rate: "", date: "" });
  const [confirmed, setConfirmed] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const needsFx = currency !== "THB" && costs.some((c) => c.currency !== currency && match[c.id] !== KEEP);
  const basis = JSON.stringify([match, qty, fx]);
  const isConfirmed = confirmed === basis;
  const itemOf = (c: ProjectCost) => items.find((i) => i.id === match[c.id]);
  const amountOf = (c: ProjectCost): bigint | null => {
    if (match[c.id] === KEEP) return BigInt(Math.round(c.amount_thb * 100));
    const i = itemOf(c);
    return i ? supplierNet(i.net, qty[c.id], i.quantity, c.currency === currency ? String(c.fx_rate) : fx.rate, currency) : null;
  };
  const counted = costs.filter((c) => c.counted);
  const change = counted.every((c) => amountOf(c) !== null) ? counted.reduce((s, c) => s + Number(amountOf(c)!) - Math.round(c.amount_thb * 100), 0) / 100 : null;
  const unused = items.filter((i) => !Object.values(match).includes(i.id));

  function validate(): string {
    for (const c of costs) {
      const i = itemOf(c);
      if (!match[c.id]) return `เลือกรายการในฉบับใหม่ให้ “${first(c.description)}” หรือเลือกว่าไม่มีในฉบับใหม่`;
      if (i && costs.some((o) => o.id !== c.id && match[o.id] === i.id)) return `“${first(i.description)}” ถูกเลือกให้ต้นทุนมากกว่าหนึ่งรายการ`;
    }
    if (needsFx && !(Number(fx.rate) > 0)) return `กรุณากรอกอัตราแลกเปลี่ยน ${currency} เป็นบาท`;
    if (needsFx && !fx.date) return `กรุณาเลือกวันที่ของอัตราแลกเปลี่ยน ${currency}`;
    const bad = costs.find((c) => amountOf(c) === null);
    if (bad) return `${first(bad.description)}: จำนวนต้องมากกว่า 0 และไม่เกิน ${formatQty(itemOf(bad)!.quantity)}`;
    if (!isConfirmed) return "ตรวจการจับคู่ แล้วติ๊กยืนยันก่อนแทนที่";
    return "";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const problem = validate();
    setError(problem);
    if (problem) return;
    setBusy(true);
    const { error: e2 } = await createClient().rpc("replace_supplier_quote", {
      p_id: quoteId,
      p_cost_revision: costing.cost_revision,
      p_pairs: costs.map((c) => ({ cost_id: c.id, item_id: match[c.id] === KEEP ? null : match[c.id], quantity: qty[c.id].replace(/,/g, "").trim() })),
      p_fx_rate: needsFx ? fx.rate.replace(/,/g, "").trim() : null,
      p_fx_date: needsFx ? fx.date : null,
    });
    if (e2) {
      setBusy(false);
      return setError(friendlyDbError(e2));
    }
    router.push(`/projects/${projectId}/supplier-quotes/${quoteId}?replaced=1`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} onChange={() => setError("")} className="space-y-4" noValidate>
      <Panel>
        <PanelHead title={`ต้นทุนที่ใช้ราคาเดิม ${costs.length} รายการ`} sub="ระบบเสนอคู่จากรหัสและรายละเอียด ตรวจและแก้ได้ · จำนวนไม่ถูกปรับให้เอง" />
        {costs.length === 0 && <p className="text-sm text-muted">ยังไม่มีต้นทุนใช้ราคาเดิม แทนที่ได้เลย</p>}
        <ul className="space-y-3">
          {costs.map((c) => {
            const i = itemOf(c);
            const now = amountOf(c);
            const diff = now === null ? null : (Number(now) - Math.round(c.amount_thb * 100)) / 100;
            return (
              <li key={c.id} className="grid gap-3 rounded-[11px] border border-line p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_110px_150px] md:items-start md:gap-4" data-testid="replace-row">
                <div className="min-w-0 text-sm">
                  <p className="font-semibold text-ink">{first(c.description)}</p>
                  <p className="text-xs text-muted">
                    {[c.supplier_item_code, c.supplier_group].filter(Boolean).join(" · ")}{(c.supplier_item_code || c.supplier_group) && " · "}
                    ใช้ {formatQty(c.quantity)} จาก {formatQty(c.supplier_quantity ?? 0)} {c.unit ?? ""} × {formatMoney(c.unit_cost, c.currency)}
                  </p>
                  {!c.counted && <p className="text-xs text-[#8f5c05]">ทางเลือกที่ไม่ได้ใช้ในชุดเทียบราคา</p>}
                </div>
                <div className="min-w-0">
                  <label htmlFor={`m-${c.id}`} className={label}>ในฉบับใหม่</label>
                  <select id={`m-${c.id}`} aria-label={`ฉบับใหม่ของ ${first(c.description)}`} value={match[c.id]} onChange={(e) => setMatch((m) => ({ ...m, [c.id]: e.target.value }))} className={`${control} mt-1`}>
                    <option value="">— เลือก —</option>
                    {items.map((x) => <option key={x.id} value={x.id}>{[x.item_code || x.group_name, first(x.description)].filter(Boolean).join(" · ").slice(0, 80)} · {formatQty(x.quantity)} {x.unit ?? ""} × {formatMoney(x.unit_price, currency)}</option>)}
                    <option value={KEEP}>ไม่มีในฉบับใหม่ (คงราคาเดิมไว้)</option>
                  </select>
                  {i && i.quantity !== c.supplier_quantity && <p className="mt-1 text-xs font-semibold text-[#8f5c05]">จำนวนในใบเปลี่ยน {formatQty(c.supplier_quantity ?? 0)} → {formatQty(i.quantity)} ตรวจจำนวนที่ใช้</p>}
                  {match[c.id] === KEEP && <p className="mt-1 text-xs text-[#8f5c05]">จะแสดงเตือนให้ตรวจที่แท็บต้นทุน</p>}
                </div>
                <div>
                  <label htmlFor={`q-${c.id}`} className={label}>จำนวนที่ใช้</label>
                  <input id={`q-${c.id}`} aria-label={`จำนวนที่ใช้ของ ${first(c.description)}`} inputMode="decimal" disabled={match[c.id] === KEEP} value={qty[c.id]} onChange={(e) => setQty((q) => ({ ...q, [c.id]: e.target.value }))} className={`${control} mt-1 text-right disabled:bg-[#f7f9fb] disabled:text-muted`} />
                </div>
                <dl className="text-sm tabular-nums md:text-right">
                  <div className="flex justify-between gap-2 md:block"><dt className="text-xs text-muted">เดิม {formatBaht(c.amount_thb)}</dt><dd className="font-semibold text-ink">{now === null ? "—" : formatBaht(Number(now) / 100)}</dd></div>
                  {diff !== null && diff !== 0 && <dd className={`text-xs ${diff > 0 ? "text-[#b2433d]" : "text-[#137a52]"}`}>{diff > 0 ? "เพิ่ม" : "ลด"} {formatBaht(Math.abs(diff))}</dd>}
                </dl>
              </li>
            );
          })}
        </ul>
        {needsFx && (
          <div className="mt-4 grid max-w-md grid-cols-2 gap-3">
            <div><label htmlFor="fx-rate" className={label}>1 {currency} = กี่บาท *</label><input id="fx-rate" inputMode="decimal" value={fx.rate} onChange={(e) => setFx((f) => ({ ...f, rate: e.target.value }))} className={`${control} mt-1`} /></div>
            <div><label htmlFor="fx-date" className={label}>อัตราของวันที่ *</label><input id="fx-date" type="date" value={fx.date} onChange={(e) => setFx((f) => ({ ...f, date: e.target.value }))} className={`${control} mt-1`} /></div>
          </div>
        )}
        {!needsFx && currency !== "THB" && costs.length > 0 && <p className="mt-3 text-xs text-muted">ใช้อัตราแลกเปลี่ยนเดิมของแต่ละต้นทุน แก้ได้ภายหลังที่ต้นทุนนั้น</p>}
        {costs.length > 0 && unused.length > 0 && (
          <p className="mt-3 text-sm text-[#3b4a5c]" data-testid="unused">ในฉบับใหม่ที่ยังไม่ได้ใช้: {unused.map((x) => first(x.description)).join(", ")} <span className="text-muted">— เพิ่มเป็นต้นทุนได้หลังแทนที่</span></p>
        )}
      </Panel>

      <Panel>
        <dl className="space-y-1.5 text-sm" data-testid="replace-summary">
          <div className="flex justify-between gap-4"><dt className="text-muted">ต้นทุนรวมของโปรเจกต์</dt><dd className="tabular-nums text-ink">{formatBaht(costing.total_cost)} → <strong>{change === null ? "—" : formatBaht(Math.round((costing.total_cost + change) * 100) / 100)}</strong></dd></div>
          {costing.profit !== null && <div className="flex justify-between gap-4"><dt className="text-muted">กำไรประมาณการ</dt><dd className="tabular-nums text-ink">{formatBaht(costing.profit)} → <strong>{change === null ? "—" : formatBaht(Math.round((costing.profit - change) * 100) / 100)}</strong></dd></div>}
        </dl>
        <label className="mt-3 flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
          <input type="checkbox" checked={isConfirmed} onChange={(e) => setConfirmed(e.target.checked ? basis : "")} className="h-5 w-5 shrink-0 accent-[#2B9ED4]" />
          ตรวจรายการและยอดของฉบับใหม่กับเอกสาร และตรวจการจับคู่แล้ว
        </label>
        <p className="text-xs text-muted">ฉบับเดิมเก็บไว้เป็นประวัติ ใช้เพิ่มต้นทุนไม่ได้อีก · รายการขายที่เกี่ยวข้องต้องยืนยันว่าต้นทุนครบใหม่</p>
      </Panel>
      {error && <p role="alert" className="rounded-[10px] border border-[#f3c9c5] bg-[#fdebe9] px-4 py-3 text-sm text-[#9b2f29]">{error}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Link href={`/projects/${projectId}/supplier-quotes/${quoteId}`} className={btnSecondary}>ยังไม่แทนที่</Link>
        <button type="submit" disabled={busy} aria-busy={busy} className={btnPrimary}>{busy ? "กำลังบันทึก…" : "แทนที่ราคาเดิม"}</button>
      </div>
    </form>
  );
}
