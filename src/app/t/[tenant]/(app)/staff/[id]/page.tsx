import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/action-button";
import { FormShell, MoneyField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { formatDateTime } from "@/lib/utils";
import { clearStaffPin, resendInvite, setStaffPin, setStaffStatus, updateStaff } from "../actions";
import { loadBranches, loadRoles, STAFF_STATUS } from "../data";
import { RoleAndBranches } from "../staff-fields";

export default function StaffMemberPage({ params }: PageProps<"/t/[tenant]/staff/[id]">) {
  return <Suspense fallback={<PageSkeleton />}><Member params={params} /></Suspense>;
}

type Row = {
  id: string; user_id: string; display_name: string; email: string | null; status: string; has_pos_pin: boolean; branch_ids: string[] | null;
  employee_code: string | null; hourly_rate_minor: number | null; joined_at: string | null; created_at: string; role_id: string;
  roles: { name: string; is_owner: boolean; role_permissions: { permission_key: string }[] } | null;
};

async function Member({ params }: { params: PageProps<"/t/[tenant]/staff/[id]">["params"] }) {
  const { tenant: slug, id } = await params;
  const ctx = await requireStaff(slug, "staff.view");
  const [{ data: s }, { assignable }, branches] = await Promise.all([
    ctx.db.from("staff_profiles")
      .select("id, user_id, display_name, email, status, has_pos_pin, branch_ids, employee_code, hourly_rate_minor, joined_at, created_at, role_id, roles ( name, is_owner, role_permissions ( permission_key ) )")
      .eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle<Row>(),
    loadRoles(ctx),
    loadBranches(ctx),
  ]);
  if (!s) notFound();

  const self = s.user_id === ctx.userId;
  // Mirrors the database rule: you may manage people whose role and branches are within your own.
  const withinRole = ctx.role.isOwner || (!s.roles?.is_owner && (s.roles?.role_permissions ?? []).every((p) => ctx.permissions.granted.has(p.permission_key)));
  const withinBranches = ctx.branchIds === null || (s.branch_ids !== null && s.branch_ids.every((b) => ctx.branchIds!.includes(b)));
  const manageable = ctx.can("staff.manage") && !self && withinRole && withinBranches && s.status !== "removed";
  const st = STAFF_STATUS[s.status] ?? STAFF_STATUS.active;
  const roleOptions = assignable.map((r) => ({ value: r.id, label: r.name }));
  if (!roleOptions.some((r) => r.value === s.role_id) && s.roles) roleOptions.unshift({ value: s.role_id, label: s.roles.name });

  return (
    <div className="max-w-4xl space-y-6">
      <Link href={`/t/${slug}/staff`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft className="size-4" />Staff</Link>
      <PageHeader title={s.display_name} description={s.email ?? undefined} eyebrow={s.roles?.name} actions={<Badge tone={st.tone}>{st.label}</Badge>} />
      {self && <Alert tone="info">This is you. Someone else with staff access must change your role or branches. You can set your own POS PIN under <Link className="underline" href={`/t/${slug}/account`}>My account</Link>.</Alert>}
      {!self && ctx.can("staff.manage") && !manageable && s.status !== "removed" && (
        <Alert tone="warning">You can view this person but not change them: their role or branch access goes beyond your own.</Alert>
      )}

      <Card>
        <CardHeader><CardTitle>Role & access</CardTitle><CardDescription>Joined {s.joined_at ?? "—"} · invited {formatDateTime(s.created_at)}</CardDescription></CardHeader>
        <CardContent>
          <FormShell action={updateStaff.bind(null, slug, s.id)} disabled={!manageable} className="grid gap-4 sm:grid-cols-2">
            <TextField name="displayName" label="Name" defaultValue={s.display_name} />
            <RoleAndBranches roles={roleOptions} branches={branches.map((b) => ({ value: b.id, label: b.name }))}
              canGrantAll={ctx.branchIds === null} role={s.role_id} branchIds={s.branch_ids} />
            <TextField name="employeeCode" label="Employee code" defaultValue={s.employee_code} />
            <MoneyField name="hourlyRate" label="Hourly rate" defaultMinor={s.hourly_rate_minor} hint="Optional; used for labour cost reports." />
          </FormShell>
        </CardContent>
      </Card>

      {manageable && (
        <Card>
          <CardHeader>
            <CardTitle>POS PIN</CardTitle>
            <CardDescription>{s.has_pos_pin ? "A PIN is set. Setting a new one replaces it." : "No PIN yet."} PINs are stored hashed and can&apos;t be viewed.</CardDescription>
          </CardHeader>
          <CardContent>
            <FormShell action={setStaffPin.bind(null, slug, s.id)} inline submitLabel="Set PIN"
              footer={s.has_pos_pin && <ActionButton size="sm" variant="ghost" action={clearStaffPin.bind(null, slug, s.id)}>Remove PIN</ActionButton>}>
              <TextField name="pin" label="New PIN" type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" className="w-36" />
              <TextField name="confirm" label="Repeat PIN" type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" className="w-36" />
            </FormShell>
          </CardContent>
        </Card>
      )}

      {manageable && (
        <Card>
          <CardHeader><CardTitle>Access</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-3">
            {s.status === "invited" && <ActionButton variant="secondary" action={resendInvite.bind(null, slug, s.id)}>Resend invitation</ActionButton>}
            {s.status === "active" && <ActionButton variant="secondary" action={setStaffStatus.bind(null, slug, s.id, "suspended")} confirm={`Suspend ${s.display_name}? They lose access immediately.`}>Suspend access</ActionButton>}
            {s.status === "suspended" && <ActionButton variant="secondary" action={setStaffStatus.bind(null, slug, s.id, "active")}>Restore access</ActionButton>}
            <ActionButton variant="ghost" action={setStaffStatus.bind(null, slug, s.id, "removed")} confirm={`Remove ${s.display_name} from your team? Their past activity stays in your records.`}>Remove from team</ActionButton>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
