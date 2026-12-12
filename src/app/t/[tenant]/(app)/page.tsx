import { Suspense } from "react";
import Link from "next/link";
import { CheckCircle2, Circle, IndianRupee, MapPin, ReceiptText, ShieldCheck } from "lucide-react";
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
    .select("display_name, phone, address_line1, city, currency, timezone, order_ready_mode, tax_registration_no").eq("tenant_id", ctx.tenant.id).maybeSingle();
  const tz = profile?.timezone ?? "Asia/Kolkata";

  const head = (table: string) => ctx.db.from(table).select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id);
  const none = Promise.resolve({ count: null as number | null });
  const [{ count: branches }, stats, { count: staff }, { count: products }, { count: tableQrs }] = await Promise.all([
    ctx.db.from("branches").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).is("deleted_at", null),
    ctx.can("dashboard.view") && ctx.can("orders.view") ? todayStats(ctx, tz) : Promise.resolve(null),
    ctx.can("staff.view") ? ctx.db.from("staff_profiles").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).eq("status", "active") : Promise.resolve({ count: null }),
    ctx.can("menu.view") ? head("products").is("deleted_at", null) : none,
    ctx.can("tables.view") ? head("qr_codes").eq("is_active", true).eq("kind", "table") : none,
  ]);
  const week = ctx.can("reports.view")
    ? await runReport<SalesReport>(ctx, "sales", { range: { ...presetRange("7d", localToday(new Date(requestTime()), tz)), preset: "7d" }, branchId: null })
    : null;
  const upgrade = typeof sp.upgrade === "string" && isFeatureKey(sp.upgrade) ? FEATURES[sp.upgrade] : null;

  type Step = { label: string; done: boolean; href?: string; perm?: Permission; soon?: boolean };
  const checklist: Step[] = [
    { label: "Workspace created", done: true },
    { label: "Business contact details", done: Boolean(profile?.phone && profile.address_line1 && profile.city), href: `/t/${slug}/settings`, perm: "settings.manage" },
    { label: "Tax registration number", done: Boolean(profile?.tax_registration_no), href: `/t/${slug}/settings`, perm: "settings.manage" },
    { label: "Add your menu", done: (products ?? 0) > 0, href: `/t/${slug}/menu`, perm: "menu.manage" },
    { label: "Add tables and print QR codes", done: (tableQrs ?? 0) > 0, href: `/t/${slug}/tables`, perm: "tables.manage" },
    { label: "Invite your team", done: (staff ?? 0) > 1, href: `/t/${slug}/staff`, perm: "staff.manage" },
    { label: "Online payments", done: false, soon: true },
  ];
  const granted = ctx.role.isOwner ? PERMISSIONS.length : ctx.permissions.granted.size;

  return (
    <div className="space-y-8">
      <PageHeader eyebrow={ctx.tenant.displayName} title={`Hello, ${ctx.displayName.split(" ")[0]}`} description="Here is how your business is set up today." />
      {typeof sp.denied === "string" && <Alert tone="warning">Your role does not include access to that page.</Alert>}
      {upgrade && (
        <Alert tone="info">
          {upgrade} isn&apos;t included in your current plan.{" "}
          {ctx.can("settings.manage") ? <Link className="underline" href={`/t/${slug}/settings/billing`}>See your plan</Link> : "Ask the owner about upgrading."}
        </Alert>
      )}

      {stats && (
        <div className="grid gap-4 sm:grid-cols-3">
          <StatCard label="Today's revenue" value={formatMoney(stats.revenue, profile?.currency ?? "INR")} hint="Paid and confirmed orders" icon={IndianRupee} />
          <StatCard label="Orders today" value={stats.orders} icon={ReceiptText} />
          <StatCard label="Open orders" value={stats.open} hint="Confirmed → ready" icon={ReceiptText} />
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
        <Card>
          <CardHeader><CardTitle>Getting started</CardTitle><CardDescription>Complete these to start taking orders.</CardDescription></CardHeader>
          <CardContent>
            <ul className="divide-y divide-ink-100">
              {checklist.map((c) => (
                <li key={c.label} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <span className="flex items-center gap-3">
                    {c.done ? <CheckCircle2 className="size-5 text-brand-600" aria-label="Done" /> : <Circle className="size-5 text-ink-300" aria-label="To do" />}
                    {c.label}
                  </span>
                  {c.soon ? <Badge>Coming soon</Badge> : !c.done && c.href && c.perm && ctx.can(c.perm) ? <Link href={c.href} className="text-brand-700 hover:underline">Complete</Link> : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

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
