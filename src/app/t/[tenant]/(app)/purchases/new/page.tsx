import { Suspense } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { requireStaff } from "@/lib/auth/tenant";
import { loadIngredientOptions, loadUnits, staffBranches } from "@/lib/inventory/server";
import { formatQty } from "@/domain/inventory/inventory";
import { savePurchaseOrder } from "../actions";
import { PoForm } from "../po-form";

export default function NewPoPage({ params, searchParams }: PageProps<"/t/[tenant]/purchases/new">) {
  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader title="New purchase order" description="Saved as a draft. Send it for approval, or approve it yourself if you can." />
      <Suspense fallback={<PageSkeleton />}><NewPo params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

async function NewPo({ params, searchParams }: Pick<PageProps<"/t/[tenant]/purchases/new">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "purchases.manage");
  const branches = await staffBranches(ctx);
  const branchId = branches.find((b) => b.id === sp.branch)?.id ?? branches[0]?.id;
  const [ingredients, units, { data: suppliers }, low] = await Promise.all([
    loadIngredientOptions(ctx, branchId), loadUnits(ctx),
    ctx.db.from("suppliers").select("id, name").eq("tenant_id", ctx.tenant.id).is("deleted_at", null).eq("is_active", true).order("name"),
    // "Reorder low stock" pre-fills the lines from the low-stock list.
    sp.from === "low" && branchId
      ? ctx.db.from("ingredient_stock_levels").select("ingredient_id, unit_id, reorder_qty, min_stock, quantity, last_cost_minor, default_supplier_id")
        .eq("tenant_id", ctx.tenant.id).eq("branch_id", branchId).eq("is_low", true).eq("is_active", true)
      : Promise.resolve({ data: [] as { ingredient_id: string; unit_id: string; reorder_qty: number | null; min_stock: number; quantity: number; last_cost_minor: number | null; default_supplier_id: string | null }[] }),
  ]);
  if (!suppliers?.length) {
    return <Alert tone="info">Add a supplier first on the <Link className="underline" href={`/t/${slug}/purchases/suppliers`}>Suppliers</Link> page.</Alert>;
  }
  if (!ingredients.length) {
    return <Alert tone="info">Add ingredients first on the <Link className="underline" href={`/t/${slug}/inventory/ingredients`}>Ingredients</Link> page.</Alert>;
  }
  const lowRows = low.data ?? [];
  const supplierId = lowRows.find((r) => r.default_supplier_id)?.default_supplier_id ?? undefined;
  const lines = lowRows.map((r) => {
    const need = r.reorder_qty ? Number(r.reorder_qty) : Math.max(0, Number(r.min_stock) * 2 - Number(r.quantity));
    return { ingredientId: r.ingredient_id, unitId: r.unit_id, qty: need > 0 ? formatQty(need).replace(/,/g, "") : "",
      cost: r.last_cost_minor ? String(r.last_cost_minor / 100) : "", tax: "" };
  });
  return (
    <>
      {sp.from !== "low" && (
        <p className="text-sm"><Link className="text-brand-700 hover:underline" href={`/t/${slug}/purchases/new?from=low${branchId ? `&branch=${branchId}` : ""}`}>Fill in everything that is low on stock</Link></p>
      )}
      {sp.from === "low" && lines.length === 0 && <Alert tone="success">Nothing is low on stock right now.</Alert>}
      <Card><CardContent className="pt-5">
        <PoForm action={savePurchaseOrder.bind(null, slug, null)} branches={branches} suppliers={suppliers} ingredients={ingredients} units={units}
          values={{ branchId, supplierId, lines }} submitLabel="Save draft" />
      </CardContent></Card>
    </>
  );
}
