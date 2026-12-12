import { Suspense } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { requireStaff } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { foodCostBps } from "@/domain/inventory/inventory";
import { InventoryTabs } from "../inventory-tabs";

export default function RecipesPage({ params }: PageProps<"/t/[tenant]/inventory/recipes">) {
  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Inventory" description="What goes into each menu item. Sales use recipes to take stock off and to work out food cost." />
      <Suspense fallback={<PageSkeleton />}><Recipes params={params} /></Suspense>
    </div>
  );
}

type Prod = { id: string; name: string; base_price_minor: number; categories: { name: string } | null; product_variants: { id: string; name: string; price_minor: number; is_active: boolean }[] };
type Cost = { product_id: string; variant_id: string | null; cost_minor: number; has_missing_costs: boolean };

async function Recipes({ params }: { params: PageProps<"/t/[tenant]/inventory/recipes">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "inventory.view");
  const [{ data: prods, error }, { data: costs }] = await Promise.all([
    ctx.db.from("products").select("id, name, base_price_minor, categories ( name ), product_variants ( id, name, price_minor, is_active )")
      .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("name").returns<Prod[]>(),
    ctx.db.from("recipe_costs").select("product_id, variant_id, cost_minor, has_missing_costs").eq("tenant_id", ctx.tenant.id).returns<Cost[]>(),
  ]);
  if (error) return <Alert tone="danger">Recipes could not be loaded.</Alert>;
  const costOf = new Map((costs ?? []).map((c) => [`${c.product_id}:${c.variant_id ?? ""}`, c]));
  const rows = (prods ?? []).flatMap((p) => {
    const sizes = p.product_variants.filter((v) => v.is_active);
    const base = { product: p, variant: null as null | Prod["product_variants"][number], price: sizes.length ? Math.min(...sizes.map((v) => v.price_minor)) : p.base_price_minor };
    const own = sizes.filter((v) => costOf.has(`${p.id}:${v.id}`)).map((v) => ({ product: p, variant: v, price: v.price_minor }));
    return [base, ...own];
  });
  const withRecipe = rows.filter((r) => costOf.has(`${r.product.id}:${r.variant?.id ?? ""}`)).length;

  return (
    <div className="space-y-4">
      <InventoryTabs slug={slug} active="recipes" />
      <p className="text-sm text-ink-700">{withRecipe} of {(prods ?? []).length} items have a recipe. Items without one don&apos;t use stock when sold.</p>
      <Card>
        <Table>
          <THead><TR><TH>Menu item</TH><TH className="text-right">Price</TH><TH className="text-right">Food cost</TH><TH className="text-right">Cost %</TH><TH className="text-right">Margin</TH><TH /></TR></THead>
          <TBody>
            {rows.map((r) => {
              const c = costOf.get(`${r.product.id}:${r.variant?.id ?? ""}`);
              const pct = c ? foodCostBps(Number(c.cost_minor), r.price) : null;
              return (
                <TR key={`${r.product.id}:${r.variant?.id ?? ""}`}>
                  <TD><span className="font-medium text-ink-900">{r.product.name}{r.variant && ` · ${r.variant.name}`}</span>
                    <div className="text-xs text-ink-500">{r.product.categories?.name}</div></TD>
                  <TD className="text-right tabular-nums">{formatMoney(r.price)}</TD>
                  <TD className="text-right tabular-nums">{c ? <>{formatMoney(Number(c.cost_minor))}{c.has_missing_costs && <span title="Some ingredients have no cost yet"> *</span>}</> : "—"}</TD>
                  <TD className="text-right">{pct === null ? "—" : <Badge tone={pct > 4000 ? "danger" : pct > 3000 ? "warning" : "success"}>{(pct / 100).toFixed(1)}%</Badge>}</TD>
                  <TD className="text-right tabular-nums">{c ? formatMoney(r.price - Number(c.cost_minor)) : "—"}</TD>
                  <TD className="text-right">
                    <Link href={`/t/${slug}/inventory/recipes/${r.product.id}${r.variant ? `?variant=${r.variant.id}` : ""}`} className="text-sm text-brand-700 hover:underline">
                      {c ? "Edit recipe" : "Add recipe"}
                    </Link>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </Card>
      <p className="text-xs text-ink-500">Cost % above 30% is amber and above 40% red. * some ingredients have no purchase price yet.</p>
    </div>
  );
}
