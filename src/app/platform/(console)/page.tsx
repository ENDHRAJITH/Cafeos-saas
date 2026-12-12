import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, Clock, IndianRupee, ReceiptText, Rocket, Store, TrendingUp, UserPlus } from "lucide-react";
import { formatMoney } from "@/domain/money";
import { monthlyValue } from "@/domain/billing/billing";
import { requestTime } from "@/lib/utils";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { JobStatusBadge, TenantStatusBadge } from "@/components/status";
import { ActionButton } from "@/components/action-button";
import { Alert } from "@/components/ui/alert";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { formatRelative } from "@/lib/utils";
import { runWorkerNow } from "./tenants/actions";

export default function PlatformOverview({ searchParams }: PageProps<"/platform">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Overview searchParams={searchParams} />
    </Suspense>
  );
}

async function Overview({ searchParams }: { searchParams: PageProps<"/platform">["searchParams"] }) {
  const user = await requirePlatformUser();
  const sp = await searchParams;
  const db = await controlPlaneSession(); // RLS: platform users only

  const [statusCounts, pending, jobs] = await Promise.all([
    db.from("tenants").select("status").is("deleted_at", null),
    db.from("tenants").select("id, display_name, slug, city, owner_name, created_at, subscription_plans:requested_plan_id ( name )")
      .eq("status", "pending_approval").order("created_at").limit(8),
    db.from("provisioning_jobs").select("id, status, current_step, last_error, attempts, max_attempts, updated_at, tenants ( id, display_name )")
      .order("updated_at", { ascending: false }).limit(8),
  ]);
  const now = requestTime();
  const month = `${new Date(now).toISOString().slice(0, 7)}-01`;
  const [{ data: subs }, { data: open }, { count: signups }, { data: usage }] = await Promise.all([
    db.from("tenant_subscriptions").select("status, billing_cycle, price_minor").in("status", ["active", "past_due", "grace"]),
    db.from("platform_invoices").select("total_minor, due_at").eq("status", "open"),
    db.from("tenants").select("id", { count: "exact", head: true }).gte("created_at", new Date(now - 30 * 86_400_000).toISOString()),
    db.from("usage_snapshots").select("orders_count").eq("period", month),
  ]);
  const mrr = (subs ?? []).reduce((sum, x) => sum + monthlyValue(Number(x.price_minor), x.billing_cycle as "monthly" | "annual"), 0);
  const overdue = (open ?? []).filter((i) => i.due_at && Date.parse(i.due_at) < now);
  const counts = (statusCounts.data ?? []).reduce<Record<string, number>>((acc, r) => ((acc[r.status] = (acc[r.status] ?? 0) + 1), acc), {});
  const failing = (jobs.data ?? []).filter((j) => j.status === "failed").length;

  return (
    <div className="space-y-8">
      <PageHeader title={`Welcome back${user.fullName ? `, ${user.fullName.split(" ")[0]}` : ""}`} description="Tenants, provisioning and platform health."
        actions={user.role === "super_admin" ? <ActionButton variant="outline" action={runWorkerNow}>Run provisioning now</ActionButton> : null} />
      {sp.denied && <Alert tone="warning">Your role does not have access to that page.</Alert>}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Active tenants" value={counts.active ?? 0} icon={Store} />
        <StatCard label="Awaiting approval" value={counts.pending_approval ?? 0} icon={Clock} />
        <StatCard label="Provisioning" value={counts.provisioning ?? 0} icon={Rocket} />
        <StatCard label="Needs attention" value={(counts.provisioning_failed ?? 0) + failing} hint="Failed provisioning" icon={AlertTriangle} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Monthly recurring revenue" value={formatMoney(mrr, "INR")} hint={`${(subs ?? []).length} paying subscriptions`} icon={IndianRupee} />
        <StatCard label="Overdue invoices" value={overdue.length} hint={formatMoney(overdue.reduce((x, i) => x + Number(i.total_minor), 0), "INR")} icon={ReceiptText} />
        <StatCard label="Sign-ups (30 days)" value={signups ?? 0} icon={UserPlus} />
        <StatCard label="Orders this month" value={(usage ?? []).reduce((x, u) => x + u.orders_count, 0)} hint="All businesses, from the daily usage count" icon={TrendingUp} />
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Awaiting approval</CardTitle></CardHeader>
          {pending.data?.length ? (
            <Table>
              <THead><TR><TH>Business</TH><TH>Plan</TH><TH>Submitted</TH></TR></THead>
              <TBody>
                {pending.data.map((t) => (
                  <TR key={t.id}>
                    <TD><Link className="font-medium text-ink-900 hover:underline" href={`/platform/tenants/${t.id}`}>{t.display_name}</Link>
                      <div className="text-xs text-ink-500">{t.owner_name} · {t.city}</div></TD>
                    <TD>{(t.subscription_plans as unknown as { name: string } | null)?.name ?? "—"}</TD>
                    <TD>{formatRelative(t.created_at)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : <CardContent><EmptyState icon={Clock} title="No applications waiting" /></CardContent>}
        </Card>

        <Card>
          <CardHeader><CardTitle>Recent provisioning</CardTitle></CardHeader>
          {jobs.data?.length ? (
            <Table>
              <THead><TR><TH>Tenant</TH><TH>Status</TH><TH>Updated</TH></TR></THead>
              <TBody>
                {jobs.data.map((j) => {
                  const t = j.tenants as unknown as { id: string; display_name: string } | null;
                  return (
                    <TR key={j.id}>
                      <TD><Link className="font-medium text-ink-900 hover:underline" href={`/platform/tenants/${t?.id}`}>{t?.display_name}</Link>
                        <div className="max-w-xs truncate text-xs text-ink-500">{j.last_error ?? j.current_step ?? ""}</div></TD>
                      <TD><JobStatusBadge status={j.status} /></TD>
                      <TD>{formatRelative(j.updated_at)}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          ) : <CardContent><EmptyState icon={Rocket} title="No provisioning jobs yet" /></CardContent>}
        </Card>
      </div>

      <p className="text-xs text-ink-500">Tenant statuses: {Object.entries(counts).map(([k, v]) => <span key={k} className="mr-2 inline-flex items-center gap-1"><TenantStatusBadge status={k} /> {v}</span>)}</p>
    </div>
  );
}
