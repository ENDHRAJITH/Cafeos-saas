import type { LucideIcon } from "lucide-react";
import {
  Armchair, Boxes, Building2, CalendarCheck, Calculator, ChartColumn, ChefHat, ClipboardList, Contact, Gift, LayoutDashboard,
  LifeBuoy, MessageCircle, Percent, Receipt, ReceiptText, Settings, Sparkles, Tag, Truck, Users, UtensilsCrossed, Wallet,
} from "lucide-react";
import type { StaffContext } from "@/lib/auth/tenant";

export type NavItem = { href: string; label: string; icon: LucideIcon; exact?: boolean };
export type NavSection = { title: string; items: NavItem[] };

/**
 * The modules a staff member may open, grouped the way a cafe runs its day.
 * Hiding a link is only convenience: every page and action re-checks access.
 */
export function tenantNav(ctx: Pick<StaffContext, "can" | "hasFeature">, base: string, opts: { hosted: boolean }): NavSection[] {
  const sections: { title: string; items: (NavItem | false)[] }[] = [
    { title: "Today", items: [
      { href: base, label: "Overview", icon: LayoutDashboard, exact: true },
      ctx.can("pos.use") && { href: `${base}/pos`, label: "POS billing", icon: Calculator },
      ctx.can("orders.view") && { href: `${base}/orders`, label: "Orders", icon: ClipboardList },
      ctx.can("kitchen.view") && ctx.hasFeature("kitchen_display") && { href: `${base}/kitchen`, label: "Kitchen", icon: ChefHat },
      ctx.can("pos.close_day") && { href: `${base}/day-close`, label: "Day close", icon: CalendarCheck },
    ] },
    { title: "Insights & growth", items: [
      ctx.can("reports.view") && { href: `${base}/reports`, label: "Reports", icon: ChartColumn },
      ctx.can("assistant.use") && { href: `${base}/assistant`, label: "AI assistant", icon: Sparkles },
      ctx.can("customers.view") && { href: `${base}/customers`, label: "Customers", icon: Contact },
      ctx.can("loyalty.manage") && { href: `${base}/offers`, label: "Offers & coupons", icon: Tag },
    ] },
    { title: "Stock & costs", items: [
      ctx.can("inventory.view") && { href: `${base}/inventory`, label: "Inventory", icon: Boxes },
      ctx.can("purchases.view") ? { href: `${base}/purchases`, label: "Purchasing", icon: Truck }
        : ctx.can("suppliers.view") && { href: `${base}/purchases/suppliers`, label: "Suppliers", icon: Truck },
      ctx.can("expenses.view") && { href: `${base}/expenses`, label: "Expenses", icon: Receipt },
    ] },
    { title: "Setup", items: [
      ctx.can("menu.view") && { href: `${base}/menu`, label: "Menu", icon: UtensilsCrossed },
      ctx.can("tables.view") && { href: `${base}/tables`, label: "Tables & QR", icon: Armchair },
      ctx.can("staff.view") && { href: `${base}/staff`, label: "Staff", icon: Users },
      ctx.can("dashboard.view") && { href: `${base}/branches`, label: "Branches", icon: Building2 },
    ] },
    { title: "Settings", items: [
      ctx.can("dashboard.view") && { href: `${base}/settings`, label: "Business profile", icon: Settings, exact: true },
      ctx.can("menu.view") && { href: `${base}/settings/taxes`, label: "Tax rates", icon: Percent },
      ctx.can("settings.manage") && { href: `${base}/settings/payments`, label: "Payments", icon: Wallet },
      ctx.can("loyalty.manage") && { href: `${base}/settings/loyalty`, label: "Loyalty points", icon: Gift },
      ctx.can("integrations.manage") && ctx.hasFeature("whatsapp") && { href: `${base}/settings/whatsapp`, label: "WhatsApp", icon: MessageCircle },
      opts.hosted && ctx.can("settings.manage") && { href: `${base}/settings/billing`, label: "Plan & billing", icon: ReceiptText },
      opts.hosted && ctx.can("settings.manage") && { href: `${base}/settings/support`, label: "Support access", icon: LifeBuoy },
    ] },
  ];
  return sections
    .map((s) => ({ title: s.title, items: s.items.filter((i): i is NavItem => Boolean(i)) }))
    .filter((s) => s.items.length > 0);
}
