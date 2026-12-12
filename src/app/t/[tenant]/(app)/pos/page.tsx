import { Suspense } from "react";
import Link from "next/link";
import { Store } from "lucide-react";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { requireStaff } from "@/lib/auth/tenant";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { loadBranchCatalogue } from "@/lib/ordering/catalogue";
import { cn } from "@/lib/utils";
import { loadBranchScope, naturalSort } from "../tables/data";
import { PosApp } from "./pos-app";

export default function PosPage({ params, searchParams }: PageProps<"/t/[tenant]/pos">) {
  return <Suspense fallback={<PageSkeleton />}><Pos params={params} searchParams={searchParams} /></Suspense>;
}

async function Pos({ params, searchParams }: Pick<PageProps<"/t/[tenant]/pos">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "pos.use");
  const { branches, branch } = await loadBranchScope(ctx, sp.b);
  if (!branch || !ctx.tenant.dataPlane) {
    return <Card><EmptyState icon={Store} title="No active branch" description="Bills belong to a branch you have access to." /></Card>;
  }
  const { data: b } = await ctx.db.from("branches").select("timezone").eq("id", branch.id).maybeSingle();
  // Catalogue with the service role, after requireStaff: the same prices the server will charge.
  const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
  const [cat, tables] = await Promise.all([
    loadBranchCatalogue(admin, ctx.tenant.id, branch.id, b?.timezone ?? null),
    ctx.can("tables.view")
      ? ctx.db.from("restaurant_tables").select("id, label, status").eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).eq("is_active", true)
      : Promise.resolve({ data: [] as { id: string; label: string; status: string }[] }),
  ]);

  return (
    <div className="space-y-3">
      {branches.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {branches.map((x) => (
            <Link key={x.id} href={`/t/${slug}/pos?b=${x.id}`}
              className={cn("rounded-full px-3 py-1 text-sm", x.id === branch.id ? "bg-brand-700 text-white" : "bg-cream-100 text-brand-800")}>{x.name}</Link>
          ))}
        </div>
      )}
      <PosApp
        key={branch.id}
        slug={slug}
        branchId={branch.id}
        branchName={branch.name}
        currency={cat.currency}
        settings={cat.settings}
        categories={cat.menu.categories}
        tables={naturalSort((tables.data ?? []) as { id: string; label: string; status: string }[])}
        canPay={ctx.can("payments.record_manual") && ctx.can("orders.create")}
        canCreate={ctx.can("orders.create")}
      />
    </div>
  );
}
