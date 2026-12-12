import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageSkeleton } from "@/components/ui/skeleton";
import { InvoiceDocument } from "@/components/billing/invoice-document";
import { requireStaff } from "@/lib/auth/tenant";
import { isControlPlaneConfigured } from "@/lib/env";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { loadInvoice } from "@/app/platform/(console)/billing/billing-data";
import { PrintButton } from "../../../tables/print/print-button";

export default function TenantInvoicePage({ params }: PageProps<"/t/[tenant]/settings/billing/[invoiceId]">) {
  return (
    <div className="max-w-4xl space-y-6">
      <Suspense fallback={<PageSkeleton />}><Invoice params={params} /></Suspense>
    </div>
  );
}

async function Invoice({ params }: { params: PageProps<"/t/[tenant]/settings/billing/[invoiceId]">["params"] }) {
  const { tenant: slug, invoiceId } = await params;
  const ctx = await requireStaff(slug, "settings.manage");
  if (!isControlPlaneConfigured() || !/^[0-9a-f-]{36}$/.test(invoiceId)) notFound();
  // Pinned to this business's id: another business's invoice id is simply not found.
  const data = await loadInvoice(controlPlaneAdmin(), invoiceId, ctx.tenant.id);
  if (!data || data.invoice.status === "draft") notFound();
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={`/t/${slug}/settings/billing`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft className="size-4" />Plan & billing</Link>
        <PrintButton />
      </div>
      <InvoiceDocument invoice={data.invoice} seller={data.seller} buyer={data.buyer} />
    </>
  );
}
