import { Suspense } from "react";
import Link from "next/link";
import { Boxes } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ActionButton } from "@/components/action-button";
import { CheckboxField, FormShell, SelectField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { loadUnits } from "@/lib/inventory/server";
import { formatMoney } from "@/domain/money";
import { formatQty, INGREDIENT_CATEGORIES } from "@/domain/inventory/inventory";
import { InventoryTabs } from "../inventory-tabs";
import { archiveIngredient, saveIngredient } from "../actions";

export default function IngredientsPage({ params, searchParams }: PageProps<"/t/[tenant]/inventory/ingredients">) {
  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Inventory" description="Everything you buy and use: ingredients, packaging, consumables." />
      <Suspense fallback={<PageSkeleton />}><Ingredients params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Row = {
  id: string; name: string; sku: string | null; category: keyof typeof INGREDIENT_CATEGORIES; unit_id: string; min_stock: number;
  reorder_qty: number | null; last_cost_minor: number | null; default_supplier_id: string | null; is_perishable: boolean; is_active: boolean;
  units: { code: string } | null; suppliers: { name: string } | null;
};

async function Ingredients({ params, searchParams }: Pick<PageProps<"/t/[tenant]/inventory/ingredients">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "inventory.view");
  const [{ data, error }, units, { data: suppliers }] = await Promise.all([
    ctx.db.from("ingredients").select(`id, name, sku, category, unit_id, min_stock, reorder_qty, last_cost_minor, default_supplier_id, is_perishable, is_active,
        units ( code ), suppliers!ingredients_default_supplier_fk ( name )`)
      .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("name").returns<Row[]>(),
    loadUnits(ctx),
    ctx.can("suppliers.view")
      ? ctx.db.from("suppliers").select("id, name").eq("tenant_id", ctx.tenant.id).is("deleted_at", null).eq("is_active", true).order("name")
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ]);
  if (error) return <Alert tone="danger">Ingredients could not be loaded.</Alert>;
  const rows = data ?? [];
  const can = ctx.can("inventory.manage");
  const editing = typeof sp.edit === "string" ? rows.find((r) => r.id === sp.edit) ?? null : null;
  const unitOptions = units.map((u) => ({ value: u.id, label: `${u.name} (${u.code})` }));
  const supplierOptions = (suppliers ?? []).map((s) => ({ value: s.id, label: s.name }));
  const catOptions = Object.entries(INGREDIENT_CATEGORIES).map(([value, label]) => ({ value, label }));

  return (
    <div className="space-y-4">
      <InventoryTabs slug={slug} active="ingredients" />
      {can && (
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{editing ? `Edit ${editing.name}` : "Add an ingredient"}</CardTitle>
            {editing && <Link href={`/t/${slug}/inventory/ingredients`} className="text-sm text-brand-700 hover:underline">Cancel</Link>}
          </CardHeader>
          <CardContent>
            <FormShell key={editing?.id ?? "new"} action={saveIngredient.bind(null, slug, editing?.id ?? null)} submitLabel={editing ? "Save" : "Add ingredient"}
              className="grid gap-4 sm:grid-cols-3">
              <TextField name="name" label="Name" defaultValue={editing?.name} maxLength={80} placeholder="Milk" />
              <SelectField name="unitId" label="Stock unit" defaultValue={editing?.unit_id ?? units.find((u) => u.code === "kg")?.id} options={unitOptions}
                hint="Stock is kept in this unit; recipes and deliveries can use g/ml/dozen and are converted." />
              <SelectField name="category" label="Type" defaultValue={editing?.category ?? "ingredient"} options={catOptions} />
              <TextField name="minStock" label="Minimum stock" defaultValue={editing ? String(editing.min_stock) : "0"} inputMode="decimal" hint="Shown as low at or below this" />
              <TextField name="reorderQty" label="Usual reorder quantity" defaultValue={editing?.reorder_qty != null ? String(editing.reorder_qty) : ""} inputMode="decimal" />
              <TextField name="cost" label="Cost per stock unit ₹ (optional)" defaultValue={editing?.last_cost_minor != null ? String(editing.last_cost_minor / 100) : ""} inputMode="decimal"
                hint="Updated automatically from deliveries" />
              <SelectField name="defaultSupplierId" label="Usual supplier" defaultValue={editing?.default_supplier_id ?? ""} placeholder="—" options={supplierOptions} />
              <TextField name="sku" label="Code / SKU (optional)" defaultValue={editing?.sku} maxLength={40} />
              <div className="space-y-2 self-end pb-2">
                <CheckboxField name="isPerishable" label="Perishable" defaultChecked={editing?.is_perishable ?? false} />
                <CheckboxField name="isActive" label="In use" defaultChecked={editing?.is_active ?? true} />
              </div>
            </FormShell>
          </CardContent>
        </Card>
      )}

      <Card>
        {rows.length === 0 ? (
          <EmptyState icon={Boxes} title="No ingredients yet" description="Add what you buy: milk, coffee beans, buns, cups. Then count your stock once." />
        ) : (
          <Table>
            <THead><TR><TH>Ingredient</TH><TH>Unit</TH><TH className="text-right">Minimum</TH><TH className="text-right">Cost / unit</TH><TH>Supplier</TH>{can && <TH />}</TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD><span className="font-medium text-ink-900">{r.name}</span>
                    <div className="flex gap-1 text-xs text-ink-500">{INGREDIENT_CATEGORIES[r.category]}{r.is_perishable && " · perishable"}{!r.is_active && <Badge>Not in use</Badge>}</div></TD>
                  <TD>{r.units?.code}</TD>
                  <TD className="text-right tabular-nums">{formatQty(Number(r.min_stock), r.units?.code)}</TD>
                  <TD className="text-right tabular-nums">{r.last_cost_minor != null ? formatMoney(r.last_cost_minor) : "—"}</TD>
                  <TD className="text-ink-500">{r.suppliers?.name ?? "—"}</TD>
                  {can && (
                    <TD className="text-right">
                      <span className="inline-flex gap-1">
                        <Link href={`/t/${slug}/inventory/ingredients?edit=${r.id}`} className="px-2 py-1 text-sm text-brand-700 hover:underline">Edit</Link>
                        <ActionButton size="sm" variant="ghost" action={archiveIngredient.bind(null, slug, r.id)} confirm={`Archive “${r.name}”?`}>Archive</ActionButton>
                      </span>
                    </TD>
                  )}
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
