import { Suspense } from "react";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { PlanForm } from "../plan-form";

const major = (minor: number | null) => (minor === null ? "" : (minor / 100).toFixed(2));
const lim = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export default function EditPlanPage({ params }: PageProps<"/platform/plans/[id]">) {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="Edit plan" description="Existing subscriptions keep the price they were sold at." />
      <Suspense fallback={<PageSkeleton />}><Edit params={params} /></Suspense>
    </div>
  );
}

async function Edit({ params }: { params: PageProps<"/platform/plans/[id]">["params"] }) {
  await requirePlatformUser(["super_admin", "billing"]);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await controlPlaneSession();
  const { data: p } = await db.from("subscription_plans").select("*").eq("id", id).maybeSingle();
  if (!p) notFound();
  return (
    <PlanForm initial={{
      id: p.id, code: p.code, name: p.name, description: p.description ?? "", tier: p.tier, infrastructureModel: p.infrastructure_model,
      currency: p.currency, priceMonthly: major(p.price_monthly_minor), priceAnnual: major(p.price_annual_minor),
      trialDays: String(p.trial_days), gracePeriodDays: String(p.grace_period_days), features: p.features,
      limitBranches: lim(p.limits?.branches), limitStaff: lim(p.limits?.staff), limitProducts: lim(p.limits?.products), limitTables: lim(p.limits?.tables),
      sortOrder: String(p.sort_order), isPublic: p.is_public, isActive: p.is_active,
    }} />
  );
}
