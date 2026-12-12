import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageSkeleton } from "@/components/ui/skeleton";
import { FormShell, SelectField, TextField } from "@/components/form-kit";
import { InvoiceDocument } from "@/components/billing/invoice-document";
import { requirePlatformUser } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { PAYMENT_METHODS } from "@/domain/billing/billing";
import { requestTime } from "@/lib/utils";
import { PrintButton } from "@/app/t/[tenant]/(app)/tables/print/print-button";
import { loadInvoice } from "../billing-data";
import { markInvoicePaid, voidInvoice } from "../actions";

export default function InvoicePage({ params }: PageProps<"/platform/billing/[id]">) {
  return (
    <div className="space-y-6">
      <Link href="/platform/billing" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900 print:hidden"><ArrowLeft className="size-4" />Billing</Link>
      <Suspense fallback={<PageSkeleton />}><Invoice params={params} /></Suspense>
    </div>
  );
}

async function Invoice({ params }: { params: PageProps<"/platform/billing/[id]">["params"] }) {
  const user = await requirePlatformUser();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await controlPlaneSession();
  const data = await loadInvoice(db, id);
  if (!data) notFound();
  const canBill = user.role === "super_admin" || user.role === "billing";
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(requestTime()));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={`/platform/tenants/${data.invoice.tenant_id}`} className="text-sm text-brand-700 hover:underline">{data.buyer.display_name}</Link>
        <PrintButton />
      </div>
      <InvoiceDocument invoice={data.invoice} seller={data.seller} buyer={data.buyer} />
      {canBill && data.invoice.status === "open" && (
        <div className="grid gap-6 lg:grid-cols-2 print:hidden">
          <Card>
            <CardHeader><CardTitle>Record payment</CardTitle></CardHeader>
            <CardContent>
              <FormShell action={markInvoicePaid.bind(null, id)} submitLabel="Mark as paid">
                <SelectField name="method" label="Paid by" defaultValue="bank_transfer" options={Object.entries(PAYMENT_METHODS).map(([value, label]) => ({ value, label }))} />
                <TextField name="reference" label="Reference (UTR / transaction ID)" maxLength={120} />
                <TextField name="paidOn" label="Money received on" type="date" defaultValue={today} />
                <p className="text-xs text-ink-500">Only record a payment after you can see it in the bank / UPI account. It is audit-logged with your name.</p>
              </FormShell>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Void invoice</CardTitle></CardHeader>
            <CardContent>
              <FormShell action={voidInvoice.bind(null, id)} submitLabel="Void invoice">
                <TextField name="reason" label="Reason" maxLength={300} placeholder="Issued by mistake / goodwill credit" />
              </FormShell>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
