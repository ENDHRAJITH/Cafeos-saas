import { Suspense } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { FormShell, TextField } from "@/components/form-kit";
import { LineEditor } from "@/components/inventory/line-editor";
import { requireStaff } from "@/lib/auth/tenant";
import { loadIngredientOptions, loadUnits, pickBranch, staffBranches } from "@/lib/inventory/server";
import { ADJUSTMENT_KINDS, type AdjustmentKind } from "@/domain/inventory/inventory";
import { postAdjustment } from "../actions";

export default function AdjustPage({ params, searchParams }: PageProps<"/t/[tenant]/inventory/adjust">) {
  return (
    <div className="max-w-4xl space-y-6">
      <Suspense fallback={<PageSkeleton />}><Adjust params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

const HELP: Record<AdjustmentKind, { title: string; text: string; qty: string }> = {
  stock_count: { title: "Count stock", text: "Enter what is on the shelf now. The difference from the system stock is saved as an adjustment.", qty: "Counted" },
  wastage: { title: "Record wastage", text: "Spilled, burnt or thrown away. The quantity is taken off stock.", qty: "Wasted" },
  damage: { title: "Record damaged stock", text: "Broken or unusable items. The quantity is taken off stock.", qty: "Damaged" },
  expiry: { title: "Record expired stock", text: "Past its date and thrown away. The quantity is taken off stock.", qty: "Expired" },
  correction: { title: "Stock correction", text: "Fix a mistake: use 2 to add, -2 to remove. Prefer a stock count when you can.", qty: "Change (+/−)" },
};

async function Adjust({ params, searchParams }: Pick<PageProps<"/t/[tenant]/inventory/adjust">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "inventory.manage");
  const branches = await staffBranches(ctx);
  const branch = pickBranch(branches, sp.branch);
  if (!branch) return <Alert tone="warning">You don&apos;t have access to any branch.</Alert>;
  const kind = (typeof sp.kind === "string" && sp.kind in ADJUSTMENT_KINDS ? sp.kind : "stock_count") as AdjustmentKind;
  const [ingredients, units] = await Promise.all([loadIngredientOptions(ctx, branch.id), loadUnits(ctx)]);
  const h = HELP[kind];
  // A stock count starts with every ingredient listed, so nothing is forgotten.
  const initial = kind === "stock_count" ? ingredients.map((i) => ({ ingredientId: i.id, qty: "", unitId: i.unitId })) : [];

  return (
    <>
      <PageHeader title={h.title} description={`${branch.name} · ${h.text}`} />
      <nav className="flex flex-wrap gap-2 text-sm">
        {(Object.keys(ADJUSTMENT_KINDS) as AdjustmentKind[]).map((k) => (
          <Link key={k} href={`/t/${slug}/inventory/adjust?kind=${k}&branch=${branch.id}`}
            className={k === kind ? "rounded-full bg-brand-700 px-3 py-1 text-white" : "rounded-full bg-cream-100 px-3 py-1 text-brand-800"}>{ADJUSTMENT_KINDS[k]}</Link>
        ))}
      </nav>
      {ingredients.length === 0 ? (
        <Alert tone="info">Add ingredients first on the <Link className="underline" href={`/t/${slug}/inventory/ingredients`}>Ingredients</Link> page.</Alert>
      ) : (
        <Card>
          <CardContent className="pt-5">
            <FormShell action={postAdjustment.bind(null, slug)} submitLabel={`Save ${ADJUSTMENT_KINDS[kind].toLowerCase()}`}>
              <input type="hidden" name="branchId" value={branch.id} />
              <input type="hidden" name="kind" value={kind} />
              <LineEditor key={kind} ingredients={ingredients} units={units} columns={["qty", "reason"]} qtyLabel={h.qty} initial={initial} showStock
                addLabel="Add ingredient" />
              {kind === "stock_count" && <p className="text-xs text-ink-500">Leave a line empty or remove it to skip that ingredient.</p>}
              <TextField name="notes" label="Note (optional)" maxLength={300} placeholder={kind === "stock_count" ? "Monday morning count" : "What happened"} />
            </FormShell>
          </CardContent>
        </Card>
      )}
    </>
  );
}
