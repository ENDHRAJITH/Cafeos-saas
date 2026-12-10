import { Suspense } from "react";
import { LayoutDashboard, LogOut, Settings } from "lucide-react";
import { NavLink } from "@/components/shell/nav-link";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { requireStaff } from "@/lib/auth/tenant";
import { tenantSignOut } from "../auth-actions";

/**
 * Cafe workspace shell. Navigation shows only modules the signed-in staff
 * member's role can use (RLS still enforces this on every query).
 */
export default function TenantAppLayout({ children, params }: LayoutProps<"/t/[tenant]">) {
  return (
    <div className="flex min-h-screen bg-cream-50">
      <Suspense fallback={<aside className="hidden w-60 border-r border-ink-100 bg-white md:block" />}>
        <Sidebar params={params} />
      </Suspense>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-end border-b border-ink-100 bg-white px-4 md:px-8">
          <Suspense fallback={<Skeleton className="h-8 w-40" />}><UserMenu params={params} /></Suspense>
        </header>
        <main className="flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}

async function Sidebar({ params }: { params: LayoutProps<"/t/[tenant]">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug);
  const base = `/t/${slug}`;
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-ink-100 bg-white px-3 py-5 md:flex">
      <div className="px-3">
        <p className="truncate font-semibold text-brand-800">{ctx.tenant.displayName}</p>
        <p className="text-xs text-ink-500">Powered by CafeOS</p>
      </div>
      <nav className="mt-6 flex flex-col gap-1" aria-label="Workspace">
        <NavLink tone="light" href={base} exact><LayoutDashboard />Overview</NavLink>
        {(ctx.can("settings.manage") || ctx.can("dashboard.view")) && <NavLink tone="light" href={`${base}/settings`}><Settings />Business settings</NavLink>}
      </nav>
    </aside>
  );
}

async function UserMenu({ params }: { params: LayoutProps<"/t/[tenant]">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug);
  return (
    <form action={tenantSignOut.bind(null, slug)} className="flex items-center gap-3">
      <div className="text-right leading-tight">
        <p className="text-sm font-medium">{ctx.displayName}</p>
        <p className="text-xs text-ink-500">{ctx.role.name}</p>
      </div>
      <Button type="submit" variant="ghost" size="icon" aria-label="Sign out"><LogOut /></Button>
    </form>
  );
}
