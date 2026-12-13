import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { AuthCard } from "@/components/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { menuImageUrl } from "@/lib/media";
import { loadStoreFront, resolveQr, whereLabel } from "@/lib/ordering/catalogue";
import { OrderApp, type ClientCategory } from "./order-app";

export const metadata: Metadata = { title: "Order", robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#175636" };

/**
 * Where printed QR codes land: the customer menu, cart and checkout.
 * The token is the only input trusted to identify the table, and only active
 * codes of active tables and branches resolve.
 */
export default function OrderPage({ params }: PageProps<"/order/[tenant]/[token]">) {
  return (
    <Suspense fallback={<MenuSkeleton />}>
      <Storefront params={params} />
    </Suspense>
  );
}

function MenuSkeleton() {
  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4">
      <Skeleton className="h-16" />
      <Skeleton className="h-10" />
      {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-24" />)}
    </main>
  );
}

async function Storefront({ params }: { params: PageProps<"/order/[tenant]/[token]">["params"] }) {
  const { tenant: slug, token } = await params;
  const r = await resolveQr(slug, token);
  if (r.kind === "invalid") {
    return <AuthCard title="QR code not recognised"><p className="text-center text-sm text-ink-700">Please ask a member of staff for help.</p></AuthCard>;
  }
  if (r.kind === "closed") {
    return <AuthCard title={r.name}><p className="text-center text-sm text-ink-700">Online ordering is unavailable right now. Please order with our staff.</p></AuthCard>;
  }
  if (r.kind === "inactive") {
    return <AuthCard title={r.name}><p className="text-center text-sm text-ink-700">This QR code is no longer active. Please ask a member of staff for help.</p></AuthCard>;
  }

  const store = await loadStoreFront(r.db, r.tenant.id, r.qr);
  const dpUrl = r.tenant.dataPlane!.url;
  const categories: ClientCategory[] = store.menu.categories.map((c) => ({
    id: c.id, name: c.name, description: c.description, imageUrl: menuImageUrl(dpUrl, c.imagePath, "banner"),
    products: c.products.map((p) => ({ ...p, imageUrl: menuImageUrl(dpUrl, p.imagePath, "card") })),
  }));

  return (
    <OrderApp
      slug={slug}
      token={token}
      businessName={store.businessName || r.tenant.displayName}
      logoUrl={menuImageUrl(dpUrl, store.logoPath, "thumb")}
      brandColor={store.brandColor}
      where={whereLabel(r.qr)}
      branchName={r.qr.branchName}
      open={store.menu.open}
      acceptsOrders={store.acceptsOrders}
      upiEnabled={store.upiEnabled}
      settings={store.settings}
      currency={store.currency}
      categories={categories}
    />
  );
}
