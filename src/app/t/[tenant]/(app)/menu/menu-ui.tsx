import Link from "next/link";
import { cn } from "@/lib/utils";

const FOOD_STYLE: Record<string, { cls: string; label: string }> = {
  veg: { cls: "border-brand-600 after:bg-brand-600", label: "Veg" },
  vegan: { cls: "border-brand-600 after:bg-brand-600", label: "Vegan" },
  egg: { cls: "border-warning-600 after:bg-warning-600", label: "Egg" },
  non_veg: { cls: "border-danger-600 after:bg-danger-600", label: "Non-veg" },
};

/** The square veg / non-veg mark used on Indian menus. */
export function FoodTypeMark({ type, className }: { type: string; className?: string }) {
  const s = FOOD_STYLE[type] ?? FOOD_STYLE.veg;
  return (
    <span title={s.label} aria-label={s.label} role="img"
      className={cn("relative inline-block size-3.5 shrink-0 rounded-[3px] border-2 after:absolute after:inset-[2px] after:rounded-full", s.cls, className)} />
  );
}

export function MenuTabs({ slug, active }: { slug: string; active: "items" | "categories" | "addons" }) {
  const tabs = [
    { key: "items", href: `/t/${slug}/menu`, label: "Items" },
    { key: "categories", href: `/t/${slug}/menu/categories`, label: "Categories" },
    { key: "addons", href: `/t/${slug}/menu/addons`, label: "Add-ons" },
  ] as const;
  return (
    <nav className="flex gap-1 border-b border-ink-100" aria-label="Menu sections">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} aria-current={t.key === active ? "page" : undefined}
          className={cn("-mb-px border-b-2 px-3 py-2 text-sm font-medium",
            t.key === active ? "border-brand-700 text-brand-800" : "border-transparent text-ink-500 hover:text-ink-800")}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
