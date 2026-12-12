import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { CheckboxField, FormShell, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { qrSvg } from "@/lib/qr";
import { buildUpiUri, isValidVpa } from "@/domain/payments/upi";
import { savePaymentSettings } from "./actions";

export default function PaymentSettingsPage({ params }: PageProps<"/t/[tenant]/settings/payments">) {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="Payments" description="Let QR customers pay straight to your UPI ID. Staff confirm each payment before it counts as paid." />
      <Suspense fallback={<PageSkeleton />}><Payments params={params} /></Suspense>
    </div>
  );
}

type Row = { upi_enabled: boolean; upi_vpa: string | null; upi_payee_name: string | null };

async function Payments({ params }: { params: PageProps<"/t/[tenant]/settings/payments">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "settings.manage");
  const { data, error } = await ctx.db.from("payment_settings").select("upi_enabled, upi_vpa, upi_payee_name")
    .eq("tenant_id", ctx.tenant.id).maybeSingle<Row>();
  if (error) return <Alert tone="danger">Payment settings could not be loaded.</Alert>;
  const s: Row = data ?? { upi_enabled: false, upi_vpa: null, upi_payee_name: null };
  const sample = s.upi_vpa && isValidVpa(s.upi_vpa)
    ? await qrSvg(buildUpiUri({ vpa: s.upi_vpa, payeeName: s.upi_payee_name ?? ctx.tenant.displayName, amountMinor: 100, note: "CafeOS test payment" }))
    : null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row items-center gap-2">
          <CardTitle>Direct UPI</CardTitle>
          {s.upi_enabled ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}
        </CardHeader>
        <CardContent className="space-y-4">
          <FormShell action={savePaymentSettings.bind(null, slug)} submitLabel="Save" className="grid gap-4 sm:grid-cols-2">
            <TextField name="upiVpa" label="UPI ID" defaultValue={s.upi_vpa} placeholder="yourcafe@okaxis" autoComplete="off"
              hint="Money goes straight to this UPI ID. CafeOS never holds it." />
            <TextField name="upiPayeeName" label="Name shown to customers" defaultValue={s.upi_payee_name ?? ctx.tenant.displayName} maxLength={50} />
            <CheckboxField name="upiEnabled" label="Let QR customers pay by UPI" defaultChecked={s.upi_enabled} className="sm:col-span-2" />
          </FormShell>
          <Alert tone="warning">
            Use a business (merchant) UPI ID. Some UPI apps limit or block payments with a fixed amount to personal UPI IDs.
          </Alert>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>How it works</CardTitle></CardHeader>
        <CardContent className="grid gap-6 sm:grid-cols-[1fr_180px]">
          <ol className="list-decimal space-y-2 pl-5 text-sm text-ink-700">
            <li>After ordering, the customer taps <b>Pay by UPI</b> (or scans the QR) and their UPI app opens with the amount filled in.</li>
            <li>They tap <b>I&apos;ve paid</b>, optionally with the UPI reference number.</li>
            <li>The order shows on the Orders board as <b>UPI claimed</b>. Check your UPI app or bank SMS, then press <b>Payment received</b> or <b>Not received</b>.</li>
            <li>Only staff confirmation marks an order paid. A customer saying they paid is never treated as proof.</li>
          </ol>
          {sample && (
            <figure className="text-center">
              <div className="mx-auto w-40 [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: sample }} />
              <figcaption className="mt-1 text-xs text-ink-500">Test: scan to send ₹1.00 to your UPI ID</figcaption>
            </figure>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
