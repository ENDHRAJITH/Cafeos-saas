import { Suspense } from "react";
import Link from "next/link";
import { ImageOff, Plus, UtensilsCrossed } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import { ActionButton } from "@/components/action-button";
import { formatMoney } from "@/domain/money";
import { requireStaff } from "@/lib/auth/tenant";
import { menuImageUrl } from "@/lib/media";
import { cn } from "@/lib/utils";
import { setProductAvailable } from "./actions";
import { FoodTypeMark, MenuTabs } from "./menu-ui";

export default function MenuPage({ params, searchParams }: PageProps<"/t/[tenant]/menu">) {
  return (
    <div className="max-w-6xl space-y-6">
      <Suspense fallback={<PageSkeleton />}><Menu params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Cat = { id: string; name: string; parent_id: string | null; is_active: boolean; sort_order: number };
type Prod = {
  id: string; name: string; category_id: string; base_price_minor: number; food_type: string; image_path: string | null;
  is_available: boolean; is_featured: boolean; product_variants: { id: string; is_active: boolean }[];
};

async function Menu({ params, searchParams }: Pick<PageProps<"/t/[tenant]/menu">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "menu.view");
  const filter = typeof sp.c === "string" ? sp.c : null;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 60) : "";

  let products = ctx.db.from("products")
    .select("id, name, category_id, base_price_minor, food_type, image_path, is_available, is_featured, product_variants ( id, is_active )")
    .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("sort_order").order("name").limit(500);
  if (filter) products = products.eq("category_id", filter);
  if (q) products = products.ilike("name", `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);

  const [{ data: cats }, { data: prods }] = await Promise.all([
    ctx.db.from("categories").select("id, name, parent_id, is_active, sort_order").eq("tenant_id", ctx.tenant.id).is("deleted_at", null)
      .order("sort_order").order("name").returns<Cat[]>(),
    products.returns<Prod[]>(),
  ]);
  const categories = cats ?? [];
  const items = prods ?? [];
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const can = ctx.can("menu.manage");
  const dpUrl = ctx.tenant.dataPlane!.url;
  const limit = ctx.plan.limits.products;

  return (
    <>
      <PageHeader
        title="Menu"
        description={limit != null ? `Your plan includes up to ${limit} items.` : "Items, prices, photos and availability."}
        actions={can && categories.length > 0 && (
          <Link href={`/t/${slug}/menu/products/new${filter ? `?c=${filter}` : ""}`} className={buttonVariants()}><Plus />Add item</Link>
        )}
      />
      <MenuTabs slug={slug} active="items" />

      {categories.length === 0 ? (
        <Card>
          <EmptyState icon={UtensilsCrossed} title="Start with a category"
            description="Group your menu into categories like Coffee, Burgers or Desserts, then add items."
            action={can && <Link href={`/t/${slug}/menu/categories`} className={buttonVariants()}>Create a category</Link>} />
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <FilterPill href={`/t/${slug}/menu`} active={!filter}>All</FilterPill>
            {categories.map((c) => (
              <FilterPill key={c.id} href={`/t/${slug}/menu?c=${c.id}`} active={filter === c.id}>
                {c.parent_id ? `↳ ${c.name}` : c.name}{!c.is_active && " (hidden)"}
              </FilterPill>
            ))}
            <form className="ml-auto" action={`/t/${slug}/menu`}>
              {filter && <input type="hidden" name="c" value={filter} />}
              <input name="q" defaultValue={q} placeholder="Search items" aria-label="Search items"
                className="h-9 w-48 rounded-lg border border-ink-200 bg-surface px-3 text-sm outline-none focus:border-brand-500" />
            </form>
          </div>
          <Card>
            {items.length === 0 ? (
              <EmptyState icon={UtensilsCrossed} title={q ? "No items match your search" : "No items here yet"}
                action={can && !q && <Link href={`/t/${slug}/menu/products/new${filter ? `?c=${filter}` : ""}`} className={buttonVariants({ variant: "secondary" })}>Add an item</Link>} />
            ) : (
              <Table>
                <THead><TR><TH className="w-14" /><TH>Item</TH><TH>Category</TH><TH className="text-right">Price</TH><TH>Status</TH>{can && <TH className="text-right">Quick action</TH>}</TR></THead>
                <TBody>
                  {items.map((p) => {
                    const img = menuImageUrl(dpUrl, p.image_path, "thumb");
                    const sizes = p.product_variants.filter((v) => v.is_active).length;
                    return (
                      <TR key={p.id}>
                        <TD className="py-2">
                          {img
                            // eslint-disable-next-line @next/next/no-img-element -- tenant storage hosts vary per data plane
                            ? <img src={img} alt="" className="size-10 rounded-md object-cover" loading="lazy" />
                            : <div className="grid size-10 place-items-center rounded-md bg-ink-50 text-ink-300"><ImageOff className="size-4" /></div>}
                        </TD>
                        <TD>
                          <Link href={`/t/${slug}/menu/products/${p.id}`} className="flex items-center gap-2 font-medium text-ink-900 hover:underline">
                            <FoodTypeMark type={p.food_type} />{p.name}
                          </Link>
                          {(sizes > 0 || p.is_featured) && (
                            <p className="mt-0.5 pl-5 text-xs text-ink-500">{[sizes > 0 && `${sizes} size${sizes === 1 ? "" : "s"}`, p.is_featured && "Featured"].filter(Boolean).join(" · ")}</p>
                          )}
                        </TD>
                        <TD>{catName.get(p.category_id) ?? "—"}</TD>
                        <TD className="text-right tabular-nums">{formatMoney(p.base_price_minor)}</TD>
                        <TD>{p.is_available ? <Badge tone="success">Available</Badge> : <Badge tone="warning">Sold out</Badge>}</TD>
                        {can && (
                          <TD className="text-right">
                            <ActionButton size="sm" variant="ghost" action={setProductAvailable.bind(null, slug, p.id, !p.is_available)}>
                              {p.is_available ? "Mark sold out" : "Back in stock"}
                            </ActionButton>
                          </TD>
                        )}
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            )}
          </Card>
        </>
      )}
    </>
  );
}

function FilterPill({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link href={href} aria-current={active ? "true" : undefined}
      className={cn("rounded-full border px-3 py-1 text-sm", active ? "border-primary bg-primary text-white" : "border-ink-200 bg-surface text-ink-700 hover:border-ink-300")}>
      {children}
    </Link>
  );
}
