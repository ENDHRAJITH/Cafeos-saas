import { cache, Suspense } from "react";
import Link from "next/link";
import { LogOut, UserRound } from "lucide-react";
import { MobileDrawer } from "@/components/shell/mobile-drawer";
import { SidebarNav } from "@/components/shell/sidebar-nav";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { requireStaff, type StaffContext } from "@/lib/auth/tenant";
import { isControlPlaneConfigured } from "@/lib/env";
import { tenantNav } from "@/lib/navigation/tenant-nav";
import { tenantSignOut } from "../auth-actions";
import { ThemeToggle } from "@/components/theme-toggle";
import { isUsableBrandColor } from "@/lib/branding";
import { menuImageUrl } from "@/lib/media";

/**
 * Cafe workspace shell: grouped sidebar on desktop, a slide-in drawer on
 * phones. Navigation shows only modules the signed-in staff member's role and
 * plan allow (RLS and server checks still enforce this on every request).
 */
export default function TenantAppLayout({ children, params }: LayoutProps<"/t/[tenant]">) {
  return (
    <div className="flex min-h-screen bg-cream-50">
      <Suspense fallback={<aside className="hidden w-64 shrink-0 border-r border-ink-100 bg-surface md:block print:hidden" />}>
        <Sidebar params={params} />
      </Suspense>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-ink-100 bg-surface/90 px-3 backdrop-blur md:justify-end md:px-8 print:hidden">
          <Suspense fallback={<div className="size-10 md:hidden" />}><MobileNav params={params} /></Suspense>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <Suspense fallback={<Skeleton className="h-9 w-40" />}><UserMenu params={params} /></Suspense>
          </div>
        </header>
        <main className="flex-1 px-4 py-6 md:px-8 md:py-8 print:p-0">{children}</main>
      </div>
    </div>
  );
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}

function sections(ctx: StaffContext, slug: string) {
  return tenantNav(ctx, `/t/${slug}`, { hosted: isControlPlaneConfigured() });
}

type Branding = { logoUrl: string | null; brandColor: string | null };

/** The cafe's logo and brand colour; the default look when unset or unreadable. */
const loadBranding = cache(async (ctx: StaffContext): Promise<Branding> => {
  const { data } = await ctx.db.from("business_profile").select("logo_path, brand_primary_color")
    .eq("tenant_id", ctx.tenant.id).maybeSingle<{ logo_path: string | null; brand_primary_color: string | null }>();
  return {
    logoUrl: menuImageUrl(ctx.tenant.dataPlane!.url, data?.logo_path ?? null, "thumb"),
    brandColor: isUsableBrandColor(data?.brand_primary_color) ? data!.brand_primary_color : null,
  };
});

/** Recolours primary buttons across the workspace (in both themes, hence the specificity). The value is a validated #RRGGBB. */
function BrandColorStyle({ color }: { color: string | null }) {
  if (!color) return null;
  return <style>{`:root:root:root{--color-primary:${color};--color-primary-hover:color-mix(in oklab, ${color} 82%, black)}`}</style>;
}

function TenantBadge({ name, logoUrl }: { name: string; logoUrl: string | null }) {
  return (
    <div className="flex items-center gap-3 px-3">
      {logoUrl
        // eslint-disable-next-line @next/next/no-img-element -- small logo from the cafe's own storage
        ? <img src={logoUrl} alt="" className="size-9 shrink-0 rounded-lg object-cover ring-1 ring-ink-100" />
        : <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary text-sm font-semibold text-white" aria-hidden>{initials(name)}</span>}
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-ink-900">{name}</p>
        <p className="text-xs text-ink-500">Staff workspace</p>
      </div>
    </div>
  );
}

async function Sidebar({ params }: { params: LayoutProps<"/t/[tenant]">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug);
  const brand = await loadBranding(ctx);
  return (
    <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-ink-100 bg-surface md:flex print:hidden">
      <BrandColorStyle color={brand.brandColor} />
      <div className="border-b border-ink-100 py-3"><TenantBadge name={ctx.tenant.displayName} logoUrl={brand.logoUrl} /></div>
      <div className="flex-1 overflow-y-auto px-3 py-4"><SidebarNav sections={sections(ctx, slug)} label="Workspace" /></div>
    </aside>
  );
}

async function MobileNav({ params }: { params: LayoutProps<"/t/[tenant]">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug);
  const brand = await loadBranding(ctx);
  return (
    <div className="flex min-w-0 items-center gap-2 md:hidden">
      <BrandColorStyle color={brand.brandColor} />
      <MobileDrawer label="Workspace menu">
        <div className="mb-4"><TenantBadge name={ctx.tenant.displayName} logoUrl={brand.logoUrl} /></div>
        <SidebarNav sections={sections(ctx, slug)} label="Workspace" />
      </MobileDrawer>
      <p className="truncate text-sm font-semibold text-ink-900">{ctx.tenant.displayName}</p>
    </div>
  );
}

async function UserMenu({ params }: { params: LayoutProps<"/t/[tenant]">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug);
  return (
    <div className="flex items-center gap-1">
      <Link href={`/t/${slug}/account`} className="flex items-center gap-2.5 rounded-lg px-2 py-1 hover:bg-ink-50" title="My account">
        <span className="grid size-8 place-items-center rounded-full bg-brand-50 text-xs font-semibold text-brand-800 ring-1 ring-brand-200" aria-hidden>{initials(ctx.displayName)}</span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block text-sm font-medium text-ink-900">{ctx.displayName}</span>
          <span className="block text-xs text-ink-500">{ctx.role.name}</span>
        </span>
        <UserRound className="size-4 text-ink-400 sm:hidden" aria-label="My account" />
      </Link>
      <form action={tenantSignOut.bind(null, slug)}>
        <Button type="submit" variant="ghost" size="icon" aria-label="Sign out" title="Sign out"><LogOut /></Button>
      </form>
    </div>
  );
}
