import { Suspense } from "react";
import { Activity, CreditCard, LayoutDashboard, LogOut, ReceiptText, ScrollText, Server, Store } from "lucide-react";
import { Logo } from "@/components/brand";
import { MobileDrawer } from "@/components/shell/mobile-drawer";
import { SidebarNav } from "@/components/shell/sidebar-nav";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { requirePlatformUser } from "@/lib/auth/platform";
import type { NavSection } from "@/lib/navigation/tenant-nav";
import { platformSignOut } from "../auth-actions";
import { ThemeToggle } from "@/components/theme-toggle";

const SECTIONS: NavSection[] = [
  { title: "Businesses", items: [
    { href: "/platform", label: "Overview", icon: LayoutDashboard, exact: true },
    { href: "/platform/tenants", label: "Tenants", icon: Store },
  ] },
  { title: "Revenue", items: [
    { href: "/platform/plans", label: "Plans", icon: CreditCard },
    { href: "/platform/billing", label: "Billing", icon: ReceiptText },
  ] },
  { title: "Operations", items: [
    { href: "/platform/infrastructure", label: "Infrastructure", icon: Server },
    { href: "/platform/audit", label: "Audit log", icon: ScrollText },
  ] },
];

function Brand() {
  return (
    <div className="px-3">
      <Logo href="/platform" inverted />
      <p className="mt-1 text-xs text-brand-200/70">Platform console</p>
    </div>
  );
}

export default function PlatformConsoleLayout({ children }: LayoutProps<"/platform">) {
  return (
    <div className="flex min-h-screen bg-ink-50">
      <aside className="theme-fixed sticky top-0 hidden h-screen w-64 shrink-0 flex-col bg-brand-900 px-3 py-5 md:flex">
        <Brand />
        <div className="mt-6 flex-1 overflow-y-auto"><SidebarNav sections={SECTIONS} tone="dark" label="Platform" /></div>
        <p className="px-3 pt-4 text-xs text-brand-200/60"><Activity className="mr-1 inline size-3" />Every action here is audited.</p>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-ink-100 bg-surface/90 px-3 backdrop-blur md:justify-end md:px-8">
          <div className="flex items-center gap-2 md:hidden">
            <MobileDrawer label="Platform menu" tone="dark">
              <div className="mb-5"><Brand /></div>
              <SidebarNav sections={SECTIONS} tone="dark" label="Platform" />
            </MobileDrawer>
            <span className="text-sm font-semibold">Platform console</span>
          </div>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <Suspense fallback={<Skeleton className="h-8 w-40" />}><UserMenu /></Suspense>
          </div>
        </header>
        <main className="flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}

async function UserMenu() {
  const user = await requirePlatformUser();
  return (
    <form action={platformSignOut} className="flex items-center gap-3">
      <div className="hidden text-right leading-tight sm:block">
        <p className="text-sm font-medium">{user.fullName ?? user.email}</p>
        <p className="text-xs capitalize text-ink-500">{user.role.replace("_", " ")}</p>
      </div>
      <Button type="submit" variant="ghost" size="icon" aria-label="Sign out" title="Sign out"><LogOut /></Button>
    </form>
  );
}
