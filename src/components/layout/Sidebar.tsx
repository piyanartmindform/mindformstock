"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { NAV_HOME, NAV_SETTINGS, NavIcon, activeHref, allItems, visibleGroups, type NavItem } from "./navConfig";

// "auto": icon rail on tablet (md), full width from lg. "rail"/"full": the user's own choice, remembered.
type Mode = "auto" | "rail" | "full";
const MODE_KEY = "mf-nav-mode";
const COLLAPSED_KEY = "mf-nav-collapsed-groups";

export function Sidebar({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  const groups = useMemo(() => visibleGroups(isAdmin), [isAdmin]);
  const current = activeHref(pathname, allItems(groups));
  const currentGroup = groups.find((g) => g.items.some((i) => i.href === current))?.id;

  const [mode, setMode] = useState<Mode>("auto");
  const [collapsed, setCollapsed] = useState<string[]>([]);

  useEffect(() => {
    const m = localStorage.getItem(MODE_KEY);
    if (m === "rail" || m === "full") setMode(m);
    try {
      const c = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      if (Array.isArray(c)) setCollapsed(c.filter((x) => typeof x === "string"));
    } catch {}
  }, []);

  // The group of the current page always opens, even if the user folded it earlier.
  useEffect(() => {
    if (currentGroup) setCollapsed((c) => (c.includes(currentGroup) ? c.filter((x) => x !== currentGroup) : c));
  }, [currentGroup]);

  function toggleGroup(id: string) {
    setCollapsed((c) => {
      const next = c.includes(id) ? c.filter((x) => x !== id) : [...c, id];
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      return next;
    });
  }

  function toggleMode() {
    const showingRail = mode === "rail" || (mode === "auto" && !window.matchMedia("(min-width: 1024px)").matches);
    const next: Mode = showingRail ? "full" : "rail";
    localStorage.setItem(MODE_KEY, next);
    setMode(next);
  }

  // class sets per mode, so "auto" switches by breakpoint without a flash on load
  const v = {
    auto: { width: "w-[72px] lg:w-60", label: "sr-only lg:not-sr-only", block: "hidden lg:flex", rule: "lg:hidden", folded: "lg:hidden" },
    rail: { width: "w-[72px]", label: "sr-only", block: "hidden", rule: "", folded: "" },
    full: { width: "w-60", label: "", block: "flex", rule: "hidden", folded: "hidden" },
  }[mode];

  const link = (item: NavItem) => {
    const active = item.href === current;
    return (
      <Link
        key={item.href}
        href={item.href}
        title={item.label}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex min-h-[44px] items-center gap-3 rounded-[10px] px-3 text-sm transition-colors",
          active ? "bg-brand-50 font-semibold text-[#1677a9]" : "font-medium text-[#526174] hover:bg-gray-100 hover:text-ink"
        )}
      >
        <NavIcon name={item.icon} className={cn("h-5 w-5", active ? "text-brand" : "text-[#7a8798]")} />
        <span className={cn("truncate", v.label)}>{item.label}</span>
      </Link>
    );
  };

  return (
    <aside
      aria-label="เมนูหลัก"
      className={cn(
        "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-line bg-white transition-[width] duration-200 md:flex",
        v.width
      )}
    >
      <div className="flex h-16 items-center gap-3 border-b border-line px-4">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-brand text-sm font-bold text-white">M</div>
        <span className={cn("truncate font-semibold text-ink", v.label)}>MINDFORM Stock</span>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto overscroll-contain px-3 py-3">
        {link(NAV_HOME)}
        {groups.map((g) => {
          const open = !collapsed.includes(g.id);
          const panelId = `nav-group-${g.id}`;
          return (
            <div key={g.id} className="pt-2">
              <button
                type="button"
                onClick={() => toggleGroup(g.id)}
                aria-expanded={open}
                aria-controls={panelId}
                className={cn(
                  "w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-[#7a8798] hover:text-ink",
                  v.block
                )}
              >
                <span className="truncate">{g.label}</span>
                <NavIcon name="chevronDown" className={cn("h-3.5 w-3.5 transition-transform", !open && "-rotate-90")} />
              </button>
              <div aria-hidden className={cn("mx-3 mb-1 border-t border-line", v.rule)} />
              <div id={panelId} className={cn("space-y-1", !open && v.folded)}>
                {g.items.map(link)}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="space-y-1 border-t border-line px-3 py-3">
        {link(NAV_SETTINGS)}
        <button
          type="button"
          onClick={toggleMode}
          title="ย่อ/ขยายแถบเมนู"
          aria-label={mode === "full" ? "ย่อแถบเมนู" : mode === "rail" ? "ขยายแถบเมนู" : "ย่อ/ขยายแถบเมนู"}
          className="flex min-h-[44px] w-full items-center gap-3 rounded-[10px] px-3 text-sm font-medium text-[#7a8798] hover:bg-gray-100 hover:text-ink"
        >
          <NavIcon
            name={mode === "full" ? "collapse" : "expand"}
            className={cn("h-5 w-5", mode === "auto" && "lg:rotate-180")}
          />
          <span aria-hidden className={v.label}>ย่อแถบเมนู</span>
        </button>
      </div>
    </aside>
  );
}
