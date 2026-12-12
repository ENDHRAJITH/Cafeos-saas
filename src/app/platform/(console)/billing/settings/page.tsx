import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { PageSkeleton } from "@/components/ui/skeleton";
import { FormShell, TextField, TextareaField } from "@/components/form-kit";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { saveBillingSettings } from "../actions";

export default function BillingSettingsPage() {
  return (
    <div className="space-y-6">
      <Link href="/platform/billing" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft className="size-4" />Billing</Link>
      <Suspense fallback={<PageSkeleton />}><Settings /></Suspense>
    </div>
  );
}

async function Settings() {
  await requirePlatformUser(["super_admin", "billing"]);
  const db = await controlPlaneSession();
  const { data: s } = await db.from("platform_settings").select("*").maybeSingle();
  return (
    <>
      <PageHeader title="Billing settings" description="Printed on every invoice. Changes apply to invoices issued from now on." />
      <Card>
        <CardContent className="pt-5">
          <FormShell action={saveBillingSettings} submitLabel="Save settings" className="grid gap-4 sm:grid-cols-2">
            <TextField name="sellerName" label="Your business name" defaultValue={s?.seller_name} maxLength={120} />
            <TextField name="sellerGstin" label="GSTIN (optional)" defaultValue={s?.seller_gstin} maxLength={15} />
            <TextareaField name="sellerAddress" label="Address" defaultValue={s?.seller_address} rows={3} />
            <TextField name="supportEmail" label="Billing support email" type="email" defaultValue={s?.support_email} />
            <TextField name="taxPercent" label="Tax on subscriptions (%)" inputMode="decimal" defaultValue={s ? String(s.tax_bps / 100) : "0"}
              hint="18 for GST. 0 if you are not registered." />
            <TextField name="taxLabel" label="Tax name" defaultValue={s?.tax_label ?? "GST"} maxLength={20} />
            <TextField name="invoicePrefix" label="Invoice number prefix" defaultValue={s?.invoice_prefix ?? "INV"} maxLength={10} hint="Numbers look like INV-202612-0001" />
            <TextField name="invoiceDueDays" label="Days to pay" inputMode="numeric" defaultValue={String(s?.invoice_due_days ?? 7)} />
            <TextareaField name="paymentInstructions" label="How to pay (bank account / UPI ID)" defaultValue={s?.payment_instructions} rows={4}
              className="sm:col-span-2" />
          </FormShell>
        </CardContent>
      </Card>
    </>
  );
}
