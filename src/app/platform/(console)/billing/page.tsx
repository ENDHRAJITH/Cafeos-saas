import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, IndianRupee, ReceiptText, Timer } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { InvoiceStatusBadge, SubscriptionStatusBadge } from "@/components/status";
import { ActionButton } from "@/components/action-button";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { formatMoney } from "@/domain/money";
import { monthlyValue } from "@/domain/billing/billing";
import { emailConfigured } from "@/lib/email/resend";
import { formatDateTime, requestTime } from "@/lib/utils";
import { runBillingNow } from "./actions";

export default function BillingPage(props: PageProps<"/platform/billing">) {
  return <Suspense fallback={<PageSkeleton />}><Billing {...props} /></Suspense>;
}

const FILTERS = { open: "Due", overdue: "Overdue", paid: "Paid", void: "Void", all: "All" } as const;

async function Billing({ searchParams }: PageProps<"/platform/billing">) {
  const user = await requirePlatformUser();
  const sp = await searchParams;
  const filter = typeof sp.status === "string" && sp.status in FILTERS ? sp.status as keyof typeof FILTERS : "open";
  const db = await controlPlaneSession(); // RLS: platform users only
  const nowIso = new Date(requestTime()).toISOString();
  const soon = new Date(requestTime() + 7 * 86_400_000).toISOString();

  let q = db.from("platform_invoices").select("id, number, status, total_minor, currency, due_at, paid_at, created_at, tenants ( id, display_name )")
    .order("created_at", { ascending: false }).limit(200);
  if (filter === "overdue") q = q.eq("status", "open").lt("due_at", nowIso);
  else if (filter !== "all") q = q.eq("status", filter);

  const [{ data: invoices }, { data: subs }, { data: open }, { data: limited }, { data: settings }] = await Promise.all([
    q,
    db.from("tenant_subscriptions").select("status, billing_cycle, price_minor, trial_ends_at, tenants ( id, display_name )").in("status", ["trialing", "active", "past_due", "grace"]),
    db.from("platform_invoices").select("total_minor, due_at").eq("status", "open"),
    db.from("tenant_subscriptions").select("id, status, tenants ( id, display_name )").eq("status", "suspended"),
    db.from("platform_settings").select("tax_bps, payment_instructions, seller_gstin").maybeSingle(),
  ]);
  const paying = (subs ?? []).filter((s) => s.status !== "trialing");
  const mrr = paying.reduce((sum, s) => sum + monthlyValue(Number(s.price_minor), s.billing_cycle as "monthly" | "annual"), 0);
  const openTotal = (open ?? []).reduce((sum, i) => sum + Number(i.total_minor), 0);
  const overdue = (open ?? []).filter((i) => i.due_at && i.due_at < nowIso);
  const trialsEnding = (subs ?? []).filter((s) => s.status === "trialing" && s.trial_ends_at && s.trial_ends_at <= soon);
  const canBill = user.role === "super_admin" || user.role === "billing";

  return (
    <div className="space-y-6">
      <PageHeader title="Billing" description="Subscription invoices, payments and overdue accounts. Payments are recorded by hand after the money arrives; no payment gateway is connected."
        actions={canBill ? <div className="flex flex-wrap gap-2">
          <Link href="/platform/billing/settings" className="rounded-md px-3 py-2 text-sm text-brand-700 hover:bg-cream-100">Billing settings</Link>
          <ActionButton variant="outline" action={runBillingNow}>Run billing now</ActionButton></div> : null} />
      {!settings?.payment_instructions && <Alert tone="warning">Add payment instructions (bank / UPI details) in Billing settings so invoices tell businesses how to pay.</Alert>}
      {!emailConfigured() && <Alert tone="info">Email is not configured (RESEND_API_KEY, EMAIL_FROM): invoices are created but not emailed. Businesses still see them on their Billing page.</Alert>}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Monthly recurring revenue" value={formatMoney(mrr, "INR")} hint={`${paying.length} paying subscriptions (annual ÷ 12, before tax)`} icon={IndianRupee} />
        <StatCard label="Due" value={formatMoney(openTotal, "INR")} hint={`${(open ?? []).length} open invoices`} icon={ReceiptText} />
        <StatCard label="Overdue" value={overdue.length} hint={`${formatMoney(overdue.reduce((s, i) => s + Number(i.total_minor), 0), "INR")} · ${(limited ?? []).length} workspaces limited`} icon={AlertTriangle} />
        <StatCard label="Trials ending in 7 days" value={trialsEnding.length} icon={Timer} />
      </div>

      {(limited ?? []).length > 0 && (
        <Alert tone="danger" title="Limited for non-payment (read-only)">
          {(limited ?? []).map((l, i) => {
            const t = l.tenants as unknown as { id: string; display_name: string } | null;
            return <span key={l.id}>{i > 0 && ", "}<Link className="underline" href={`/platform/tenants/${t?.id}`}>{t?.display_name}</Link></span>;
          })}
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Invoices</CardTitle>
          <CardDescription>
            <nav className="mt-2 flex flex-wrap gap-2" aria-label="Invoice filter">
              {Object.entries(FILTERS).map(([k, label]) => (
                <Link key={k} href={`/platform/billing?status=${k}`} aria-current={filter === k ? "true" : undefined}
                  className={filter === k ? "rounded-full bg-brand-700 px-3 py-1 text-white" : "rounded-full bg-cream-100 px-3 py-1 text-brand-800"}>{label}</Link>
              ))}
            </nav>
          </CardDescription>
        </CardHeader>
        {invoices?.length ? (
          <Table>
            <THead><TR><TH>Invoice</TH><TH>Business</TH><TH>Status</TH><TH className="text-right">Total</TH><TH>Due</TH><TH>Paid</TH></TR></THead>
            <TBody>{invoices.map((i) => {
              const t = i.tenants as unknown as { id: string; display_name: string } | null;
              const late = i.status === "open" && i.due_at && i.due_at < nowIso;
              return (
                <TR key={i.id}>
                  <TD><Link className="font-medium text-ink-900 hover:underline" href={`/platform/billing/${i.id}`}>{i.number}</Link></TD>
                  <TD><Link className="hover:underline" href={`/platform/tenants/${t?.id}`}>{t?.display_name}</Link></TD>
                  <TD>{late ? <SubscriptionStatusBadge status="past_due" /> : <InvoiceStatusBadge status={i.status} />}</TD>
                  <TD className="text-right tabular-nums">{formatMoney(i.total_minor, i.currency)}</TD>
                  <TD>{i.due_at ? formatDateTime(i.due_at) : "—"}</TD>
                  <TD>{i.paid_at ? formatDateTime(i.paid_at) : "—"}</TD>
                </TR>
              );
            })}</TBody>
          </Table>
        ) : <CardContent><EmptyState icon={ReceiptText} title="No invoices here" description="Invoices are issued by the daily billing run when a trial ends or a period renews (free plans are never invoiced)." /></CardContent>}
      </Card>
    </div>
  );
}
