import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

// Shared navigation config for the desktop Sidebar and the mobile BurgerMenu.
// Routes and admin-only flags are unchanged from the previous per-component lists;
// adminOnly only hides the entry point, the pages keep their own role checks.

export type IconName =
  | "home" | "folder" | "users" | "cart" | "box" | "inbox" | "convert" | "truck" | "qr" | "pencil"
  | "tag" | "chart" | "coin" | "settings" | "chevronDown" | "collapse" | "expand" | "logout" | "menu" | "close";

const PATHS: Record<IconName, string[]> = {
  home: ["M2.25 12l8.954-8.955a1.126 1.126 0 011.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25"],
  folder: ["M2.25 12.75V12A2.25 2.25 0 014.5 9.75h15A2.25 2.25 0 0121.75 12v.75m-8.69-6.44l-2.12-2.12a1.5 1.5 0 00-1.061-.44H4.5A2.25 2.25 0 002.25 6v12a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9a2.25 2.25 0 00-2.25-2.25h-5.379a1.5 1.5 0 01-1.06-.44z"],
  users: ["M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z"],
  cart: ["M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 00-3 3h15.75m-12.75-3h11.218c1.121-2.3 2.1-4.684 2.924-7.138a60.114 60.114 0 00-16.536-1.84M7.5 14.25L5.106 5.272M6 20.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm12.75 0a.75.75 0 11-1.5 0 .75.75 0 011.5 0z"],
  box: ["M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z"],
  inbox: ["M9 3.75H6.912a2.25 2.25 0 00-2.15 1.588L2.35 13.177a2.25 2.25 0 00-.1.661V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 00-2.15-1.588H15M2.25 13.5h3.86a2.25 2.25 0 012.012 1.244l.256.512a2.25 2.25 0 002.013 1.244h3.218a2.25 2.25 0 002.013-1.244l.256-.512a2.25 2.25 0 012.013-1.244h3.859M12 3v8.25m0 0l-3-3m3 3l3-3"],
  convert: ["M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5"],
  truck: ["M8.25 18.75a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m3 0h6m-9 0H3.375a1.125 1.125 0 01-1.125-1.125V14.25m17.25 4.5a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m3 0h1.125c.621 0 1.129-.504 1.09-1.124a17.902 17.902 0 00-3.213-9.193 2.056 2.056 0 00-1.58-.86H14.25M16.5 18.75h-2.25m0-11.177v-.958c0-.568-.422-1.048-.987-1.106a48.554 48.554 0 00-10.026 0 1.106 1.106 0 00-.987 1.106v7.635m12-6.677v6.677m0 4.5v-4.5m0 0h-12"],
  qr: [
    "M3.75 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 013.75 9.375v-4.5zM3.75 14.625c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5a1.125 1.125 0 01-1.125-1.125v-4.5zM13.5 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0113.5 9.375v-4.5z",
    "M6.75 6.75h.75v.75h-.75v-.75zM6.75 16.5h.75v.75h-.75v-.75zM16.5 6.75h.75v.75h-.75v-.75zM13.5 13.5h.75v.75h-.75v-.75zM13.5 19.5h.75v.75h-.75v-.75zM19.5 13.5h.75v.75h-.75v-.75zM19.5 19.5h.75v.75h-.75v-.75zM16.5 16.5h.75v.75h-.75v-.75z",
  ],
  pencil: ["M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"],
  tag: [
    "M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z",
    "M6 6h.008v.008H6V6z",
  ],
  chart: ["M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z"],
  coin: ["M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 11-18 0 9 9 0 0118 0z"],
  settings: ["M10.5 6h9.75M10.5 6a1.5 1.5 0 11-3 0m3 0a1.5 1.5 0 10-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-9.75 0h9.75"],
  chevronDown: ["M19.5 8.25l-7.5 7.5-7.5-7.5"],
  collapse: ["M18.75 19.5l-7.5-7.5 7.5-7.5m-6 15L5.25 12l7.5-7.5"],
  expand: ["M5.25 4.5l7.5 7.5-7.5 7.5m6-15l7.5 7.5-7.5 7.5"],
  logout: ["M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9"],
  menu: ["M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"],
  close: ["M6 18L18 6M6 6l12 12"],
};

// One consistent outline icon style (24px grid, 1.5 stroke) for the whole navigation.
export function NavIcon({ name, className = "h-5 w-5" }: { name: IconName; className?: string }) {
  return (
    <svg className={`shrink-0 ${className}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
      {PATHS[name].map((d, i) => (
        <path key={i} strokeLinecap="round" strokeLinejoin="round" d={d} />
      ))}
    </svg>
  );
}

export type NavItem = { href: string; label: string; icon: IconName; adminOnly?: boolean };
export type NavGroup = { id: string; label: string; items: NavItem[] };

export const NAV_HOME: NavItem = { href: "/", label: "หน้าหลัก", icon: "home" };
export const NAV_SETTINGS: NavItem = { href: "/settings", label: "ตั้งค่า", icon: "settings" };

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "sales",
    label: "งานขายและโปรเจกต์",
    items: [
      { href: "/projects", label: "โปรเจกต์", icon: "folder" },
      { href: "/customers", label: "ลูกค้า", icon: "users" },
    ],
  },
  {
    id: "stock",
    label: "สินค้าและสต็อก",
    items: [
      { href: "/products", label: "สินค้า", icon: "box" },
      { href: "/stock-in", label: "รับสินค้าเข้า", icon: "inbox" },
      { href: "/stock-out", label: "ขายออก", icon: "cart" },
      { href: "/conversions", label: "ใบแปลงสภาพ", icon: "convert" },
    ],
  },
  {
    id: "delivery",
    label: "การส่งมอบงาน",
    items: [{ href: "/deliveries", label: "รอบส่ง / ใบส่งงาน", icon: "truck" }],
  },
  {
    id: "warranty",
    label: "QR และการรับประกัน",
    items: [
      { href: "/warranty", label: "QR / ประกัน", icon: "qr" },
      { href: "/warranty/register", label: "ลงทะเบียนประกัน", icon: "pencil" },
      { href: "/warranty/generate", label: "สร้างชุด QR", icon: "tag", adminOnly: true },
    ],
  },
  {
    id: "reports",
    label: "รายงาน",
    items: [
      { href: "/reports", label: "รายงาน", icon: "chart" },
      { href: "/reports/cost", label: "สรุปต้นทุนสินค้า", icon: "coin", adminOnly: true },
    ],
  },
];

// Groups with admin-only items removed for staff; empty groups are dropped.
export function visibleGroups(isAdmin: boolean): NavGroup[] {
  return NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.adminOnly || isAdmin) })).filter(
    (g) => g.items.length > 0
  );
}

// The single menu entry for the current page: the longest href that matches whole path segments,
// so /warranty/register highlights "ลงทะเบียนประกัน", not "QR / ประกัน".
export function activeHref(pathname: string, items: NavItem[]): string | null {
  let best: string | null = null;
  for (const { href } of items) {
    const match = href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(href + "/");
    if (match && (!best || href.length > best.length)) best = href;
  }
  return best;
}

export function allItems(groups: NavGroup[]): NavItem[] {
  return [NAV_HOME, ...groups.flatMap((g) => g.items), NAV_SETTINGS];
}

// Open groups: by default only the group of the current page; the user can open/fold any group.
// Moving to a page in another group resets to that group, so the menu stays short.
export function useOpenGroups(currentGroup: string | undefined) {
  const [open, setOpen] = useState<string[]>(currentGroup ? [currentGroup] : []);
  useEffect(() => setOpen(currentGroup ? [currentGroup] : []), [currentGroup]);
  return {
    isOpen: (id: string) => open.includes(id),
    toggle: (id: string) => setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id])),
  };
}

export function groupOf(groups: NavGroup[], href: string | null): string | undefined {
  return groups.find((g) => g.items.some((i) => i.href === href))?.id;
}

// Sign out and go to the login page: one routine for the desktop Sidebar and the mobile menu.
export function useLogout() {
  const router = useRouter();
  return async function logout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  };
}
