import Link from "next/link";
import { cn } from "@/lib/utils";

/** Underlined tabs for a module's sub-pages. */
export function SectionTabs({ tabs, active, label }: { tabs: { key: string; href: string; label: string }[]; active: string; label: string }) {
  return (
    <nav className="flex gap-1 overflow-x-auto border-b border-ink-100" aria-label={label}>
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} aria-current={t.key === active ? "page" : undefined}
          className={cn("-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium",
            t.key === active ? "border-brand-700 text-brand-800" : "border-transparent text-ink-500 hover:text-ink-800")}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
