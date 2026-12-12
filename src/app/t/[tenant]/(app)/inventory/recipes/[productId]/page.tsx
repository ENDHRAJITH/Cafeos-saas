import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { FormShell, TextField } from "@/components/form-kit";
import { LineEditor } from "@/components/inventory/line-editor";
import { requireStaff } from "@/lib/auth/tenant";
import { loadIngredientOptions, loadUnits } from "@/lib/inventory/server";
import { formatMoney } from "@/domain/money";
import { foodCostBps } from "@/domain/inventory/inventory";
import { formatDateTime } from "@/lib/utils";
import { saveRecipe } from "../../actions";

export default function RecipePage({ params, searchParams }: PageProps<"/t/[tenant]/inventory/recipes/[productId]">) {
  return (
    <div className="max-w-5xl space-y-6">
      <Suspense fallback={<PageSkeleton />}><Recipe params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Rec = { id: string; version: number; yield_qty: number; notes: string | null; created_at: string; is_current: boolean;
  recipe_ingredients: { ingredient_id: string; quantity: number; unit_id: string; wastage_bps: number }[] };

async function Recipe({ params, searchParams }: Pick<PageProps<"/t/[tenant]/inventory/recipes/[productId]">, "params" | "searchParams">) {
  const { tenant: slug, productId } = await params;
  const sp = await searchParams;
  if (!UUID.test(productId)) notFound();
  const variantId = typeof sp.variant === "string" && UUID.test(sp.variant) ? sp.variant : null;
  const ctx = await requireStaff(slug, "inventory.view");
  const { data: p } = await ctx.db.from("products").select("id, name, base_price_minor, product_variants ( id, name, price_minor, is_active )")
    .eq("tenant_id", ctx.tenant.id).eq("id", productId).is("deleted_at", null).maybeSingle<{ id: string; name: string; base_price_minor: number; product_variants: { id: string; name: string; price_minor: number; is_active: boolean }[] }>();
  if (!p) notFound();
  const variant = variantId ? p.product_variants.find((v) => v.id === variantId) ?? null : null;
  if (variantId && !variant) notFound();

  let rq = ctx.db.from("recipes").select("id, version, yield_qty, notes, created_at, is_current, recipe_ingredients ( ingredient_id, quantity, unit_id, wastage_bps )")
    .eq("tenant_id", ctx.tenant.id).eq("product_id", productId).order("version", { ascending: false }).limit(10);
  rq = variantId ? rq.eq("variant_id", variantId) : rq.is("variant_id", null);
  const [{ data: recs, error }, ingredients, units, { data: cost }] = await Promise.all([
    rq.returns<Rec[]>(), loadIngredientOptions(ctx), loadUnits(ctx),
    (variantId ? ctx.db.from("recipe_costs").select("cost_minor, has_missing_costs").eq("product_id", productId).eq("variant_id", variantId)
      : ctx.db.from("recipe_costs").select("cost_minor, has_missing_costs").eq("product_id", productId).is("variant_id", null)).maybeSingle(),
  ]);
  if (error) return <Alert tone="danger">The recipe could not be loaded.</Alert>;
  const current = (recs ?? []).find((r) => r.is_current) ?? null;
  const price = variant?.price_minor ?? p.base_price_minor;
  const pct = cost ? foodCostBps(Number(cost.cost_minor), price) : null;
  const can = ctx.can("recipes.manage");
  const sizes = p.product_variants.filter((v) => v.is_active);

  return (
    <>
      <Link href={`/t/${slug}/inventory/recipes`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:underline"><ArrowLeft className="size-4" />Recipes</Link>
      <PageHeader title={`Recipe: ${p.name}${variant ? ` · ${variant.name}` : ""}`}
        description={sizes.length && !variant ? "This recipe is used for every size unless a size has its own." : "Quantities for one portion (or for the yield below)."} />
      {sizes.length > 0 && (
        <nav className="flex flex-wrap gap-2 text-sm">
          <Link href={`/t/${slug}/inventory/recipes/${p.id}`} className={!variant ? "rounded-full bg-brand-700 px-3 py-1 text-white" : "rounded-full bg-cream-100 px-3 py-1 text-brand-800"}>All sizes</Link>
          {sizes.map((v) => (
            <Link key={v.id} href={`/t/${slug}/inventory/recipes/${p.id}?variant=${v.id}`}
              className={variant?.id === v.id ? "rounded-full bg-brand-700 px-3 py-1 text-white" : "rounded-full bg-cream-100 px-3 py-1 text-brand-800"}>{v.name} only</Link>
          ))}
        </nav>
      )}
      {cost && (
        <Alert tone={pct !== null && pct > 4000 ? "warning" : "info"}>
          Food cost {formatMoney(Number(cost.cost_minor))} per portion · price {formatMoney(price)}{pct !== null && ` · ${(pct / 100).toFixed(1)}% food cost`}
          {cost.has_missing_costs && " · some ingredients have no purchase price yet"}
        </Alert>
      )}
      <Card>
        <CardContent className="pt-5">
          {ingredients.length === 0 ? (
            <Alert tone="info">Add ingredients first on the <Link className="underline" href={`/t/${slug}/inventory/ingredients`}>Ingredients</Link> page.</Alert>
          ) : (
            <FormShell action={saveRecipe.bind(null, slug, p.id)} disabled={!can} submitLabel="Save recipe">
              <input type="hidden" name="variantId" value={variantId ?? ""} />
              <LineEditor key={current?.id ?? "new"} ingredients={ingredients} units={units} columns={["qty", "unit", "wastage"]}
                initial={(current?.recipe_ingredients ?? []).map((l) => ({ ingredientId: l.ingredient_id, qty: String(Number(l.quantity)), unitId: l.unit_id, wastage: l.wastage_bps ? String(l.wastage_bps / 100) : "" }))} />
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField name="yieldQty" label="Makes (portions)" defaultValue={current ? String(Number(current.yield_qty)) : "1"} inputMode="decimal"
                  hint="For batch recipes, e.g. a sauce that makes 20 portions" />
                <TextField name="notes" label="Note (optional)" defaultValue={current?.notes} maxLength={300} />
              </div>
              <p className="text-xs text-ink-500">Saving creates a new version; old versions stay for history. Remove every line and save to stop using stock for this item.</p>
            </FormShell>
          )}
        </CardContent>
      </Card>
      {(recs ?? []).length > 1 && (
        <Card>
          <CardHeader><CardTitle>Versions</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            {(recs ?? []).map((r) => <p key={r.id}>v{r.version} · {formatDateTime(r.created_at)} · {r.recipe_ingredients.length} ingredients{r.is_current && " · current"}</p>)}
          </CardContent>
        </Card>
      )}
    </>
  );
}
