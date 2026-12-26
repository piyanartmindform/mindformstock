// Shared building blocks for the Projects screens, styled after the approved prototype
// (GPT/mindform-projects-prototype.html): page heading, summary cards, panels and status pills.
import Link from "next/link";
import { cn } from "@/lib/utils";

export type Tone = "success" | "warning" | "danger" | "info" | "gray";

const PILL: Record<Tone, string> = {
  success: "bg-[#e5f6ed] text-[#16835a]",
  warning: "bg-[#fff4d9] text-[#8f5c05]",
  danger: "bg-[#fdebe9] text-[#b2433d]",
  info: "bg-[#e7f4fc] text-[#1f6f99]",
  gray: "bg-[#eef2f6] text-[#56657a]",
};

// Status label with a coloured dot; the text carries the meaning, colour only supports it.
export function StatusPill({ tone = "gray", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-semibold", PILL[tone], className)}>
      <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </span>
  );
}

export function PageHeading({
  eyebrow,
  title,
  titleExtra,
  sub,
  actions,
}: {
  eyebrow: React.ReactNode;
  title: React.ReactNode;
  titleExtra?: React.ReactNode;
  sub?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
      <div className="min-w-0">
        <p className="text-xs tracking-wide text-muted">{eyebrow}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
          <h1 className="break-words text-2xl font-bold tracking-tight text-ink md:text-[27px] md:leading-tight">{title}</h1>
          {titleExtra}
        </div>
        {sub && <div className="mt-1 text-sm text-muted">{sub}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2 md:justify-end">{actions}</div>}
    </div>
  );
}

export function StatCard({
  label,
  value,
  detail,
  accent = false,
}: {
  label: string;
  value: React.ReactNode;
  detail?: React.ReactNode;
  accent?: boolean;
}) {
  // The value is shown in full: it gets smaller only when the card is too narrow for it (about 0.62em a character;
  // Thai marks above and below take no width).
  const chars = typeof value === "string" ? value.replace(/\p{Mn}/gu, "").length : 1;
  return (
    <div className={cn("min-w-0 rounded-[14px] border p-3 sm:px-[18px] sm:py-4", accent ? "border-[#b9def1] bg-[#f2faff]" : "border-line bg-white")}>
      <p className="text-xs font-semibold text-muted sm:text-[13px]">{label}</p>
      <div className="mt-1 [container-type:inline-size]">
        <p
          data-testid="stat-value"
          style={{ "--fit": `${(100 / (chars * 0.62)).toFixed(2)}cqw` } as React.CSSProperties}
          className={cn("truncate text-[length:min(21px,var(--fit))] font-bold tabular-nums tracking-tight sm:text-[length:min(27px,var(--fit))]", accent ? "text-[#137bab]" : "text-ink")}
        >
          {value}
        </p>
      </div>
      {detail && <p className="text-[11px] text-muted sm:text-xs">{detail}</p>}
    </div>
  );
}

export function Panel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cn("min-w-0 rounded-[14px] border border-line bg-white p-4 sm:p-5", className)}>{children}</section>;
}

export function PanelHead({ title, sub, action }: { title: React.ReactNode; sub?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-base font-bold text-ink">{title}</h2>
        {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
      </div>
      {action}
    </div>
  );
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return <div className="px-3 py-9 text-center text-sm text-muted">{children}</div>;
}

// Button-like links in the prototype's style (min 44px tall on touch screens).
export const btnPrimary =
  "inline-flex min-h-[44px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] border border-brand bg-brand px-4 md:min-h-9 md:px-3 text-sm font-semibold text-white hover:bg-[#1676a8] focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#9dd8f4]";
export const btnSecondary =
  "inline-flex min-h-[44px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] border border-line bg-white px-4 md:min-h-9 md:px-3 text-sm font-semibold text-ink hover:bg-[#f1f7fb] focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#9dd8f4]";
export const linkText = "text-sm font-semibold text-[#1676a8] hover:underline";

// Header + rows sharing one grid: stacked on mobile, table-like from md up (single DOM, no duplicate text).
export function RowTable({ cols, head, children }: { cols: string; head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[11px] border border-line">
      <div className={`hidden bg-[#f7f9fb] px-4 py-2.5 text-xs font-semibold text-muted md:grid md:items-center md:gap-4 ${cols}`}>
        {head.map((h, i) => (
          <span key={i}>{h}</span>
        ))}
      </div>
      <ul>{children}</ul>
    </div>
  );
}

export function Row({ cols, href, children }: { cols: string; href: string; children: React.ReactNode }) {
  return (
    <li className="border-t border-line first:border-t-0 md:first:border-t">
      <Link href={href} className={`flex flex-col gap-1 px-4 py-3.5 hover:bg-[#f0f8fc] active:bg-[#e7f4fc] md:grid md:items-center md:gap-4 ${cols}`}>
        {children}
      </Link>
    </li>
  );
}
