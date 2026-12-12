import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, Boxes, ClipboardCheck, PackagePlus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CheckboxField, FormShell, SelectField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { pickBranch, staffBranches } from "@/lib/inventory/server";
import { formatMoney } from "@/domain/money";
import { formatQty, INGREDIENT_CATEGORIES, stockValue } from "@/domain/inventory/inventory";
import { BranchPicker, InventoryTabs } from "./inventory-tabs";
import { saveInventorySettings } from "./actions";

export default function InventoryPage({ params, searchParams }: PageProps<"/t/[tenant]/inventory">) {
  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Inventory" description="Live stock per branch. Sales take ingredients off by recipe; deliveries add them back." />
      <Suspense fallback={<PageSkeleton />}><Stock params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Level = {
  ingredient_id: string; name: string; category: keyof typeof INGREDIENT_CATEGORIES; quantity: number; min_stock: number;
  reorder_qty: number | null; last_cost_minor: number | null; is_low: boolean; is_active: boolean; units: { code: string } | null;
};

async function Stock({ params, searchParams }: Pick<PageProps<"/t/[tenant]/inventory">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "inventory.view");
  const branches = await staffBranches(ctx);
  const branch = pickBranch(branches, sp.branch);
  if (!branch) return <Alert tone="warning">You don&apos;t have access to any branch.</Alert>;
  const lowOnly = sp.low === "1";

  const [{ data, error }, { data: bp }] = await Promise.all([
    ctx.db.from("ingredient_stock_levels")
      .select("ingredient_id, name, category, quantity, min_stock, reorder_qty, last_cost_minor, is_low, is_active, units ( code )")
      .eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).eq("is_active", true).order("name").returns<Level[]>(),
    ctx.db.from("business_profile").select("inventory_deduction_stage, allow_negative_stock").eq("tenant_id", ctx.tenant.id).maybeSingle(),
  ]);
  if (error) return <Alert tone="danger">Stock could not be loaded.</Alert>;
  const rows = (data ?? []).map((r) => ({ ...r, quantity: Number(r.quantity), min_stock: Number(r.min_stock) }));
  const low = rows.filter((r) => r.is_low);
  const value = rows.reduce((s, r) => s + stockValue(r.quantity, r.last_cost_minor), 0);
  const shown = lowOnly ? low : rows;
  const can = ctx.can("inventory.manage");
  const saved = typeof sp.saved === "string" ? sp.saved.slice(0, 40) : null;
  const base = `/t/${slug}/inventory`;

  return (
    <div className="space-y-4">
      <InventoryTabs slug={slug} active="stock" branch={branch.id} />
      <BranchPicker base={base} branches={branches} current={branch.id} />
      {saved && <Alert tone="success">{saved} saved. Stock is updated.</Alert>}
      {bp?.inventory_deduction_stage === "disabled" && (
        <Alert tone="warning" title="Sales don't use stock yet">Turn on automatic deduction below so every bill takes its ingredients off.</Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Ingredients tracked" value={String(rows.length)} icon={Boxes} />
        <StatCard label="Low stock" value={String(low.length)} icon={AlertTriangle} hint={low.length ? "At or below the minimum" : "All above minimum"} />
        <StatCard label="Stock value" value={formatMoney(value)} hint="At last purchase price" />
      </div>

      {can && (
        <div className="flex flex-wrap gap-2">
          <Link href={`${base}/adjust?kind=stock_count&branch=${branch.id}`} className={buttonVariants()}><ClipboardCheck />Count stock</Link>
          <Link href={`${base}/adjust?kind=wastage&branch=${branch.id}`} className={buttonVariants({ variant: "secondary" })}><Trash2 />Record wastage</Link>
          {ctx.can("purchases.manage") && <Link href={`/t/${slug}/purchases/receive?branch=${branch.id}`} className={buttonVariants({ variant: "secondary" })}><PackagePlus />Receive goods</Link>}
          <Link href={`${base}/adjust?kind=correction&branch=${branch.id}`} className={buttonVariants({ variant: "ghost" })}>Correction</Link>
        </div>
      )}

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle>{lowOnly ? "Low stock — reorder list" : "Stock levels"}</CardTitle>
          <Link href={lowOnly ? `${base}?branch=${branch.id}` : `${base}?branch=${branch.id}&low=1`} className="text-sm text-brand-700 hover:underline">
            {lowOnly ? "Show all" : `Show low stock only (${low.length})`}
          </Link>
        </CardHeader>
        {shown.length === 0 ? (
          <EmptyState icon={Boxes} title={lowOnly ? "Nothing is low" : "No ingredients yet"}
            description={lowOnly ? "Every ingredient is above its minimum." : "Add ingredients (milk, coffee beans, buns…) then count your stock once to start."}
            action={!lowOnly && can && <Link href={`${base}/ingredients`} className={buttonVariants()}>Add ingredients</Link>} />
        ) : (
          <Table>
            <THead><TR><TH>Ingredient</TH><TH className="text-right">In stock</TH><TH className="text-right">Minimum</TH><TH className="text-right">Value</TH><TH>Status</TH></TR></THead>
            <TBody>
              {shown.map((r) => (
                <TR key={r.ingredient_id}>
                  <TD><Link href={`${base}/history?branch=${branch.id}&ingredient=${r.ingredient_id}`} className="font-medium text-ink-900 hover:underline">{r.name}</Link>
                    <div className="text-xs text-ink-500">{INGREDIENT_CATEGORIES[r.category]}</div></TD>
                  <TD className={`text-right tabular-nums ${r.quantity < 0 ? "text-danger-700" : ""}`}>{formatQty(r.quantity, r.units?.code)}</TD>
                  <TD className="text-right tabular-nums text-ink-500">{formatQty(r.min_stock, r.units?.code)}</TD>
                  <TD className="text-right tabular-nums">{r.last_cost_minor ? formatMoney(stockValue(r.quantity, r.last_cost_minor)) : "—"}</TD>
                  <TD>{r.quantity < 0 ? <Badge tone="danger">Below zero</Badge> : r.is_low ? <Badge tone="warning">Low{r.reorder_qty ? ` · reorder ${formatQty(Number(r.reorder_qty), r.units?.code)}` : ""}</Badge> : <Badge tone="success">OK</Badge>}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>

      {can && ctx.can("settings.manage") && (
        <Card>
          <CardHeader><CardTitle>Inventory settings</CardTitle></CardHeader>
          <CardContent>
            <FormShell action={saveInventorySettings.bind(null, slug)} className="grid gap-4 sm:grid-cols-2">
              <SelectField name="stage" label="Take ingredients off stock" defaultValue={bp?.inventory_deduction_stage ?? "on_completed"} options={[
                { value: "on_completed", label: "When an order is completed" },
                { value: "on_confirmed", label: "When an order is confirmed (sent to kitchen)" },
                { value: "disabled", label: "Never (stock is only counted by hand)" },
              ]} hint="Uses each item's recipe. Cancelled orders that weren't cooked give the stock back." />
              <CheckboxField name="allowNegative" label="Allow stock to go below zero" defaultChecked={bp?.allow_negative_stock ?? true}
                hint="Keep on so billing never stops if a delivery wasn't entered yet; the stock page shows it in red." />
            </FormShell>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
