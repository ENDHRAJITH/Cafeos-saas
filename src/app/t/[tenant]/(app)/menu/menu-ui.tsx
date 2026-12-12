import Link from "next/link";
import { cn } from "@/lib/utils";

export { FoodTypeMark } from "@/components/food-type-mark";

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
