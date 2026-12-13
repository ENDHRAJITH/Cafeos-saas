import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Alert } from "@/components/ui/alert";
import { requireStaff } from "@/lib/auth/tenant";
import { ActionButton } from "@/components/action-button";
import { CheckboxField, FormShell, TextField } from "@/components/form-kit";
import { ImageUpload } from "@/components/image-upload";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { menuImageUrl } from "@/lib/media";
import { removeBusinessLogo, saveBrandColor, saveBusinessProfile, uploadBusinessLogo } from "./actions";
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
  const canEdit = ctx.can("settings.manage");
  return (
    <div className="space-y-6">
    <Card>
      <CardHeader>
        <CardTitle>Branding</CardTitle>
        <CardDescription>Your logo and colour appear on the customer QR menu and in this workspace.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 sm:grid-cols-2">
        <div className="space-y-2">
          <p className="text-sm font-medium text-ink-900">Logo</p>
          <ImageUpload action={uploadBusinessLogo.bind(null, slug)} currentUrl={menuImageUrl(ctx.tenant.dataPlane!.url, p.logo_path, "thumb")}
            disabled={!canEdit} label="Upload logo" hint="Square JPEG, PNG or WebP, up to 5 MB." />
          {canEdit && p.logo_path && <ActionButton size="sm" variant="ghost" action={removeBusinessLogo.bind(null, slug)}>Remove logo</ActionButton>}
        </div>
        <FormShell action={saveBrandColor.bind(null, slug)} disabled={!canEdit} submitLabel="Save colour">
          <TextField name="brandColor" label="Brand colour" type="color" defaultValue={p.brand_primary_color ?? "#175636"}
            hint="Used for buttons. Dark colours work best so white text stays readable." />
          <CheckboxField name="useDefault" label="Use the default green" defaultChecked={!p.brand_primary_color} />
        </FormShell>
      </CardContent>
    </Card>
    <ProfileForm
      action={saveBusinessProfile.bind(null, slug)}
      canEdit={canEdit}
      initial={{
        displayName: p.display_name, legalName: p.legal_name ?? "", taxRegistrationNo: p.tax_registration_no ?? "",
        email: p.email ?? "", phone: p.phone ?? "", addressLine1: p.address_line1 ?? "", addressLine2: p.address_line2 ?? "",
        city: p.city ?? "", state: p.state ?? "", postalCode: p.postal_code ?? "", timezone: p.timezone,
        orderReadyMode: p.order_ready_mode, inventoryDeductionStage: p.inventory_deduction_stage,
        pricesIncludeTax: p.prices_include_tax, allowNegativeStock: p.allow_negative_stock, receiptFooter: p.receipt_footer ?? "",
      }}
    />
    </div>
  );
}
