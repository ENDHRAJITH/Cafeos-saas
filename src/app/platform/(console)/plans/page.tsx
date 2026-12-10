import { Suspense } from "react";
import Link from "next/link";
import { CreditCard, Plus } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Alert } from "@/components/ui/alert";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { formatMoney } from "@/domain/money";
import { INFRASTRUCTURE_LABEL, type InfrastructureModel } from "@/domain/plans/features";

export default function PlansPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Subscription plans" description="Prices, limits and features are data — changes apply to new subscriptions."
        actions={<Link href="/platform/plans/new" className={buttonVariants()}><Plus />New plan</Link>} />
      <Suspense fallback={<PageSkeleton />}><Plans /></Suspense>
    </div>
  );
}

async function Plans() {
  await requirePlatformUser();
  const db = await controlPlaneSession();
  const { data, error } = await db.from("subscription_plans").select("*").order("sort_order");
  if (error) throw new Error(error.message);
  const unpriced = (data ?? []).filter((p) => p.is_active && !p.price_monthly_minor && !p.price_annual_minor);
  return (
    <>
      {unpriced.length > 0 && (
        <Alert tone="warning" title="Plans without a price">
          {unpriced.map((p) => p.name).join(", ")} {unpriced.length === 1 ? "has" : "have"} a price of zero. Set real prices before launch.
        </Alert>
      )}
      <Card>
        {data?.length ? (
          <Table>
            <THead><TR><TH>Plan</TH><TH>Infrastructure</TH><TH>Monthly</TH><TH>Annual</TH><TH>Trial</TH><TH>Status</TH></TR></THead>
            <TBody>
              {data.map((p) => (
                <TR key={p.id}>
                  <TD><Link href={`/platform/plans/${p.id}`} className="font-medium text-ink-900 hover:underline">{p.name}</Link><div className="text-xs text-ink-500">{p.code} · {p.features.length} features</div></TD>
                  <TD className="text-xs">{INFRASTRUCTURE_LABEL[p.infrastructure_model as InfrastructureModel]}</TD>
                  <TD>{p.price_monthly_minor === null ? "—" : formatMoney(p.price_monthly_minor, p.currency)}</TD>
                  <TD>{p.price_annual_minor === null ? "—" : formatMoney(p.price_annual_minor, p.currency)}</TD>
                  <TD>{p.trial_days} days</TD>
                  <TD className="space-x-1">{p.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}{p.is_public && <Badge tone="info">Public</Badge>}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        ) : <EmptyState icon={CreditCard} title="No plans" />}
      </Card>
    </>
  );
}
