import { SectionTabs } from "@/components/section-tabs";

export function InventoryTabs({ slug, active, branch }: { slug: string; active: "stock" | "ingredients" | "recipes" | "history"; branch?: string }) {
  const b = branch ? `?branch=${branch}` : "";
  return (
    <SectionTabs label="Inventory sections" active={active} tabs={[
      { key: "stock", href: `/t/${slug}/inventory${b}`, label: "Stock" },
      { key: "ingredients", href: `/t/${slug}/inventory/ingredients`, label: "Ingredients" },
      { key: "recipes", href: `/t/${slug}/inventory/recipes`, label: "Recipes & food cost" },
      { key: "history", href: `/t/${slug}/inventory/history${b}`, label: "Stock history" },
    ]} />
  );
}

export function BranchPicker({ base, branches, current, extra = {} }: { base: string; branches: { id: string; name: string }[]; current: string; extra?: Record<string, string> }) {
  if (branches.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-2" role="navigation" aria-label="Branch">
      {branches.map((b) => {
        const q = new URLSearchParams({ ...extra, branch: b.id });
        return (
          <a key={b.id} href={`${base}?${q}`} aria-current={b.id === current ? "true" : undefined}
            className={b.id === current ? "rounded-full bg-brand-700 px-3 py-1 text-sm text-white" : "rounded-full bg-cream-100 px-3 py-1 text-sm text-brand-800"}>
            {b.name}
          </a>
        );
      })}
    </div>
  );
}
