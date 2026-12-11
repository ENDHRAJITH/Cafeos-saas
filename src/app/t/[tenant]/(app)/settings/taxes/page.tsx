import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CheckboxField, FormShell, SelectField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { saveTax } from "./actions";

export default function TaxesPage({ params }: PageProps<"/t/[tenant]/settings/taxes">) {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="Tax rates" description="Assign a rate to each menu item. Items without one use the default rate." />
      <Suspense fallback={<PageSkeleton />}><Taxes params={params} /></Suspense>
    </div>
  );
}

type TaxRow = { id: string; name: string; rate_bps: number; components: { name: string; rate_bps: number }[]; is_default: boolean; is_active: boolean };
const SPLITS = [{ value: "cgst_sgst", label: "Split as CGST + SGST (intra-state)" }, { value: "none", label: "Single rate (e.g. IGST)" }];

async function Taxes({ params }: { params: PageProps<"/t/[tenant]/settings/taxes">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "menu.view");
  const { data } = await ctx.db.from("tax_settings").select("id, name, rate_bps, components, is_default, is_active")
    .eq("tenant_id", ctx.tenant.id).order("rate_bps").returns<TaxRow[]>();
  const can = ctx.can("settings.manage");
  return (
    <div className="space-y-4">
      {(data ?? []).map((t) => (
        <Card key={t.id}>
          <CardHeader className="flex-row items-center gap-2">
            <CardTitle>{t.name}</CardTitle>
            {t.is_default && <Badge tone="success">Default</Badge>}
            {!t.is_active && <Badge>Inactive</Badge>}
          </CardHeader>
          <CardContent>
            <TaxForm action={saveTax.bind(null, slug, t.id)} disabled={!can} tax={t} />
          </CardContent>
        </Card>
      ))}
      {can && (
        <Card>
          <CardHeader><CardTitle>Add a tax rate</CardTitle></CardHeader>
          <CardContent><TaxForm action={saveTax.bind(null, slug, null)} /></CardContent>
        </Card>
      )}
    </div>
  );
}

function TaxForm({ action, disabled, tax }: { action: Parameters<typeof FormShell>[0]["action"]; disabled?: boolean; tax?: TaxRow }) {
  return (
    <FormShell action={action} disabled={disabled} submitLabel={tax ? "Save" : "Add rate"} className="grid gap-4 sm:grid-cols-[1fr_140px_1fr]">
      <TextField name="name" label="Name" defaultValue={tax?.name} placeholder="GST 5%" />
      <TextField name="ratePercent" label="Rate (%)" inputMode="decimal" defaultValue={tax ? (tax.rate_bps / 100).toString() : ""} />
      <SelectField name="split" label="Components" defaultValue={tax && tax.components.length === 0 ? "none" : "cgst_sgst"} options={SPLITS} />
      <div className="flex gap-6 sm:col-span-3">
        <CheckboxField name="isDefault" label="Default rate" defaultChecked={tax?.is_default} />
        <CheckboxField name="isActive" label="Active" defaultChecked={tax?.is_active ?? true} />
      </div>
    </FormShell>
  );
}
