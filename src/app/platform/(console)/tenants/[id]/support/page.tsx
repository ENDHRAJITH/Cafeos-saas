import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Lock } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatMoney } from "@/domain/money";
import { auditPlatform } from "@/lib/audit";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { activeSupportGrant, SUPPORT_ROLES } from "@/lib/support/access";
import { dataPlaneAdmin, resolveTenantBySlug } from "@/lib/tenancy/resolve";
import { formatDateTime, requestTime } from "@/lib/utils";

export default function SupportViewPage({ params }: PageProps<"/platform/tenants/[id]/support">) {
  return (
    <div className="space-y-6">
      <Suspense fallback={<PageSkeleton />}><SupportView params={params} /></Suspense>
    </div>
  );
}

type Order = { order_number: number; business_date: string; source: string; order_type: string; status: string; payment_status: string; total_minor: number; currency: string; created_at: string };

/**
 * Read-only diagnostics for an approved support grant. Uses the data-plane
 * service client, so it shows only operational fields: no customer names,
 * phones, notes, payment references, staff PINs or secrets. Each view is
 * written to the platform audit log and to the business's own audit log.
 */
async function SupportView({ params }: { params: PageProps<"/platform/tenants/[id]/support">["params"] }) {
  const user = await requirePlatformUser([...SUPPORT_ROLES]);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const back = <Link href={`/platform/tenants/${id}`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft className="size-4" />Back to tenant</Link>;

  const grant = await activeSupportGrant(id, user.id);
  if (!grant) {
    return (<>{back}<Alert tone="warning" title="No active access">
      The owner hasn&apos;t approved access for you, or it has ended. Ask from the tenant page.
    </Alert></>);
  }
  const { data: t } = await controlPlaneAdmin().from("tenants").select("slug, display_name").eq("id", id).maybeSingle<{ slug: string; display_name: string }>();
  const tenant = t ? await resolveTenantBySlug(t.slug) : null;
  if (!t || !tenant?.dataPlane) return (<>{back}<Alert tone="danger">This business has no reachable database.</Alert></>);

  const dp = await dataPlaneAdmin(tenant.dataPlane);
  const since = new Date(requestTime() - 7 * 86_400_000).toISOString();
  const [profile, branches, products, staff, tables, week, orders, wa, notif] = await Promise.all([
    dp.from("business_profile").select("display_name, city, timezone, currency").eq("tenant_id", id).maybeSingle(),
    dp.from("branches").select("id, name, is_active").eq("tenant_id", id).is("deleted_at", null).order("name"),
    dp.from("products").select("id", { count: "exact", head: true }).eq("tenant_id", id).is("deleted_at", null),
    dp.from("staff_profiles").select("id", { count: "exact", head: true }).eq("tenant_id", id).eq("status", "active"),
    dp.from("restaurant_tables").select("id", { count: "exact", head: true }).eq("tenant_id", id).eq("is_active", true),
    dp.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", id).gte("created_at", since),
    dp.from("orders").select("order_number, business_date, source, order_type, status, payment_status, total_minor, currency, created_at")
      .eq("tenant_id", id).order("created_at", { ascending: false }).limit(20).returns<Order[]>(),
    dp.from("whatsapp_settings").select("mode, connection_state, last_checked_at, last_error").eq("tenant_id", id).maybeSingle(),
    dp.from("notification_logs").select("id", { count: "exact", head: true }).eq("tenant_id", id).eq("channel", "whatsapp").eq("status", "failed").gte("created_at", since),
  ]);

  await Promise.all([
    auditPlatform({ actorId: user.id, actorType: "platform_user", action: "support.tenant_viewed", targetType: "support_access_grant", targetId: grant.id, tenantId: id }),
    dp.from("audit_logs").insert({
      tenant_id: id, actor_id: null, actor_type: "platform_support", action: "support.viewed", entity_type: "support_access",
      entity_id: grant.id, after_data: { staff: user.email, reason: grant.reason },
    }).then(({ error }) => { if (error) console.error(JSON.stringify({ level: "error", msg: "tenant audit write failed", error: error.message })); }),
  ]);

  return (
    <>
      {back}
      <PageHeader title={`${t.display_name}: support view`} description={<>Read-only · access ends {formatDateTime(grant.expires_at)} · {grant.reason}</>} />
      <Alert tone="info" title="What you can see"><Lock className="mr-1 inline size-3.5" />Setup and order status only. Customer names, phone numbers, notes, payment references and secrets are never shown here.</Alert>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Branches" value={String(branches.data?.length ?? 0)} />
        <StatCard label="Menu items" value={String(products.count ?? 0)} />
        <StatCard label="Active staff" value={String(staff.count ?? 0)} />
        <StatCard label="Active tables" value={String(tables.count ?? 0)} />
        <StatCard label="Orders, last 7 days" value={String(week.count ?? 0)} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Business setup</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p><span className="text-ink-500">Name:</span> {profile.data?.display_name ?? "—"} · {profile.data?.city ?? "—"}</p>
            <p><span className="text-ink-500">Timezone / currency:</span> {profile.data?.timezone} / {profile.data?.currency}</p>
            <p><span className="text-ink-500">Branches:</span> {(branches.data ?? []).map((b) => `${b.name}${b.is_active ? "" : " (inactive)"}`).join(", ") || "—"}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>WhatsApp</CardTitle><CardDescription>Connection health, no message content</CardDescription></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p><span className="text-ink-500">Mode:</span> {wa.data?.mode ?? "off"} · <span className="text-ink-500">connection:</span> {wa.data?.connection_state ?? "unknown"}</p>
            <p><span className="text-ink-500">Failed messages, last 7 days:</span> {notif.count ?? 0}</p>
            {wa.data?.last_error && <p className="text-danger-600">Last error: {wa.data.last_error}</p>}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader><CardTitle>Latest orders</CardTitle></CardHeader>
        {orders.data?.length ? (
          <Table>
            <THead><TR><TH>#</TH><TH>Placed</TH><TH>Source</TH><TH>Status</TH><TH>Payment</TH><TH className="text-right">Total</TH></TR></THead>
            <TBody>{orders.data.map((o) => (
              <TR key={`${o.business_date}-${o.order_number}`}>
                <TD className="tabular-nums">{o.order_number}</TD><TD>{formatDateTime(o.created_at)}</TD>
                <TD>{o.source} · {o.order_type.replace(/_/g, " ")}</TD><TD>{o.status.replace(/_/g, " ")}</TD><TD>{o.payment_status}</TD>
                <TD className="text-right tabular-nums">{formatMoney(o.total_minor, o.currency)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        ) : <CardContent className="text-sm text-ink-500">No orders yet.</CardContent>}
      </Card>
    </>
  );
}
