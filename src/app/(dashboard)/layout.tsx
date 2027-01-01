import { redirect } from "next/navigation";
import { getAuthUser, getCurrentUserRole, isKnownUnauthorized } from "@/lib/auth";
import { Sidebar } from "@/components/layout/Sidebar";
import { BottomNav } from "@/components/layout/BottomNav";
import { BurgerMenu } from "@/components/layout/BurgerMenu";
import { NoAccess } from "@/components/layout/NoAccess";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getAuthUser();

  if (!user) {
    redirect("/login");
  }

  const [role, unauthorized] = await Promise.all([getCurrentUserRole(), isKnownUnauthorized()]);
  if (unauthorized) return <NoAccess email={user.email} />;

  const isAdmin = role === "admin";

  return (
    <div className="flex min-h-screen bg-gray-50">
      <div className="print:hidden"><Sidebar isAdmin={isAdmin} /></div>
      <div className="flex-1 flex flex-col min-w-0 pb-above-nav md:pb-0 print:pb-0">
        {/* Mobile top bar */}
        <div className="md:hidden print:hidden sticky top-0 z-40 bg-white border-b border-gray-100 px-4 pt-[env(safe-area-inset-top)] h-[calc(3.5rem+env(safe-area-inset-top))] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-brand flex items-center justify-center text-white font-bold text-xs">M</div>
            <span className="font-semibold text-gray-900 text-sm">MINDFORM Stock</span>
          </div>
          <BurgerMenu isAdmin={isAdmin} />
        </div>
        {children}
      </div>
      <BottomNav />
    </div>
  );
}
