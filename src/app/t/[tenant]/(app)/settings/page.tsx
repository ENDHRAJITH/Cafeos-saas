import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Alert } from "@/components/ui/alert";
import { requireStaff } from "@/lib/auth/tenant";
import { saveBusinessProfile } from "./actions";
import { ProfileForm } from "./profile-form";

export default function SettingsPage({ params }: PageProps<"/t/[tenant]/settings">) {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="Business settings" description="Profile, receipts and how orders flow through your cafe." />
      <Suspense fallback={<PageSkeleton />}><Settings params={params} /></Suspense>
    </div>
  );
}

async function Settings({ params }: { params: PageProps<"/t/[tenant]/settings">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "dashboard.view");
  const { data: p, error } = await ctx.db.from("business_profile").select("*").eq("tenant_id", ctx.tenant.id).maybeSingle();
  if (error || !p) return <Alert tone="danger">Business settings could not be loaded.</Alert>;
  return (
    <ProfileForm
      action={saveBusinessProfile.bind(null, slug)}
      canEdit={ctx.can("settings.manage")}
      initial={{
        displayName: p.display_name, legalName: p.legal_name ?? "", taxRegistrationNo: p.tax_registration_no ?? "",
        email: p.email ?? "", phone: p.phone ?? "", addressLine1: p.address_line1 ?? "", addressLine2: p.address_line2 ?? "",
        city: p.city ?? "", state: p.state ?? "", postalCode: p.postal_code ?? "", timezone: p.timezone,
        orderReadyMode: p.order_ready_mode, inventoryDeductionStage: p.inventory_deduction_stage,
        pricesIncludeTax: p.prices_include_tax, allowNegativeStock: p.allow_negative_stock, receiptFooter: p.receipt_footer ?? "",
      }}
    />
  );
}
