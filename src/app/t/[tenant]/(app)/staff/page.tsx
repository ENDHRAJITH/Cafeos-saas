import { Suspense } from "react";
import Link from "next/link";
import { KeyRound, ShieldCheck, Users } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import { FormShell, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { inviteStaff } from "./actions";
import { loadBranches, loadRoles, STAFF_STATUS } from "./data";
import { RoleAndBranches } from "./staff-fields";

export default function StaffPage({ params }: PageProps<"/t/[tenant]/staff">) {
  return <div className="max-w-6xl space-y-6"><Suspense fallback={<PageSkeleton />}><Staff params={params} /></Suspense></div>;
}

type Row = {
  id: string; display_name: string; email: string | null; status: string; has_pos_pin: boolean; branch_ids: string[] | null;
  employee_code: string | null; user_id: string; roles: { name: string; is_owner: boolean } | null;
};

async function Staff({ params }: { params: PageProps<"/t/[tenant]/staff">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "staff.view");
  const [{ data }, { assignable }, branches] = await Promise.all([
    ctx.db.from("staff_profiles").select("id, display_name, email, status, has_pos_pin, branch_ids, employee_code, user_id, roles ( name, is_owner )")
      .eq("tenant_id", ctx.tenant.id).neq("status", "removed").order("display_name").returns<Row[]>(),
    loadRoles(ctx),
    loadBranches(ctx),
  ]);
  const rows = data ?? [];
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const can = ctx.can("staff.manage");
  const limit = ctx.plan.limits.staff;
  const counted = rows.filter((r) => r.status === "active" || r.status === "invited").length;

  return (
    <>
      <PageHeader
        title="Staff"
        description={limit != null ? `${counted} of ${limit} staff places used on your plan.` : "Invite your team and choose what each person can do."}
        actions={<Link href={`/t/${slug}/staff/roles`} className={buttonVariants({ variant: "secondary" })}><ShieldCheck />Roles & permissions</Link>}
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <Card>
          {rows.length === 0 ? <EmptyState icon={Users} title="No staff yet" /> : (
            <Table>
              <THead><TR><TH>Name</TH><TH>Role</TH><TH>Branches</TH><TH>Status</TH><TH>POS PIN</TH></TR></THead>
              <TBody>
                {rows.map((r) => {
                  const st = STAFF_STATUS[r.status] ?? STAFF_STATUS.active;
                  return (
                    <TR key={r.id}>
                      <TD>
                        <Link href={`/t/${slug}/staff/${r.id}`} className="font-medium text-ink-900 hover:underline">{r.display_name}</Link>
                        {r.user_id === ctx.userId && <span className="ml-1 text-xs text-ink-500">(you)</span>}
                        <p className="text-xs text-ink-500">{r.email}</p>
                      </TD>
                      <TD>{r.roles?.name}</TD>
                      <TD className="text-xs">{r.branch_ids === null ? "All" : r.branch_ids.map((id) => branchName.get(id) ?? "—").join(", ")}</TD>
                      <TD><Badge tone={st.tone}>{st.label}</Badge></TD>
                      <TD>{r.has_pos_pin ? <KeyRound className="size-4 text-brand-700" aria-label="Set" /> : <span className="text-xs text-ink-400">Not set</span>}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </Card>
        {can && (
          <Card className="h-fit">
            <CardHeader><CardTitle>Invite someone</CardTitle><CardDescription>They get an email to set a password and join.</CardDescription></CardHeader>
            <CardContent>
              <FormShell action={inviteStaff.bind(null, slug)} submitLabel="Send invitation" pendingLabel="Sending…">
                <TextField name="displayName" label="Name" required />
                <TextField name="email" label="Email" type="email" required autoComplete="off" />
                <RoleAndBranches roles={assignable.filter((r) => !r.is_owner).map((r) => ({ value: r.id, label: r.name }))}
                  branches={branches.map((b) => ({ value: b.id, label: b.name }))} canGrantAll={ctx.branchIds === null} />
                <TextField name="employeeCode" label="Employee code" hint="Optional" />
              </FormShell>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
