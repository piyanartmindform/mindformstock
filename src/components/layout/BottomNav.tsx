"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { NavIcon, type IconName } from "./navConfig";

// Quick shortcuts (unchanged routes); icons come from the shared navigation set.
const navItems: { href: string; label: string; icon: IconName }[] = [
  { href: "/", label: "หน้าหลัก", icon: "home" },
  { href: "/stock-in/new", label: "รับเข้า", icon: "inbox" },
  { href: "/stock-out/new", label: "ขายออก", icon: "cart" },
  { href: "/warranty", label: "QR/ประกัน", icon: "qr" },
  { href: "/products", label: "สินค้า", icon: "box" },
];

export function BottomNav() {
  const pathname = usePathname();

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-50 bg-white border-t border-gray-200 safe-bottom md:hidden print:hidden">
      <div className="flex items-stretch">
        {navItems.map((item) => {
          const isActive = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "flex flex-1 flex-col items-center justify-center gap-0.5 py-2 min-h-[56px]",
                "text-xs transition-colors",
                isActive ? "text-brand" : "text-gray-500"
              )}
            >
              <NavIcon name={item.icon} className="h-6 w-6" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
