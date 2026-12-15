import { Suspense } from "react";
import Link from "next/link";
import { Armchair, ArrowRight, Calculator, ChefHat, CheckCircle2, Circle, ClipboardList, IndianRupee, LifeBuoy, MapPin, ReceiptText, ShieldCheck, UtensilsCrossed } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import type { Permission } from "@/domain/rbac/permissions";
import { requireStaff, type StaffContext } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { PERMISSIONS } from "@/domain/rbac/permissions";
import { FEATURES, isFeatureKey } from "@/domain/plans/features";
import { BarChart } from "@/components/charts/bar-chart";
import { runReport, type SalesReport } from "@/lib/reports/server";
import { localToday, presetRange } from "@/domain/reports/reports";
import { requestTime } from "@/lib/utils";
import { isControlPlaneConfigured } from "@/lib/env";
import { listSupportGrants } from "@/lib/support/access";

function greeting(now: number, timeZone: string) {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(new Date(now)));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function TenantOverviewPage(props: PageProps<"/t/[tenant]">) {
  return <Suspense fallback={<PageSkeleton />}><Overview {...props} /></Suspense>;
}

const REVENUE_STATUSES = ["confirmed", "accepted", "preparing", "ready", "completed"];

async function todayStats(ctx: StaffContext, timezone: string) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date()); // YYYY-MM-DD
  const { data, error } = await ctx.db.from("orders").select("status, total_minor").eq("business_date", today);
  if (error) return null;
  const paid = (data ?? []).filter((o) => REVENUE_STATUSES.includes(o.status));
  return {
    orders: paid.length,
    revenue: paid.reduce((s, o) => s + Number(o.total_minor), 0),
    open: (data ?? []).filter((o) => ["confirmed", "accepted", "preparing", "ready"].includes(o.status)).length,
  };
}

async function Overview({ params, searchParams }: PageProps<"/t/[tenant]">) {
  const [{ tenant: slug }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireStaff(slug);
  const { data: profile } = await ctx.db.from("business_profile")
    .select("display_name, phone, address_line1, currency, timezone").eq("tenant_id", ctx.tenant.id).maybeSingle();
  const tz = profile?.timezone ?? "Asia/Kolkata";

  const head = (table: string) => ctx.db.from(table).select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id);
  const none = Promise.resolve({ count: null as number | null });
  const [{ count: branches }, stats, { count: staff }, { count: products }, { count: tableQrs }, payments, supportPending] = await Promise.all([
    ctx.db.from("branches").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).is("deleted_at", null),
    ctx.can("dashboard.view") && ctx.can("orders.view") ? todayStats(ctx, tz) : Promise.resolve(null),
    ctx.can("staff.view") ? ctx.db.from("staff_profiles").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).eq("status", "active") : Promise.resolve({ count: null }),
    ctx.can("menu.view") ? head("products").is("deleted_at", null) : none,
    ctx.can("tables.view") ? head("qr_codes").eq("is_active", true).eq("kind", "table") : none,
    ctx.can("settings.manage") ? ctx.db.from("payment_settings").select("upi_enabled, razorpay_enabled, cashfree_enabled").eq("tenant_id", ctx.tenant.id).maybeSingle() : Promise.resolve({ data: null }),
    // Owners see CafeOS support requests waiting for their decision.
    ctx.role.isOwner && isControlPlaneConfigured()
      ? listSupportGrants(ctx.tenant.id, { limit: 10 }).then((g) => g.filter((x) => x.status === "requested").length).catch(() => 0)
      : Promise.resolve(0),
  ]);
  const week = ctx.can("reports.view")
    ? await runReport<SalesReport>(ctx, "sales", { range: { ...presetRange("7d", localToday(new Date(requestTime()), tz)), preset: "7d" }, branchId: null })
    : null;
  const upgrade = typeof sp.upgrade === "string" && isFeatureKey(sp.upgrade) ? FEATURES[sp.upgrade] : null;

  // A short list of small, optional-looking tasks. Each one is a single page
  // away; GST / tax number is deliberately not a step (it is optional and can
  // be added any time in Settings). Optional steps never count as "left".
  type Step = { key: string; label: string; hint: string; done: boolean; href: string; perm: Permission; optional?: boolean };
  const pay = payments.data as { upi_enabled?: boolean; razorpay_enabled?: boolean; cashfree_enabled?: boolean } | null;
  const checklist: Step[] = [
    { key: "menu", label: "Add your first menu item", hint: "Name and price is enough to start.", done: (products ?? 0) > 0, href: `/t/${slug}/menu`, perm: "menu.manage" },
    { key: "tables", label: "Add a table and print its QR", hint: "Customers scan it to order.", done: (tableQrs ?? 0) > 0, href: `/t/${slug}/tables`, perm: "tables.manage" },
    { key: "contact", label: "Add shop phone and address", hint: "Printed on bills. GST number is optional.", done: Boolean(profile?.phone && profile.address_line1), href: `/t/${slug}/settings`, perm: "settings.manage" },
    { key: "payments", label: "Turn on UPI or online payments", hint: "Cash works without this.", done: Boolean(pay?.upi_enabled || pay?.razorpay_enabled || pay?.cashfree_enabled), href: `/t/${slug}/settings/payments`, perm: "settings.manage", optional: true },
    { key: "team", label: "Invite your staff", hint: "Only if others will use CafeOS.", done: (staff ?? 0) > 1, href: `/t/${slug}/staff`, perm: "staff.manage", optional: true },
  ];
  const visibleSteps = checklist.filter((c) => ctx.can(c.perm));
  const required = visibleSteps.filter((c) => !c.optional);
  const remaining = required.filter((c) => !c.done).length;
  const doneCount = required.length - remaining;
  const quick = [
    ctx.can("pos.use") && { href: `/t/${slug}/pos`, label: "New bill", hint: "POS billing", icon: Calculator },
    ctx.can("orders.view") && { href: `/t/${slug}/orders`, label: "Orders", hint: stats ? `${stats.open} open now` : "Live board", icon: ClipboardList },
    ctx.can("kitchen.view") && ctx.hasFeature("kitchen_display") && { href: `/t/${slug}/kitchen`, label: "Kitchen", hint: "Display screen", icon: ChefHat },
    ctx.can("menu.view") && { href: `/t/${slug}/menu`, label: "Menu", hint: `${products ?? 0} items`, icon: UtensilsCrossed },
    ctx.can("tables.view") && { href: `/t/${slug}/tables`, label: "Tables & QR", hint: `${tableQrs ?? 0} table codes`, icon: Armchair },
  ].filter((q): q is { href: string; label: string; hint: string; icon: typeof Calculator } => Boolean(q)).slice(0, 4);
  const granted = ctx.role.isOwner ? PERMISSIONS.length : ctx.permissions.granted.size;

  return (
    <div className="space-y-8">
      <PageHeader eyebrow={ctx.tenant.displayName} title={`${greeting(requestTime(), tz)}, ${ctx.displayName.split(" ")[0]}`} description="Today at a glance." />
      {supportPending > 0 && (
        <Alert tone="info" title="CafeOS support is asking for access">
          <span className="inline-flex flex-wrap items-center gap-x-2"><LifeBuoy className="size-4" aria-hidden />Nothing is shared until you approve.
            <Link className="font-medium underline" href={`/t/${slug}/settings/support`}>Review the request</Link></span>
        </Alert>
      )}
      {typeof sp.denied === "string" && <Alert tone="warning">Your role does not include access to that page.</Alert>}
      {upgrade && (
        <Alert tone="info">
          {upgrade} isn&apos;t included in your current plan.{" "}
          {ctx.can("settings.manage") ? <Link className="underline" href={`/t/${slug}/settings/billing`}>See your plan</Link> : "Ask the owner about upgrading."}
        </Alert>
      )}

      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 [&>*:first-child]:col-span-2 sm:[&>*:first-child]:col-span-1">
          <StatCard label="Today's revenue" value={formatMoney(stats.revenue, profile?.currency ?? "INR")} hint="Paid and confirmed orders" icon={IndianRupee} />
          <StatCard label="Orders today" value={stats.orders} icon={ReceiptText} />
          <StatCard label="Open orders" value={stats.open} hint="Confirmed → ready" icon={ReceiptText} />
        </div>
      )}

      {quick.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {quick.map(({ href, label, hint, icon: Icon }) => (
            <Link key={href} href={href} className="group flex items-center gap-3 rounded-card border border-ink-100 bg-surface p-4 shadow-card transition hover:border-brand-200 hover:shadow-md">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700 group-hover:bg-primary group-hover:text-white"><Icon className="size-5" aria-hidden /></span>
              <span className="min-w-0">
                <span className="block font-medium text-ink-900">{label}</span>
                <span className="block truncate text-xs text-ink-500">{hint}</span>
              </span>
              <ArrowRight className="ml-auto hidden size-4 text-ink-300 group-hover:text-brand-700 sm:block" aria-hidden />
            </Link>
          ))}
        </div>
      )}

      {week?.ok && week.data.orders > 0 && (
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3">
            <div><CardTitle>Last 7 days</CardTitle>
              <CardDescription>{formatMoney(week.data.total_minor, profile?.currency ?? "INR")} from {week.data.orders} orders</CardDescription></div>
            <Link href={`/t/${slug}/reports`} className="text-sm text-brand-700 hover:underline">Reports</Link>
          </CardHeader>
          <CardContent>
            <BarChart title="Sales in the last 7 days" height={140} data={week.data.by_day.map((d) => ({
              key: d.day,
              label: new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "UTC" }).format(new Date(`${d.day}T00:00:00Z`)),
              value: Number(d.total_minor), display: formatMoney(d.total_minor, profile?.currency ?? "INR"), detail: `${d.orders} orders`,
            }))} />
          </CardContent>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        {visibleSteps.length > 0 && (
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-3">
            <div><CardTitle>Get started</CardTitle>
              <CardDescription>{remaining === 0 ? "You're ready to take orders. The rest is optional." : `${remaining} quick task${remaining === 1 ? "" : "s"} and you're ready to take orders.`}</CardDescription></div>
            {required.length > 0 && <span className="text-sm font-medium tabular-nums text-brand-700">{doneCount}/{required.length}</span>}
          </CardHeader>
          {required.length > 0 && <div className="h-1 bg-ink-100" aria-hidden><div className="h-1 bg-brand-600 transition-all" style={{ width: `${Math.round((doneCount / required.length) * 100)}%` }} /></div>}
          <CardContent>
            <ul className="divide-y divide-ink-100">
              {visibleSteps.map((c) => (
                <li key={c.key} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <span className="flex min-w-0 items-start gap-3">
                    {c.done ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-brand-600" aria-label="Done" /> : <Circle className="mt-0.5 size-5 shrink-0 text-ink-300" aria-label="To do" />}
                    <span className="min-w-0">
                      <span className={c.done ? "block text-ink-500 line-through" : "block font-medium text-ink-900"}>{c.label}</span>
                      {!c.done && <span className="block text-xs text-ink-500">{c.optional ? "Optional · " : ""}{c.hint}</span>}
                    </span>
                  </span>
                  {!c.done && <Link href={c.href} className="inline-flex shrink-0 items-center gap-1 font-medium text-brand-700 hover:underline">{c.optional ? "Open" : "Do it"}<ArrowRight className="size-3.5" aria-hidden /></Link>}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        )}

        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Workspace</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p className="flex items-center gap-2"><MapPin className="size-4 text-ink-500" />{branches ?? 0} branch{branches === 1 ? "" : "es"}</p>
              {staff !== null && <p>{staff} active staff member{staff === 1 ? "" : "s"}</p>}
              <p className="text-ink-500">Time zone {tz} · {profile?.currency}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4 text-brand-600" />Your access</CardTitle></CardHeader>
            <CardContent className="text-sm text-ink-700">
              <p><Badge tone="success">{ctx.role.name}</Badge></p>
              <p className="mt-2 text-ink-500">{ctx.role.isOwner ? "Owners have full access." : `${granted} of ${PERMISSIONS.length} permissions granted.`}</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
