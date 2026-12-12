import { Suspense } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { FormShell, SelectField, TextField } from "@/components/form-kit";
import { LineEditor } from "@/components/inventory/line-editor";
import { requireStaff } from "@/lib/auth/tenant";
import { loadIngredientOptions, loadUnits, pickBranch, staffBranches } from "@/lib/inventory/server";
import { receiveGoods } from "../actions";
import { PurchaseTabs } from "../purchase-tabs";

export default function ReceivePage({ params, searchParams }: PageProps<"/t/[tenant]/purchases/receive">) {
  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader title="Purchasing" description="Record a delivery or a quick market purchase without a purchase order. It goes straight into stock." />
      <Suspense fallback={<PageSkeleton />}><Receive params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

async function Receive({ params, searchParams }: Pick<PageProps<"/t/[tenant]/purchases/receive">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "purchases.manage");
  const branches = await staffBranches(ctx);
  const branch = pickBranch(branches, sp.branch);
  if (!branch) return <Alert tone="warning">You don&apos;t have access to any branch.</Alert>;
  const [ingredients, units, { data: suppliers }, { data: open }] = await Promise.all([
    loadIngredientOptions(ctx, branch.id), loadUnits(ctx),
    ctx.db.from("suppliers").select("id, name").eq("tenant_id", ctx.tenant.id).is("deleted_at", null).eq("is_active", true).order("name"),
    ctx.db.from("purchase_orders").select("id, po_number, suppliers ( name )").eq("tenant_id", ctx.tenant.id)
      .in("status", ["approved", "partially_received"]).order("created_at").returns<{ id: string; po_number: string; suppliers: { name: string } | null }[]>(),
  ]);

  return (
    <div className="space-y-4">
      <PurchaseTabs slug={slug} active="receive" />
      {(open ?? []).length > 0 && (
        <Alert tone="info" title="Delivery for a purchase order?">
          Open it to tick off what arrived: {(open ?? []).map((p, i) => (
            <span key={p.id}>{i > 0 && ", "}<Link className="underline" href={`/t/${slug}/purchases/${p.id}`}>{p.po_number} ({p.suppliers?.name})</Link></span>
          ))}
        </Alert>
      )}
      {!suppliers?.length ? (
        <Alert tone="info">Add a supplier first on the <Link className="underline" href={`/t/${slug}/purchases/suppliers`}>Suppliers</Link> page (a “Local market” supplier works for cash purchases).</Alert>
      ) : !ingredients.length ? (
        <Alert tone="info">Add ingredients first on the <Link className="underline" href={`/t/${slug}/inventory/ingredients`}>Ingredients</Link> page.</Alert>
      ) : (
        <Card><CardContent className="pt-5">
          <FormShell action={receiveGoods.bind(null, slug)} submitLabel="Add to stock">
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField name="supplierId" label="Supplier" placeholder="Choose…" options={suppliers.map((s) => ({ value: s.id, label: s.name }))} />
              <SelectField name="branchId" label="Branch" defaultValue={branch.id} options={branches.map((b) => ({ value: b.id, label: b.name }))} />
            </div>
            <LineEditor ingredients={ingredients} units={units} columns={["qty", "unit", "cost", "batch", "expiry"]} showStock />
            <TextField name="notes" label="Note (bill no., paid cash…)" maxLength={500} />
          </FormShell>
        </CardContent></Card>
      )}
    </div>
  );
}
