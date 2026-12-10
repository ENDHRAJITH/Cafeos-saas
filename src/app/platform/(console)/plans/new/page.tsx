import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { requirePlatformUser } from "@/lib/auth/platform";
import { PlanForm } from "../plan-form";

export default function NewPlanPage() {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="New plan" />
      <Suspense fallback={<PageSkeleton />}><Gate /></Suspense>
    </div>
  );
}

async function Gate() {
  await requirePlatformUser(["super_admin", "billing"]);
  return (
    <PlanForm initial={{
      code: "", name: "", description: "", tier: "starter", infrastructureModel: "shared", currency: "INR",
      priceMonthly: "", priceAnnual: "", trialDays: "14", gracePeriodDays: "7", features: ["qr_ordering", "pos", "orders", "menu", "tables"],
      limitBranches: "1", limitStaff: "5", limitProducts: "", limitTables: "", sortOrder: "100", isPublic: true, isActive: true,
    }} />
  );
}
