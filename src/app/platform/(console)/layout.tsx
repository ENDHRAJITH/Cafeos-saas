import Link from "next/link";
import { Suspense } from "react";
import { Activity, CreditCard, LayoutDashboard, LogOut, ReceiptText, ScrollText, Server, Store } from "lucide-react";
import { Logo } from "@/components/brand";
import { NavLink } from "@/components/shell/nav-link";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { requirePlatformUser } from "@/lib/auth/platform";
import { platformSignOut } from "../auth-actions";

export default function PlatformConsoleLayout({ children }: LayoutProps<"/platform">) {
  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-60 shrink-0 flex-col bg-brand-900 px-3 py-5 md:flex">
        <Logo href="/platform" inverted className="px-3" />
        <p className="mt-1 px-3 text-xs text-brand-200/70">Platform console</p>
        <nav className="mt-6 flex flex-col gap-1" aria-label="Platform">
          <NavLink href="/platform" exact><LayoutDashboard />Overview</NavLink>
          <NavLink href="/platform/tenants"><Store />Tenants</NavLink>
          <NavLink href="/platform/plans"><CreditCard />Plans</NavLink>
          <NavLink href="/platform/billing"><ReceiptText />Billing</NavLink>
          <NavLink href="/platform/infrastructure"><Server />Infrastructure</NavLink>
          <NavLink href="/platform/audit"><ScrollText />Audit log</NavLink>
        </nav>
        <div className="mt-auto px-3 text-xs text-brand-200/60"><Activity className="mr-1 inline size-3" />Every action here is audited.</div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-ink-100 bg-white px-4 md:px-8">
          <nav className="flex gap-3 text-sm md:hidden" aria-label="Platform (mobile)">
            <Link href="/platform">Overview</Link><Link href="/platform/tenants">Tenants</Link><Link href="/platform/plans">Plans</Link><Link href="/platform/billing">Billing</Link><Link href="/platform/infrastructure">Infra</Link>
          </nav>
          <div className="ml-auto">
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
      <div className="text-right leading-tight">
        <p className="text-sm font-medium">{user.fullName ?? user.email}</p>
        <p className="text-xs capitalize text-ink-500">{user.role.replace("_", " ")}</p>
      </div>
      <Button type="submit" variant="ghost" size="icon" aria-label="Sign out"><LogOut /></Button>
    </form>
  );
}
