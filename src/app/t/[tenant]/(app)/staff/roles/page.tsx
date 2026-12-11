import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/action-button";
import { CheckboxGroupField, FormShell, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { createRole, deleteRole, setRolePermissions } from "../actions";
import { loadRoles } from "../data";

export default function RolesPage({ params }: PageProps<"/t/[tenant]/staff/roles">) {
  return <Suspense fallback={<PageSkeleton />}><Roles params={params} /></Suspense>;
}

type Perm = { key: string; module: string; description: string; is_sensitive: boolean };
const MODULE_LABEL: Record<string, string> = {
  dashboard: "Dashboard", orders: "Orders", pos: "POS", kitchen: "Kitchen", payments: "Payments", menu: "Menu", tables: "Tables",
  crm: "Customers", inventory: "Inventory", purchasing: "Purchasing", finance: "Finance", reports: "Reports", staff: "Staff",
  settings: "Settings", notifications: "Notifications", audit: "Audit",
};

async function Roles({ params }: { params: PageProps<"/t/[tenant]/staff/roles">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "staff.view");
  const [{ roles }, { data: perms }] = await Promise.all([
    loadRoles(ctx),
    ctx.db.from("permissions").select("key, module, description, is_sensitive").order("module").order("key").returns<Perm[]>(),
  ]);
  const modules = [...new Set((perms ?? []).map((p) => p.module))];
  const isOwner = ctx.role.isOwner;
  const canCustom = ctx.can("staff.manage") && ctx.hasFeature("advanced_permissions");

  return (
    <div className="max-w-5xl space-y-6">
      <Link href={`/t/${slug}/staff`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft className="size-4" />Staff</Link>
      <PageHeader title="Roles & permissions" description="A role decides what people can see and do. Every rule is also enforced by the database." />
      {!isOwner && <Alert tone="info">Only the owner can change what a role can do.</Alert>}
      {roles.map((r) => {
        const granted = r.role_permissions.map((p) => p.permission_key);
        return (
          <Card key={r.id}>
            <CardHeader className="flex-row flex-wrap items-center gap-2">
              <CardTitle>{r.name}</CardTitle>
              {r.is_system ? <Badge>Built-in</Badge> : <Badge tone="info">Custom</Badge>}
              {r.description && <CardDescription className="basis-full">{r.description}</CardDescription>}
            </CardHeader>
            <CardContent>
              {r.is_owner ? (
                <p className="text-sm text-ink-600">The owner can do everything, including changing roles and billing. This can&apos;t be changed.</p>
              ) : (
                <FormShell action={setRolePermissions.bind(null, slug, r.id)} disabled={!isOwner} submitLabel="Save permissions"
                  footer={!r.is_system && ctx.can("staff.manage") && (
                    <ActionButton variant="ghost" action={deleteRole.bind(null, slug, r.id)} confirm={`Delete the ${r.name} role?`}>Delete role</ActionButton>
                  )}>
                  <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
                    {modules.map((m) => (
                      <CheckboxGroupField key={m} name="permissions" label={MODULE_LABEL[m] ?? m} className="[&>div]:grid-cols-1"
                        defaultValues={granted}
                        options={(perms ?? []).filter((p) => p.module === m).map((p) => ({ value: p.key, label: p.description, hint: p.is_sensitive ? "Sensitive" : undefined }))} />
                    ))}
                  </div>
                </FormShell>
              )}
            </CardContent>
          </Card>
        );
      })}
      {canCustom ? (
        <Card>
          <CardHeader><CardTitle>New custom role</CardTitle><CardDescription>Starts with no permissions; the owner chooses them.</CardDescription></CardHeader>
          <CardContent>
            <FormShell action={createRole.bind(null, slug)} submitLabel="Create role" className="grid gap-4 sm:grid-cols-2">
              <TextField name="name" label="Name" placeholder="Barista" />
              <TextField name="description" label="Description" />
            </FormShell>
          </CardContent>
        </Card>
      ) : ctx.can("staff.manage") && (
        <p className="text-sm text-ink-500">Custom roles are available on plans with advanced permissions.</p>
      )}
    </div>
  );
}
