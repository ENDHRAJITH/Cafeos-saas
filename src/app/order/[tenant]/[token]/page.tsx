import { Suspense } from "react";
import type { Metadata } from "next";
import { QrCode } from "lucide-react";
import { AuthCard } from "@/components/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { dataPlaneAdmin, isTenantOperational, resolveTenantBySlug } from "@/lib/tenancy/resolve";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * Where printed QR codes land. Customer ordering is Phase 3; until then this
 * page only confirms the code is valid and where the customer is sitting.
 * The token is the only input trusted to identify the table, and only active
 * codes of active tables and branches resolve.
 */
export default function OrderLanding({ params }: PageProps<"/order/[tenant]/[token]">) {
  return (
    <Suspense fallback={<AuthCard title="Loading menu…"><Skeleton className="h-12" /></AuthCard>}>
      <Landing params={params} />
    </Suspense>
  );
}

type Qr = {
  kind: "table" | "takeaway" | "counter";
  branches: { name: string; is_active: boolean; deleted_at: string | null } | null;
  restaurant_tables: { label: string; is_active: boolean } | null;
};

async function resolve(slug: string, token: string) {
  if (!/^[A-Za-z0-9_-]{22,64}$/.test(token)) return { kind: "invalid" as const };
  const tenant = await resolveTenantBySlug(slug);
  if (!tenant) return { kind: "invalid" as const };
  if (!isTenantOperational(tenant) || !tenant.dataPlane) return { kind: "closed" as const, name: tenant.displayName };
  const db = await dataPlaneAdmin(tenant.dataPlane);
  const { data: qr } = await db.from("qr_codes")
    .select("kind, branches ( name, is_active, deleted_at ), restaurant_tables ( label, is_active )")
    .eq("tenant_id", tenant.id).eq("token", token).eq("is_active", true).maybeSingle<Qr>();
  const branchOk = qr?.branches?.is_active && !qr.branches.deleted_at;
  const tableOk = qr && (qr.kind !== "table" || qr.restaurant_tables?.is_active);
  if (!qr || !branchOk || !tableOk) return { kind: "inactive" as const, name: tenant.displayName };
  return { kind: "ok" as const, name: tenant.displayName, branch: qr.branches!.name, qr };
}

async function Landing({ params }: { params: PageProps<"/order/[tenant]/[token]">["params"] }) {
  const { tenant: slug, token } = await params;
  const r = await resolve(slug, token);
  if (r.kind === "invalid") {
    return <AuthCard title="QR code not recognised"><p className="text-center text-sm text-ink-700">Please ask a member of staff for help.</p></AuthCard>;
  }
  if (r.kind === "closed") {
    return <AuthCard title={r.name}><p className="text-center text-sm text-ink-700">Online ordering is unavailable right now. Please order with our staff.</p></AuthCard>;
  }
  if (r.kind === "inactive") {
    return <AuthCard title={r.name}><p className="text-center text-sm text-ink-700">This QR code is no longer active. Please ask a member of staff for help.</p></AuthCard>;
  }
  const where = r.qr.kind === "table" ? `Table ${r.qr.restaurant_tables!.label}` : r.qr.kind === "takeaway" ? "Takeaway" : "Counter";
  return (
    <AuthCard title={r.name}>
      <div className="space-y-3 text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-full bg-cream-100 text-brand-700"><QrCode className="size-6" aria-hidden /></div>
        <p className="font-medium">{where} · {r.branch}</p>
        <p className="text-sm text-ink-700">Ordering from your phone is coming soon. For now, please order with our staff.</p>
      </div>
    </AuthCard>
  );
}
