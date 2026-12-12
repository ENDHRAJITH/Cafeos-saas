import { Suspense } from "react";
import Link from "next/link";
import { Armchair, Building2, ChartColumn, Calculator, CalendarCheck, ChefHat, ClipboardList, LayoutDashboard, LogOut, MessageCircle, Percent, Gift, Tag, Contact, Boxes, Truck, Receipt, ReceiptText, Wallet, Settings, UserRound, Users, UtensilsCrossed } from "lucide-react";
import { NavLink } from "@/components/shell/nav-link";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { requireStaff, type StaffContext } from "@/lib/auth/tenant";
import { tenantSignOut } from "../auth-actions";

/**
 * Cafe workspace shell. Navigation shows only modules the signed-in staff
 * member's role can use (RLS still enforces this on every query).
 */
export default function TenantAppLayout({ children, params }: LayoutProps<"/t/[tenant]">) {
  return (
    <div className="flex min-h-screen bg-cream-50">
      <Suspense fallback={<aside className="hidden w-60 border-r border-ink-100 bg-white md:block print:hidden" />}>
        <Sidebar params={params} />
      </Suspense>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between gap-3 border-b border-ink-100 bg-white px-4 md:justify-end md:px-8 print:hidden">
          <Suspense fallback={null}><MobileNav params={params} /></Suspense>
          <Suspense fallback={<Skeleton className="h-8 w-40" />}><UserMenu params={params} /></Suspense>
        </header>
        <main className="flex-1 px-4 py-6 md:px-8 md:py-8 print:p-0">{children}</main>
      </div>
    </div>
  );
}

type NavItem = { href: string; label: string; icon: typeof LayoutDashboard; exact?: boolean };

/** Modules the signed-in staff member may open. */
function navItems(ctx: StaffContext, base: string): NavItem[] {
  const items: (NavItem | false)[] = [
    { href: base, label: "Overview", icon: LayoutDashboard, exact: true },
    ctx.can("pos.use") && { href: `${base}/pos`, label: "POS billing", icon: Calculator },
    ctx.can("orders.view") && { href: `${base}/orders`, label: "Orders", icon: ClipboardList },
    ctx.can("kitchen.view") && ctx.hasFeature("kitchen_display") && { href: `${base}/kitchen`, label: "Kitchen", icon: ChefHat },
    ctx.can("pos.close_day") && { href: `${base}/day-close`, label: "Day close", icon: CalendarCheck },
    ctx.can("reports.view") && { href: `${base}/reports`, label: "Reports", icon: ChartColumn },
    ctx.can("customers.view") && { href: `${base}/customers`, label: "Customers", icon: Contact },
    ctx.can("loyalty.manage") && { href: `${base}/offers`, label: "Offers & coupons", icon: Tag },
    ctx.can("inventory.view") && { href: `${base}/inventory`, label: "Inventory", icon: Boxes },
    ctx.can("purchases.view") ? { href: `${base}/purchases`, label: "Purchasing", icon: Truck }
      : ctx.can("suppliers.view") && { href: `${base}/purchases/suppliers`, label: "Suppliers", icon: Truck },
    ctx.can("expenses.view") && { href: `${base}/expenses`, label: "Expenses", icon: Receipt },
    ctx.can("menu.view") && { href: `${base}/menu`, label: "Menu", icon: UtensilsCrossed },
    ctx.can("tables.view") && { href: `${base}/tables`, label: "Tables & QR", icon: Armchair },
    ctx.can("staff.view") && { href: `${base}/staff`, label: "Staff", icon: Users },
    ctx.can("dashboard.view") && { href: `${base}/branches`, label: "Branches", icon: Building2 },
    ctx.can("dashboard.view") && { href: `${base}/settings`, label: "Business settings", icon: Settings, exact: true },
    ctx.can("menu.view") && { href: `${base}/settings/taxes`, label: "Tax rates", icon: Percent },
    ctx.can("settings.manage") && { href: `${base}/settings/payments`, label: "Payments", icon: Wallet },
    ctx.can("settings.manage") && { href: `${base}/settings/billing`, label: "Plan & billing", icon: ReceiptText },
    ctx.can("loyalty.manage") && { href: `${base}/settings/loyalty`, label: "Loyalty points", icon: Gift },
    ctx.can("integrations.manage") && ctx.hasFeature("whatsapp") && { href: `${base}/settings/whatsapp`, label: "WhatsApp", icon: MessageCircle },
    { href: `${base}/account`, label: "My account", icon: UserRound },
  ];
  return items.filter((i): i is NavItem => Boolean(i));
}

async function Sidebar({ params }: { params: LayoutProps<"/t/[tenant]">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug);
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-ink-100 bg-white px-3 py-5 md:flex print:hidden">
      <div className="px-3">
        <p className="truncate font-semibold text-brand-800">{ctx.tenant.displayName}</p>
        <p className="text-xs text-ink-500">Powered by CafeOS</p>
      </div>
      <nav className="mt-6 flex flex-col gap-1" aria-label="Workspace">
        {navItems(ctx, `/t/${slug}`).map(({ href, label, icon: Icon, exact }) => (
          <NavLink key={href} tone="light" href={href} exact={exact}><Icon />{label}</NavLink>
        ))}
      </nav>
    </aside>
  );
}

async function MobileNav({ params }: { params: LayoutProps<"/t/[tenant]">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug);
  return (
    <nav className="-mx-1 flex min-w-0 gap-1 overflow-x-auto text-sm md:hidden" aria-label="Workspace (mobile)">
      {navItems(ctx, `/t/${slug}`).map(({ href, label }) => (
        <Link key={href} href={href} className="shrink-0 rounded-md px-2 py-1 text-ink-700 hover:bg-ink-50">{label}</Link>
      ))}
    </nav>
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
