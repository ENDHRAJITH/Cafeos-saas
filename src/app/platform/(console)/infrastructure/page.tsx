import { Suspense } from "react";
import { Server } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ActionButton } from "@/components/action-button";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { RegisterDataPlaneForm } from "./register-form";
import { setDataPlaneStatus } from "./actions";

export default function InfrastructurePage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Infrastructure" description="Supabase projects that hold tenant data. Shared pools host Starter tenants; dedicated projects are created by provisioning." />
      <Suspense fallback={<PageSkeleton />}><Planes /></Suspense>
    </div>
  );
}

async function Planes() {
  const user = await requirePlatformUser();
  const db = await controlPlaneSession();
  const { data, error } = await db.from("data_planes")
    .select("id, name, kind, region, status, max_tenants, schema_version, api_url, tenant_infrastructure(count)")
    .order("kind").order("created_at");
  if (error) throw new Error(error.message);
  const providers = {
    supabase: Boolean(process.env.SUPABASE_MANAGEMENT_TOKEN && process.env.SUPABASE_ORG_ID),
    vercel: Boolean(process.env.VERCEL_TOKEN && process.env.VERCEL_GIT_REPO),
  };
  const sharedActive = (data ?? []).some((p) => p.kind === "shared" && p.status === "active");

  return (
    <div className="space-y-6">
      {!sharedActive && <Alert tone="warning" title="No shared pool">Starter tenants cannot be provisioned until a shared data plane is registered below.</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Card><CardContent className="flex items-center justify-between">
          <div><p className="font-medium">Supabase Management API</p><p className="text-sm text-ink-500">Creates dedicated databases (Professional, Enterprise)</p></div>
          {providers.supabase ? <Badge tone="success">Configured</Badge> : <Badge tone="warning">Not configured</Badge>}
        </CardContent></Card>
        <Card><CardContent className="flex items-center justify-between">
          <div><p className="font-medium">Vercel API</p><p className="text-sm text-ink-500">Creates dedicated deployments (Enterprise)</p></div>
          {providers.vercel ? <Badge tone="success">Configured</Badge> : <Badge tone="warning">Not configured</Badge>}
        </CardContent></Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Data planes</CardTitle></CardHeader>
        {data?.length ? (
          <Table>
            <THead><TR><TH>Name</TH><TH>Kind</TH><TH>Tenants</TH><TH>Schema</TH><TH>Status</TH><TH /></TR></THead>
            <TBody>
              {data.map((p) => {
                const used = (p.tenant_infrastructure as unknown as { count: number }[])[0]?.count ?? 0;
                return (
                  <TR key={p.id}>
                    <TD><span className="font-medium text-ink-900">{p.name}</span><div className="text-xs text-ink-500">{p.api_url}{p.region ? ` · ${p.region}` : ""}</div></TD>
                    <TD className="capitalize">{p.kind}</TD>
                    <TD>{used}{p.max_tenants ? ` / ${p.max_tenants}` : ""}</TD>
                    <TD className="font-mono text-xs">{p.schema_version ?? "—"}</TD>
                    <TD><Badge tone={p.status === "active" ? "success" : p.status === "failed" ? "danger" : "warning"}>{p.status}</Badge></TD>
                    <TD className="text-right">
                      {user.role === "super_admin" && p.kind === "shared" && (p.status === "active"
                        ? <ActionButton size="sm" variant="ghost" action={setDataPlaneStatus.bind(null, p.id, "draining")}>Drain</ActionButton>
                        : p.status === "draining" ? <ActionButton size="sm" variant="ghost" action={setDataPlaneStatus.bind(null, p.id, "active")}>Reopen</ActionButton> : null)}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        ) : <EmptyState icon={Server} title="No data planes registered" />}
      </Card>

      {user.role === "super_admin" && (
        <Card>
          <CardHeader>
            <CardTitle>Register a shared pool</CardTitle>
            <CardDescription>Create a Supabase project, apply <code>supabase/tenant/migrations</code>, then register it here.</CardDescription>
          </CardHeader>
          <CardContent><RegisterDataPlaneForm /></CardContent>
        </Card>
      )}
    </div>
  );
}
