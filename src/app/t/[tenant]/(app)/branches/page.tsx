import { Suspense } from "react";
import Link from "next/link";
import { Building2, ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import { FormShell, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { saveBranch } from "./actions";

export default function BranchesPage({ params }: PageProps<"/t/[tenant]/branches">) {
  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader title="Branches" description="Locations, their ordering settings, opening hours and kitchen stations." />
      <Suspense fallback={<PageSkeleton />}><Branches params={params} /></Suspense>
    </div>
  );
}

type Row = { id: string; code: string; name: string; city: string | null; is_active: boolean };

async function Branches({ params }: { params: PageProps<"/t/[tenant]/branches">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "dashboard.view");
  const { data } = await ctx.db.from("branches").select("id, code, name, city, is_active")
    .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("created_at").returns<Row[]>();
  const rows = data ?? [];
  const limit = ctx.plan.limits.branches;
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <Card>
        {rows.length === 0 ? (
          <EmptyState icon={Building2} title="No branches you can access" />
        ) : (
          <Table>
            <THead><TR><TH>Branch</TH><TH>Code</TH><TH>City</TH><TH>Status</TH><TH className="w-8" /></TR></THead>
            <TBody>
              {rows.map((b) => (
                <TR key={b.id}>
                  <TD className="font-medium text-ink-900"><Link className="hover:underline" href={`/t/${slug}/branches/${b.id}`}>{b.name}</Link></TD>
                  <TD className="font-mono text-xs">{b.code}</TD>
                  <TD>{b.city ?? "—"}</TD>
                  <TD>{b.is_active ? <Badge tone="success">Open for orders</Badge> : <Badge>Inactive</Badge>}</TD>
                  <TD><Link href={`/t/${slug}/branches/${b.id}`} aria-label={`Open ${b.name}`}><ChevronRight className="size-4 text-ink-400" /></Link></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {ctx.can("branches.manage") && (
        <Card className="h-fit">
          <CardHeader>
            <CardTitle>Add a branch</CardTitle>
            {limit != null && <p className="text-xs text-ink-500">Your plan includes {limit} branch{limit === 1 ? "" : "es"}.</p>}
          </CardHeader>
          <CardContent>
            <FormShell action={saveBranch.bind(null, slug, null)} submitLabel="Create branch">
              <TextField name="name" label="Name" required placeholder="Koramangala" />
              <TextField name="code" label="Short code" required placeholder="KRM" hint="Shown on bills and reports." />
              <TextField name="city" label="City" />
              <input type="hidden" name="isActive" value="on" />
            </FormShell>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
