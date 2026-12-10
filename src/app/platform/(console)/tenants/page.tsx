import { Suspense } from "react";
import Link from "next/link";
import { Search, Store } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TenantStatusBadge } from "@/components/status";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { formatDateTime } from "@/lib/utils";

const STATUSES = ["pending_approval", "provisioning", "active", "suspended", "provisioning_failed", "rejected", "cancelled"];
const PAGE_SIZE = 25;

export default function TenantsPage({ searchParams }: PageProps<"/platform/tenants">) {
  return (
    <div className="space-y-6">
      <PageHeader title="Tenants" description="Every business registered on the platform." />
      <Suspense fallback={<PageSkeleton rows={8} />}><TenantList searchParams={searchParams} /></Suspense>
    </div>
  );
}

async function TenantList({ searchParams }: { searchParams: PageProps<"/platform/tenants">["searchParams"] }) {
  await requirePlatformUser();
  const sp = await searchParams;
  const status = typeof sp.status === "string" && STATUSES.includes(sp.status) ? sp.status : "";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 60) : "";
  const page = Math.max(1, Number(sp.page) || 1);

  const db = await controlPlaneSession();
  let query = db.from("tenants")
    .select("id, slug, display_name, city, owner_email, status, created_at, subscription_plans:requested_plan_id ( name ), tenant_infrastructure ( model )", { count: "exact" })
    .is("deleted_at", null).order("created_at", { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  if (status) query = query.eq("status", status);
  if (q) {
    // Escape PostgREST filter metacharacters; the value is also parameterised server-side.
    const safe = q.replace(/[%,()*\\]/g, " ");
    query = query.or(`display_name.ilike.%${safe}%,slug.ilike.%${safe}%,owner_email.ilike.%${safe}%`);
  }
  const { data, count, error } = await query;
  if (error) throw new Error(error.message);
  const pages = Math.max(1, Math.ceil((count ?? 0) / PAGE_SIZE));

  return (
    <Card>
      <form className="flex flex-wrap gap-2 border-b border-ink-100 p-4" role="search">
        <div className="relative min-w-60 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-300" aria-hidden />
          <Input name="q" defaultValue={q} placeholder="Search name, web address or email" className="pl-9" aria-label="Search tenants" />
        </div>
        <Select name="status" defaultValue={status} className="w-48" aria-label="Status">
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
        </Select>
        <Button type="submit" variant="secondary">Filter</Button>
      </form>
      {data?.length ? (
        <>
          <Table>
            <THead><TR><TH>Business</TH><TH>Plan</TH><TH>Infrastructure</TH><TH>Status</TH><TH>Registered</TH></TR></THead>
            <TBody>
              {data.map((t) => (
                <TR key={t.id}>
                  <TD>
                    <Link href={`/platform/tenants/${t.id}`} className="font-medium text-ink-900 hover:underline">{t.display_name}</Link>
                    <div className="text-xs text-ink-500">{t.slug} · {t.city ?? "—"} · {t.owner_email}</div>
                  </TD>
                  <TD>{(t.subscription_plans as unknown as { name: string } | null)?.name ?? "—"}</TD>
                  <TD className="text-xs">{(t.tenant_infrastructure as unknown as { model: string } | null)?.model?.replace(/_/g, " ") ?? "—"}</TD>
                  <TD><TenantStatusBadge status={t.status} /></TD>
                  <TD className="whitespace-nowrap text-xs">{formatDateTime(t.created_at)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
          <div className="flex items-center justify-between border-t border-ink-100 px-4 py-3 text-sm text-ink-500">
            <span>{count} tenants</span>
            <span className="flex gap-2">
              {page > 1 && <Link className="hover:underline" href={{ query: { ...sp, page: page - 1 } }}>Previous</Link>}
              <span>Page {page} of {pages}</span>
              {page < pages && <Link className="hover:underline" href={{ query: { ...sp, page: page + 1 } }}>Next</Link>}
            </span>
          </div>
        </>
      ) : (
        <EmptyState icon={Store} title={q || status ? "No tenants match these filters" : "No tenants yet"}
          description={q || status ? undefined : "Registrations from the public sign-up page appear here for approval."} />
      )}
    </Card>
  );
}
