"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import {
  NAV_HOME,
  NAV_SETTINGS,
  NavIcon,
  activeHref,
  allItems,
  groupOf,
  useLogout,
  useOpenGroups,
  visibleGroups,
  type NavItem,
} from "./navConfig";

// "full" (default) or "rail": a narrow bar that keeps a short label under every icon,
// so it works on touch screens where there is no hover tooltip. The choice is remembered.
type Mode = "full" | "rail";
const MODE_KEY = "mf-nav-mode";

export function Sidebar({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  const groups = useMemo(() => visibleGroups(isAdmin), [isAdmin]);
  const current = activeHref(pathname, allItems(groups));
  const { isOpen, toggle } = useOpenGroups(groupOf(groups, current));
  const [mode, setMode] = useState<Mode>("full");
  const rail = mode === "rail";
  const logout = useLogout();

  useEffect(() => {
    if (localStorage.getItem(MODE_KEY) === "rail") setMode("rail");
  }, []);

  function toggleMode() {
    const next: Mode = rail ? "full" : "rail";
    localStorage.setItem(MODE_KEY, next);
    setMode(next);
  }

  const link = (item: NavItem) => {
    const active = item.href === current;
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex rounded-[10px] transition-colors",
          rail
            ? "min-h-[56px] flex-col items-center justify-center gap-1 px-1 py-1.5 text-center text-[11px] leading-tight"
            : "min-h-[44px] items-center gap-3 px-3 text-sm",
          active ? "bg-brand-50 font-semibold text-[#1677a9]" : "font-medium text-[#526174] hover:bg-gray-100 hover:text-ink"
        )}
      >
        <NavIcon name={item.icon} className={cn("h-5 w-5", active ? "text-brand" : "text-[#7a8798]")} />
        <span className={rail ? "line-clamp-2 break-words" : "truncate"}>{item.label}</span>
      </Link>
    );
  };

  return (
    <aside
      aria-label="เมนูหลัก"
      className={cn(
        "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-line bg-white transition-[width] duration-200 md:flex",
        rail ? "w-[88px]" : "w-60"
      )}
    >
      <div className={cn("flex h-16 items-center gap-3 border-b border-line", rail ? "justify-center" : "px-4")}>
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-brand text-sm font-bold text-white">M</div>
        {!rail && <span className="truncate font-semibold text-ink">MINDFORM Stock</span>}
      </div>

      <nav className={cn("flex-1 space-y-1 overflow-y-auto overscroll-contain py-3", rail ? "px-2" : "px-3")}>
        {link(NAV_HOME)}
        {groups.map((g) => {
          // the rail has no room for group headings, so it lists every entry with a divider per group
          if (rail) {
            return (
              <div key={g.id} className="space-y-1 border-t border-line pt-1">
                {g.items.map(link)}
              </div>
            );
          }
          const open = isOpen(g.id);
          return (
            <div key={g.id} className="pt-1">
              <button
                type="button"
                onClick={() => toggle(g.id)}
                aria-expanded={open}
                aria-controls={`nav-group-${g.id}`}
                className="flex min-h-[40px] w-full items-center justify-between rounded-md px-3 text-left text-xs font-semibold text-[#7a8798] hover:bg-gray-50 hover:text-ink"
              >
                <span className="truncate">{g.label}</span>
                <NavIcon name="chevronDown" className={cn("h-4 w-4 transition-transform", !open && "-rotate-90")} />
              </button>
              <div id={`nav-group-${g.id}`} hidden={!open} className="space-y-1">
                {g.items.map(link)}
              </div>
            </div>
          );
        })}
      </nav>

      <div className={cn("space-y-1 border-t border-line py-3", rail ? "px-2" : "px-3")}>
        {link(NAV_SETTINGS)}
        <button
          type="button"
          onClick={logout}
          className={cn(
            "flex w-full rounded-[10px] font-medium text-red-600 hover:bg-red-50 active:bg-red-50",
            rail ? "min-h-[56px] flex-col items-center justify-center gap-1 px-1 text-center text-[11px] leading-tight" : "min-h-[44px] items-center gap-3 px-3 text-sm"
          )}
        >
          <NavIcon name="logout" className="h-5 w-5" />
          <span className={rail ? "line-clamp-2 break-words" : "truncate"}>ออกจากระบบ</span>
        </button>
        <button
          type="button"
          onClick={toggleMode}
          aria-label={rail ? "ขยายแถบเมนู" : "ย่อแถบเมนู"}
          className={cn(
            "flex w-full rounded-[10px] font-medium text-[#7a8798] hover:bg-gray-100 hover:text-ink",
            rail ? "min-h-[56px] flex-col items-center justify-center gap-1 text-[11px]" : "min-h-[44px] items-center gap-3 px-3 text-sm"
          )}
        >
          <NavIcon name={rail ? "expand" : "collapse"} className="h-5 w-5" />
          <span aria-hidden>{rail ? "ขยาย" : "ย่อแถบเมนู"}</span>
        </button>
      </div>
    </aside>
  );
}
