"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { createPortal } from "react-dom";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import {
  NAV_HOME,
  NAV_SETTINGS,
  NavIcon,
  activeHref,
  allItems,
  groupOf,
  useOpenGroups,
  visibleGroups,
  type NavItem,
} from "./navConfig";

// Mobile menu: a full-height drawer with the same groups as the desktop Sidebar.
// It sits above the BottomNav, scrolls on its own, respects the safe areas and closes on navigation.
export function BurgerMenu({ isAdmin }: { isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const closeRef = useRef<HTMLButtonElement>(null);
  const groups = useMemo(() => visibleGroups(isAdmin), [isAdmin]);
  const current = activeHref(pathname, allItems(groups));
  const { isOpen, toggle } = useOpenGroups(groupOf(groups, current));

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function handleLogout() {
    setOpen(false);
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  const link = (item: NavItem) => {
    const active = item.href === current;
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={() => setOpen(false)}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex min-h-[48px] items-center gap-3 rounded-[10px] px-3 text-base",
          active
            ? "bg-brand-50 font-semibold text-[#1677a9]"
            : "text-ink active:bg-gray-100",
        )}
      >
        <NavIcon
          name={item.icon}
          className={cn("h-5 w-5", active ? "text-brand" : "text-[#7a8798]")}
        />
        <span>{item.label}</span>
      </Link>
    );
  };

  return (
    <div className="md:hidden">
      <button
        onClick={() => setOpen(true)}
        className="flex h-11 w-11 items-center justify-center rounded-xl text-gray-600 hover:bg-gray-100 active:bg-gray-200"
        aria-label="เปิดเมนู"
        aria-expanded={open}
        aria-controls="mobile-menu"
      >
        <NavIcon name="menu" className="h-6 w-6" />
      </button>

      {/* rendered into <body>: the sticky top bar's z-index would otherwise keep the drawer under the BottomNav */}
      {open &&
        createPortal(
          <div className="fixed inset-0 z-[60] print:hidden">
            <div
              aria-hidden
              className="absolute inset-0 bg-[#172436]/40"
              onClick={() => setOpen(false)}
            />
            <div
              id="mobile-menu"
              role="dialog"
              aria-modal="true"
              aria-label="เมนู"
              className="absolute inset-y-0 right-0 flex w-[min(20rem,86vw)] flex-col bg-white shadow-xl"
              style={{
                paddingTop: "env(safe-area-inset-top)",
                paddingRight: "env(safe-area-inset-right)",
              }}
            >
              <div className="flex h-14 shrink-0 items-center justify-between border-b border-line pl-4 pr-2">
                <span className="font-semibold text-ink">เมนู</span>
                <button
                  ref={closeRef}
                  onClick={() => setOpen(false)}
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-gray-600 active:bg-gray-200"
                  aria-label="ปิดเมนู"
                >
                  <NavIcon name="close" className="h-6 w-6" />
                </button>
              </div>

              <nav className="flex-1 overflow-y-auto overscroll-contain px-3 py-3">
                {link(NAV_HOME)}
                {groups.map((g) => {
                  const groupOpen = isOpen(g.id);
                  return (
                    <div key={g.id} className="pt-1">
                      <button
                        type="button"
                        onClick={() => toggle(g.id)}
                        aria-expanded={groupOpen}
                        aria-controls={`m-nav-group-${g.id}`}
                        className="flex min-h-[48px] w-full items-center justify-between rounded-[10px] px-3 text-left text-sm font-semibold text-[#56657a] active:bg-gray-100"
                      >
                        <span>{g.label}</span>
                        <NavIcon name="chevronDown" className={cn("h-4 w-4 transition-transform", !groupOpen && "-rotate-90")} />
                      </button>
                      <div id={`m-nav-group-${g.id}`} hidden={!groupOpen} className="space-y-0.5 pb-1">
                        {g.items.map(link)}
                      </div>
                    </div>
                  );
                })}
                <div className="mt-3 border-t border-line pt-3">
                  {link(NAV_SETTINGS)}
                </div>
              </nav>

              <div
                className="shrink-0 border-t border-line px-3 pt-2"
                style={{
                  paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom))",
                }}
              >
                <button
                  onClick={handleLogout}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-[10px] px-3 text-left text-base text-red-600 active:bg-red-50"
                >
                  <NavIcon name="logout" className="h-5 w-5" />
                  <span>ออกจากระบบ</span>
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
