import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { CheckboxField, FormShell, SelectField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { qrSvg } from "@/lib/qr";
import { buildUpiUri, isValidVpa } from "@/domain/payments/upi";
import { removeCashfreeKeys, saveCashfreeKeys, savePaymentSettings, setCashfreeEnabled } from "./actions";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { canStoreSecrets, secretHint } from "@/lib/integrations/secrets";
import { CASHFREE_SECRET_NAME } from "@/domain/payments/cashfree";
import { loadCashfreeSettings } from "@/lib/payments/gateway";

export default function PaymentSettingsPage({ params }: PageProps<"/t/[tenant]/settings/payments">) {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="Payments" description="Take QR orders paid online through your own Cashfree account, or straight to your UPI ID." />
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

  const cf = await loadCashfreeSettings(ctx.db, ctx.tenant.id);
  const hint = ctx.tenant.dataPlane && cf.appId ? await secretHint(await dataPlaneAdmin(ctx.tenant.dataPlane), ctx.tenant.id, CASHFREE_SECRET_NAME) : null;
  const ready = Boolean(cf.appId && cf.verifiedAt && hint);
  const storable = canStoreSecrets();

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-2">
          <CardTitle>Online payments · Cashfree</CardTitle>
          {cf.enabled ? <Badge tone="success">On</Badge> : ready ? <Badge>Off</Badge> : <Badge tone="warning">Not set up</Badge>}
          {ready && <Badge tone={cf.environment === "production" ? "info" : "warning"}>{cf.environment === "production" ? "Live" : "Test mode"}</Badge>}
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-ink-700">
            Customers pay by UPI, card, netbanking or wallet on Cashfree&apos;s secure page. The money goes straight to
            <b> your own Cashfree account</b>; CafeOS never holds it. An order is marked paid only after CafeOS confirms the payment with Cashfree.
          </p>
          {!storable && (
            <Alert tone="warning">This deployment can&apos;t store payment keys yet (SECRETS_ENCRYPTION_KEY is not set). Ask your administrator.</Alert>
          )}
          <FormShell action={saveCashfreeKeys.bind(null, slug)} submitLabel="Save and test keys" pendingLabel="Checking with Cashfree…"
            disabled={!storable} className="grid gap-4 sm:grid-cols-2">
            <SelectField name="environment" label="Mode" defaultValue={cf.environment}
              options={[{ value: "sandbox", label: "Test (sandbox): no real money" }, { value: "production", label: "Live (production)" }]}
              hint="Test and Live keys are different. Use Test keys first." />
            <TextField name="appId" label="App ID" defaultValue={cf.appId} autoComplete="off" maxLength={100} />
            <TextField name="secret" label="Secret Key" type="password" autoComplete="new-password" maxLength={300}
              placeholder={hint ? `Saved ••••${hint} (leave blank to keep)` : ""} className="sm:col-span-2"
              hint="Stored encrypted. Nobody, including CafeOS staff, can read it back." />
          </FormShell>
          {ready && (
            <div className="flex flex-wrap items-start gap-3 border-t border-ink-100 pt-4">
              <FormShell action={setCashfreeEnabled.bind(null, slug, !cf.enabled)} inline
                submitLabel={cf.enabled ? "Turn off online payments" : "Turn on online payments"}>{null}</FormShell>
              <FormShell action={removeCashfreeKeys.bind(null, slug)} inline submitLabel="Remove keys" pendingLabel="Removing…">{null}</FormShell>
            </div>
          )}
          <details className="text-sm text-ink-700">
            <summary className="cursor-pointer font-medium text-brand-700">Where do I find my keys?</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              <li>Sign in to your Cashfree Merchant Dashboard and open <b>Payment Gateway</b>.</li>
              <li>Go to <b>Developers → API Keys</b>, choose Test or Production, and copy the App ID and Secret Key.</li>
              <li>Live keys work only after Cashfree has activated your account (KYC).</li>
              <li>No webhook setup is needed: CafeOS gives Cashfree its notification address with every payment.</li>
            </ol>
          </details>
        </CardContent>
      </Card>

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
