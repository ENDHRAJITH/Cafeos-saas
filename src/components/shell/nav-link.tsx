"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { cn } from "@/lib/utils";

type Props = { href: string; children: ReactNode; exact?: boolean; tone?: "dark" | "light" };

/**
 * The link shell prerenders without an active state; the active highlight
 * streams in once the pathname (runtime data) is known.
 */
export function NavLink(props: Props) {
  return (
    <Suspense fallback={<NavAnchor {...props} active={false} />}>
      <ActiveNavLink {...props} />
    </Suspense>
  );
}

function ActiveNavLink(props: Props) {
  const pathname = usePathname();
  const active = props.exact ? pathname === props.href : pathname === props.href || pathname.startsWith(`${props.href}/`);
  return <NavAnchor {...props} active={active} />;
}

function NavAnchor({ href, children, tone = "dark", active }: Props & { active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors [&_svg]:size-4",
        tone === "dark"
          ? active ? "bg-white/12 text-white" : "text-brand-100/80 hover:bg-white/8 hover:text-white"
          : active ? "bg-brand-50 text-brand-800" : "text-ink-700 hover:bg-ink-50",
      )}
    >
      {children}
    </Link>
  );
}
