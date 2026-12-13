import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Check } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { InvoiceStatusBadge, SubscriptionStatusBadge } from "@/components/status";
import { requireStaff } from "@/lib/auth/tenant";
import { isControlPlaneConfigured, isDedicatedMode } from "@/lib/env";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { FEATURES, FEATURE_KEYS, LIMIT_KEYS, type LimitKey } from "@/domain/plans/features";
import { formatMoney } from "@/domain/money";

const LIMIT_LABEL: Record<LimitKey, string> = { branches: "Branches", staff: "Staff (active + invited)", products: "Menu items", tables: "Active tables" };
const day = (iso: string | null) => iso ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(iso)) : "—";

export default function BillingPage({ params }: PageProps<"/t/[tenant]/settings/billing">) {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="Plan & billing" description="Your CafeOS plan, what it includes, how much of it you use, and your invoices." />
      <Suspense fallback={<PageSkeleton />}><Billing params={params} /></Suspense>
    </div>
  );
}

type Sub = { status: string; billing_cycle: string; price_minor: number; currency: string; trial_ends_at: string | null;
  current_period_end: string; grace_ends_at: string | null; subscription_plans: { name: string } | null };
type Inv = { id: string; number: string; status: string; total_minor: number; currency: string; created_at: string; due_at: string | null; description: string | null };

async function Billing({ params }: { params: PageProps<"/t/[tenant]/settings/billing">["params"] }) {
  const { tenant: slug } = await params;
  // A single-shop (dedicated) deployment has no CafeOS plan or invoices.
  if (isDedicatedMode()) notFound();
  const ctx = await requireStaff(slug, "settings.manage");
  const t = ctx.tenant.id;
  const [b, s, p, tb] = await Promise.all([
    ctx.db.from("branches").select("id", { count: "exact", head: true }).eq("tenant_id", t).is("deleted_at", null),
    ctx.db.from("staff_profiles").select("id", { count: "exact", head: true }).eq("tenant_id", t).in("status", ["invited", "active"]),
    ctx.db.from("products").select("id", { count: "exact", head: true }).eq("tenant_id", t).is("deleted_at", null),
    ctx.db.from("restaurant_tables").select("id", { count: "exact", head: true }).eq("tenant_id", t).eq("is_active", true),
  ]);
  const used: Record<LimitKey, number | null> = { branches: b.count, staff: s.count, products: p.count, tables: tb.count };

  let sub: Sub | null = null;
  let invoices: Inv[] = [];
  let billingError = false;
  const hosted = isControlPlaneConfigured();
  if (hosted) {
    // Service role, but every query is pinned to this business's own id, and only after settings.manage was checked above.
    const cp = controlPlaneAdmin();
    const [r1, r2] = await Promise.all([
      cp.from("tenant_subscriptions").select("status, billing_cycle, price_minor, currency, trial_ends_at, current_period_end, grace_ends_at, subscription_plans ( name )")
        .eq("tenant_id", t).order("created_at", { ascending: false }).limit(1).maybeSingle<Sub>(),
      cp.from("platform_invoices").select("id, number, status, total_minor, currency, created_at, due_at, description")
        .eq("tenant_id", t).neq("status", "draft").order("created_at", { ascending: false }).limit(24).returns<Inv[]>(),
    ]);
    billingError = !!(r1.error || r2.error);
    sub = r1.data;
    invoices = r2.data ?? [];
  }
  const open = invoices.filter((i) => i.status === "open");

  return (
    <div className="space-y-4">
      {open.length > 0 && (
        <Alert tone={sub?.status === "suspended" ? "danger" : "warning"}>
          {sub?.status === "suspended"
            ? "Your account is limited because an invoice is unpaid. Orders and billing are read-only until it is paid."
            : `You have ${open.length} unpaid invoice${open.length > 1 ? "s" : ""}. Open it to see how to pay.`}
        </Alert>
      )}
      {billingError && <Alert tone="danger">Billing details could not be loaded. Try again in a minute.</Alert>}

      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-2">
          <CardTitle>{sub?.subscription_plans?.name ?? `Plan: ${ctx.plan.code}`}</CardTitle>
          {sub && <SubscriptionStatusBadge status={sub.status} />}
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {!hosted && <p className="text-ink-600">This installation is billed directly by your provider, so there are no CafeOS invoices here.</p>}
          {sub && (
            <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[auto_1fr]">
              <dt className="text-ink-500">Price</dt>
              <dd>{Number(sub.price_minor) === 0 ? "Free" : `${formatMoney(Number(sub.price_minor), sub.currency)} / ${sub.billing_cycle === "annual" ? "year" : "month"}`}</dd>
              {sub.status === "trialing" && <><dt className="text-ink-500">Trial ends</dt><dd>{day(sub.trial_ends_at)}</dd></>}
              {sub.status !== "trialing" && <><dt className="text-ink-500">Current period ends</dt><dd>{day(sub.current_period_end)}</dd></>}
              {sub.grace_ends_at && ["past_due", "grace"].includes(sub.status) && <><dt className="text-ink-500">Pay before</dt><dd>{day(sub.grace_ends_at)}</dd></>}
            </dl>
          )}
          <p className="text-ink-500">To change your plan, contact CafeOS support. Plan changes are applied by our billing team.</p>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Usage</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-3 text-sm">
              {LIMIT_KEYS.map((k) => {
                const limit = ctx.plan.limits[k] ?? null;
                const n = used[k];
                const ratio = limit && n !== null ? Math.min(1, n / limit) : 0;
                return (
                  <li key={k}>
                    <div className="flex justify-between"><span>{LIMIT_LABEL[k]}</span>
                      <span className="tabular-nums text-ink-700">{n ?? "—"} / {limit ?? "Unlimited"}</span></div>
                    {limit !== null && (
                      <div className="mt-1 h-1.5 rounded-full bg-ink-100" role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={n ?? 0} aria-label={LIMIT_LABEL[k]}>
                        <div className={`h-1.5 rounded-full ${ratio >= 1 ? "bg-red-600" : ratio >= 0.8 ? "bg-amber-500" : "bg-brand-500"}`} style={{ width: `${ratio * 100}%` }} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Included in your plan</CardTitle></CardHeader>
          <CardContent>
            <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
              {FEATURE_KEYS.map((f) => {
                const on = ctx.plan.features.includes(f);
                return (
                  <li key={f} className={on ? "text-ink-800" : "text-ink-400 line-through"}>
                    {on && <Check className="mr-1 inline size-3.5 text-brand-600" aria-hidden />}{FEATURES[f]}
                    <span className="sr-only">{on ? " (included)" : " (not included)"}</span>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      </div>

      {hosted && (
        <Card>
          <CardHeader><CardTitle>Invoices</CardTitle></CardHeader>
          <CardContent>
            {invoices.length === 0 ? <p className="text-sm text-ink-500">No invoices yet.</p> : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-ink-500">
                  <tr><th className="py-2">Invoice</th><th>Issued</th><th>Due</th><th className="text-right">Amount</th><th className="text-right">Status</th></tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {invoices.map((i) => (
                    <tr key={i.id}>
                      <td className="py-2"><Link className="font-medium text-brand-700 hover:underline" href={`/t/${slug}/settings/billing/${i.id}`}>{i.number}</Link>
                        {i.description && <div className="text-xs text-ink-500">{i.description}</div>}</td>
                      <td>{day(i.created_at)}</td><td>{day(i.due_at)}</td>
                      <td className="text-right tabular-nums">{formatMoney(Number(i.total_minor), i.currency)}</td>
                      <td className="text-right"><InvoiceStatusBadge status={i.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
