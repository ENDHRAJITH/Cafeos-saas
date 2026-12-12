import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { InvoiceStatusBadge, JobStatusBadge, SubscriptionStatusBadge, TenantStatusBadge } from "@/components/status";
import { FormShell, SelectField } from "@/components/form-kit";
import { changeTenantPlan } from "../../billing/actions";
import { ActionButton } from "@/components/action-button";
import { ReasonForm } from "@/components/reason-form";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { formatMoney } from "@/domain/money";
import { INFRASTRUCTURE_LABEL, type InfrastructureModel } from "@/domain/plans/features";
import { formatDateTime } from "@/lib/utils";
import { SupportAccessCard } from "./support-card";
import { approveTenant, reactivateTenant, rejectTenant, retryProvisioning, suspendTenant } from "../actions";

export default function TenantDetailPage({ params }: PageProps<"/platform/tenants/[id]">) {
  return (
    <div className="space-y-6">
      <Link href="/platform/tenants" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft className="size-4" />All tenants</Link>
      <Suspense fallback={<PageSkeleton />}><Detail params={params} /></Suspense>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-3 gap-4 py-2 text-sm">
      <dt className="text-ink-500">{label}</dt>
      <dd className="col-span-2 break-words text-ink-900">{children ?? "—"}</dd>
    </div>
  );
}

async function Detail({ params }: { params: PageProps<"/platform/tenants/[id]">["params"] }) {
  const user = await requirePlatformUser();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await controlPlaneSession();

  const [{ data: t }, { data: infra }, { data: subs }, { data: jobs }, { data: domains }] = await Promise.all([
    db.from("tenants").select("*, subscription_plans:requested_plan_id ( name, code, infrastructure_model )").eq("id", id).maybeSingle(),
    db.from("tenant_infrastructure").select("model, status, schema_version, provisioned_at, data_planes ( name, kind, region, project_ref )").eq("tenant_id", id).maybeSingle(),
    db.from("tenant_subscriptions").select("id, status, billing_cycle, price_minor, currency, trial_ends_at, current_period_end, subscription_plans ( name )").eq("tenant_id", id).order("created_at", { ascending: false }),
    db.from("provisioning_jobs").select("id, status, current_step, completed_steps, steps, attempts, max_attempts, last_error, next_run_at, created_at, provisioning_job_events ( id, level, step, message, created_at )")
      .eq("tenant_id", id).order("created_at", { ascending: false }).limit(3),
    db.from("tenant_domains").select("hostname, kind, is_primary, verification_status").eq("tenant_id", id),
  ]);
  const [{ data: invoices }, { data: usage }, { data: plans }] = await Promise.all([
    db.from("platform_invoices").select("id, number, status, total_minor, currency, due_at, paid_at").eq("tenant_id", id).order("created_at", { ascending: false }).limit(24),
    db.from("usage_snapshots").select("period, orders_count, staff_count, branches_count, products_count, whatsapp_messages, captured_at").eq("tenant_id", id).order("period", { ascending: false }).limit(6),
    db.from("subscription_plans").select("id, name, price_monthly_minor, price_annual_minor, currency").eq("is_active", true).order("sort_order"),
  ]);
  const canBill = user.role === "super_admin" || user.role === "billing";
  const liveSub = subs?.find((s) => ["trialing", "active", "past_due", "grace"].includes(s.status));
  if (!t) notFound();
  const canAdmin = user.role === "super_admin" || user.role === "platform_admin";
  const plan = t.subscription_plans as { name: string; code: string; infrastructure_model: InfrastructureModel } | null;
  const dp = infra?.data_planes as unknown as { name: string; kind: string; region: string | null; project_ref: string | null } | null;
  const latestJob = jobs?.[0];

  return (
    <div className="space-y-6">
      <PageHeader title={t.display_name} eyebrow={<TenantStatusBadge status={t.status} />}
        description={<>/{t.slug} · registered {formatDateTime(t.created_at)}</>} />

      {t.status === "rejected" && <Alert tone="info" title="Rejected">{t.rejection_reason}</Alert>}
      {t.status === "suspended" && <Alert tone="danger" title="Suspended">{t.suspended_reason}</Alert>}
      {t.status === "provisioning_failed" && <Alert tone="danger" title="Provisioning failed">{latestJob?.last_error}</Alert>}

      {canAdmin && (
        <Card>
          <CardContent className="flex flex-wrap items-start gap-3">
            {t.status === "pending_approval" && <>
              <ActionButton action={approveTenant.bind(null, t.id)} confirm={`Approve ${t.display_name} and provision a ${plan?.infrastructure_model ?? ""} workspace?`}>Approve &amp; provision</ActionButton>
              <ReasonForm action={rejectTenant} tenantId={t.id} label="Reject" submitLabel="Reject application" />
            </>}
            {t.status === "active" && <ReasonForm action={suspendTenant} tenantId={t.id} label="Suspend" submitLabel="Suspend tenant" />}
            {t.status === "suspended" && <ActionButton variant="secondary" action={reactivateTenant.bind(null, t.id)} confirm="Restore access for this tenant?">Reactivate</ActionButton>}
            {t.status === "provisioning_failed" && <ActionButton action={retryProvisioning.bind(null, t.id)}>Retry provisioning</ActionButton>}
            {t.status === "provisioning" && <p className="text-sm text-ink-500">Provisioning is running. This page shows progress as steps complete.</p>}
          </CardContent>
        </Card>
      )}

      <SupportAccessCard tenantId={t.id} user={user} active={t.status === "active"} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Business &amp; owner</CardTitle></CardHeader>
          <CardContent>
            <dl className="divide-y divide-ink-100">
              <Row label="Type">{t.business_type.replace(/_/g, " ")}</Row>
              <Row label="City">{t.city}</Row>
              <Row label="Owner">{t.owner_name}</Row>
              <Row label="Email">{t.owner_email}</Row>
              <Row label="Phone">{t.owner_phone}</Row>
              <Row label="Requested plan">{plan ? `${plan.name} (${t.requested_billing_cycle})` : "—"}</Row>
              <Row label="Reviewed">{t.reviewed_at ? formatDateTime(t.reviewed_at) : "—"}</Row>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Infrastructure</CardTitle>
            <CardDescription>{infra ? INFRASTRUCTURE_LABEL[infra.model as InfrastructureModel] : plan ? `Will use: ${INFRASTRUCTURE_LABEL[plan.infrastructure_model]}` : ""}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-ink-100">
              <Row label="Status">{infra?.status}</Row>
              <Row label="Data plane">{dp ? `${dp.name} (${dp.kind}${dp.region ? `, ${dp.region}` : ""})` : null}</Row>
              <Row label="Schema version">{infra?.schema_version}</Row>
              <Row label="Provisioned">{infra?.provisioned_at ? formatDateTime(infra.provisioned_at) : null}</Row>
              <Row label="Domains">{domains?.length ? domains.map((d) => `${d.hostname} (${d.verification_status})`).join(", ") : null}</Row>
            </dl>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Subscriptions</CardTitle></CardHeader>
        {subs?.length ? (
          <Table>
            <THead><TR><TH>Plan</TH><TH>Status</TH><TH>Billing</TH><TH>Price</TH><TH>Period ends</TH></TR></THead>
            <TBody>{subs.map((s) => (
              <TR key={s.id}>
                <TD>{(s.subscription_plans as unknown as { name: string } | null)?.name}</TD>
                <TD><SubscriptionStatusBadge status={s.status} /></TD>
                <TD className="capitalize">{s.billing_cycle}</TD>
                <TD>{formatMoney(s.price_minor, s.currency)}</TD>
                <TD>{formatDateTime(s.trial_ends_at ?? s.current_period_end)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        ) : <CardContent className="text-sm text-ink-500">No subscription yet. One is created during provisioning.</CardContent>}
        {canBill && liveSub && (
          <CardContent className="border-t border-ink-100 pt-4">
            <FormShell inline action={changeTenantPlan.bind(null, t.id)} submitLabel="Change plan">
              <SelectField name="planId" label="Plan" defaultValue={null} placeholder="Choose…" options={(plans ?? []).map((p) => ({
                value: p.id, label: `${p.name} (${p.price_monthly_minor != null ? formatMoney(p.price_monthly_minor, p.currency) + "/mo" : "—"}${p.price_annual_minor != null ? ", " + formatMoney(p.price_annual_minor, p.currency) + "/yr" : ""})`,
              }))} />
              <SelectField name="cycle" label="Billing" defaultValue={liveSub.billing_cycle} options={[{ value: "monthly", label: "Monthly" }, { value: "annual", label: "Annual" }]} />
            </FormShell>
          </CardContent>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Invoices</CardTitle></CardHeader>
          {invoices?.length ? (
            <Table>
              <THead><TR><TH>Invoice</TH><TH>Status</TH><TH className="text-right">Total</TH><TH>Due</TH></TR></THead>
              <TBody>{invoices.map((i) => (
                <TR key={i.id}>
                  <TD><Link className="font-medium hover:underline" href={`/platform/billing/${i.id}`}>{i.number}</Link></TD>
                  <TD><InvoiceStatusBadge status={i.status} /></TD>
                  <TD className="text-right tabular-nums">{formatMoney(i.total_minor, i.currency)}</TD>
                  <TD>{i.due_at ? formatDateTime(i.due_at) : "—"}</TD>
                </TR>
              ))}</TBody>
            </Table>
          ) : <CardContent className="text-sm text-ink-500">No invoices yet.</CardContent>}
        </Card>
        <Card>
          <CardHeader><CardTitle>Usage</CardTitle><CardDescription>Counted daily from the business&apos;s database (counts only, no business data)</CardDescription></CardHeader>
          {usage?.length ? (
            <Table>
              <THead><TR><TH>Month</TH><TH className="text-right">Orders</TH><TH className="text-right">Staff</TH><TH className="text-right">Branches</TH><TH className="text-right">Items</TH><TH className="text-right">WhatsApp</TH></TR></THead>
              <TBody>{usage.map((u) => (
                <TR key={u.period}><TD>{u.period.slice(0, 7)}</TD><TD className="text-right tabular-nums">{u.orders_count}</TD><TD className="text-right tabular-nums">{u.staff_count}</TD>
                  <TD className="text-right tabular-nums">{u.branches_count}</TD><TD className="text-right tabular-nums">{u.products_count}</TD><TD className="text-right tabular-nums">{u.whatsapp_messages}</TD></TR>
              ))}</TBody>
            </Table>
          ) : <CardContent className="text-sm text-ink-500">No usage recorded yet. The daily billing run records it.</CardContent>}
        </Card>
      </div>

      {jobs?.map((j) => (
        <Card key={j.id}>
          <CardHeader>
            <div className="flex items-center justify-between gap-3">
              <CardTitle>Provisioning job</CardTitle>
              <JobStatusBadge status={j.status} />
            </div>
            <CardDescription>Started {formatDateTime(j.created_at)} · failures {j.attempts}/{j.max_attempts}{j.status !== "active" && j.status !== "failed" ? ` · next run ${formatDateTime(j.next_run_at)}` : ""}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ol className="flex flex-wrap gap-2">
              {(j.steps as string[]).map((s) => {
                const done = (j.completed_steps as string[]).includes(s);
                const current = j.current_step === s && !done;
                return (
                  <li key={s} className={`rounded-full px-2.5 py-1 text-xs ${done ? "bg-brand-50 text-brand-700" : current ? "bg-info-50 text-info-700 ring-1 ring-info-700/30" : "bg-ink-50 text-ink-500"}`}>
                    {done ? "✓ " : current ? "… " : ""}{s.replace(/_/g, " ")}
                  </li>
                );
              })}
            </ol>
            {j.last_error && <Alert tone={j.status === "failed" ? "danger" : "warning"} title="Last error">{j.last_error}</Alert>}
            <details>
              <summary className="cursor-pointer text-sm text-ink-500">Event log</summary>
              <ul className="mt-2 space-y-1 font-mono text-xs">
                {(j.provisioning_job_events as { id: number; level: string; step: string | null; message: string; created_at: string }[])
                  .sort((a, b) => a.id - b.id)
                  .map((e) => (
                    <li key={e.id} className={e.level === "error" ? "text-danger-600" : e.level === "warn" ? "text-warning-800" : "text-ink-700"}>
                      {formatDateTime(e.created_at)} [{e.level}] {e.step ?? "-"}: {e.message}
                    </li>
                  ))}
              </ul>
            </details>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
