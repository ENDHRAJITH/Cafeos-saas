import type { NavSection } from "@/lib/navigation/tenant-nav";
import { NavLink } from "./nav-link";

export function SidebarNav({ sections, tone = "light", label }: { sections: NavSection[]; tone?: "light" | "dark"; label: string }) {
  return (
    <nav className="flex flex-col gap-5" aria-label={label}>
      {sections.map((s) => (
        <div key={s.title} className="space-y-1">
          <p className={tone === "dark" ? "px-3 text-[11px] font-semibold uppercase tracking-wider text-brand-200/60" : "px-3 text-[11px] font-semibold uppercase tracking-wider text-ink-400"}>
            {s.title}
          </p>
          {s.items.map(({ href, label: l, icon: Icon, exact }) => (
            <NavLink key={href} tone={tone} href={href} exact={exact}><Icon />{l}</NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}
