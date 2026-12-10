import { Suspense } from "react";
import Link from "next/link";
import { ScrollText } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { formatDateTime } from "@/lib/utils";

export default function AuditPage({ searchParams }: PageProps<"/platform/audit">) {
  return (
    <div className="space-y-6">
      <PageHeader title="Audit log" description="Append-only record of platform actions. Entries cannot be edited or deleted." />
      <Suspense fallback={<PageSkeleton rows={10} />}><Log searchParams={searchParams} /></Suspense>
    </div>
  );
}

async function Log({ searchParams }: { searchParams: PageProps<"/platform/audit">["searchParams"] }) {
  await requirePlatformUser();
  const sp = await searchParams;
  const before = typeof sp.before === "string" && /^\d+$/.test(sp.before) ? Number(sp.before) : null;
  const db = await controlPlaneSession();
  let q = db.from("platform_audit_logs")
    .select("id, created_at, actor_type, actor_id, action, target_type, target_id, tenant_id, ip_address, metadata, tenants ( display_name )")
    .order("id", { ascending: false }).limit(50);
  if (before) q = q.lt("id", before);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  if (!data?.length) return <Card><EmptyState icon={ScrollText} title="No audit entries" /></Card>;
  return (
    <Card>
      <Table>
        <THead><TR><TH>When</TH><TH>Action</TH><TH>Actor</TH><TH>Tenant</TH><TH>Details</TH></TR></THead>
        <TBody>
          {data.map((e) => (
            <TR key={e.id}>
              <TD className="whitespace-nowrap text-xs">{formatDateTime(e.created_at)}</TD>
              <TD className="font-mono text-xs">{e.action}</TD>
              <TD className="text-xs">{e.actor_type}{e.actor_id ? ` · ${String(e.actor_id).slice(0, 8)}` : ""}{e.ip_address ? ` · ${e.ip_address}` : ""}</TD>
              <TD className="text-xs">{e.tenant_id ? <Link className="hover:underline" href={`/platform/tenants/${e.tenant_id}`}>{(e.tenants as unknown as { display_name: string } | null)?.display_name ?? "—"}</Link> : "—"}</TD>
              <TD className="max-w-sm truncate font-mono text-xs" title={JSON.stringify(e.metadata)}>{Object.keys(e.metadata ?? {}).length ? JSON.stringify(e.metadata) : ""}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {data.length === 50 && (
        <div className="border-t border-ink-100 px-4 py-3 text-right text-sm"><Link className="hover:underline" href={`?before=${data.at(-1)!.id}`}>Older entries →</Link></div>
      )}
    </Card>
  );
}
