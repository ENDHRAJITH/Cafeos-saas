import { Suspense } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { FormShell, TextField } from "@/components/form-kit";
import { ThemePicker } from "@/components/theme-toggle";
import { requireStaff } from "@/lib/auth/tenant";
import { setOwnPin } from "../staff/actions";

export default function AccountPage({ params }: PageProps<"/t/[tenant]/account">) {
  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader title="My account" />
      <Suspense fallback={<PageSkeleton />}><Account params={params} /></Suspense>
    </div>
  );
}

async function Account({ params }: { params: PageProps<"/t/[tenant]/account">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug);
  const { data: me } = await ctx.db.from("staff_profiles").select("has_pos_pin").eq("tenant_id", ctx.tenant.id).eq("id", ctx.staffId).single();
  return (
    <>
      <Card>
        <CardHeader><CardTitle>{ctx.displayName}</CardTitle><CardDescription>{ctx.email} · {ctx.role.name}</CardDescription></CardHeader>
        <CardContent><Link href={`/t/${slug}/set-password`} className={buttonVariants({ variant: "secondary" })}>Change password</Link></CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
          <CardDescription>Dark mode is easier on the eyes at night. Auto follows this device&apos;s setting. Saved on this device only.</CardDescription>
        </CardHeader>
        <CardContent><ThemePicker /></CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>POS PIN</CardTitle>
          <CardDescription>{me?.has_pos_pin ? "Your PIN is set. Setting a new one replaces it." : "Set a 4–6 digit PIN to switch quickly on shared POS devices."}</CardDescription>
        </CardHeader>
        <CardContent>
          <FormShell action={setOwnPin.bind(null, slug)} inline submitLabel="Set PIN">
            <TextField name="pin" label="New PIN" type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" className="w-36" />
            <TextField name="confirm" label="Repeat PIN" type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" className="w-36" />
          </FormShell>
        </CardContent>
      </Card>
    </>
  );
}
