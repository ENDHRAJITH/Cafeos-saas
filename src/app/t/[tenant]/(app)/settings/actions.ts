"use server";

import { revalidatePath } from "next/cache";
import { assertStaff } from "@/lib/auth/tenant";
import { HEX_COLOR_RE, isUsableBrandColor } from "@/lib/branding";
import { removeMenuImage, uploadMenuImage } from "@/lib/media";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { businessProfileSchema, fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";

/**
 * Updates the business profile through the staff member's RLS-enforced client:
 * the database independently requires settings.manage and an active tenant,
 * and the audit trigger records the before/after values.
 */
export async function saveBusinessProfile(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await assertStaff(slug, "settings.manage");
  const raw = formToObject(fd, { booleans: ["pricesIncludeTax", "allowNegativeStock"] });
  const parsed = businessProfileSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const blank = (s?: string) => (s ? s : null);

  const { data, error } = await ctx.db.from("business_profile").update({
    display_name: v.displayName, legal_name: blank(v.legalName), tax_registration_no: blank(v.taxRegistrationNo),
    email: blank(v.email), phone: blank(v.phone), address_line1: blank(v.addressLine1), address_line2: blank(v.addressLine2),
    city: blank(v.city), state: blank(v.state), postal_code: blank(v.postalCode), timezone: v.timezone,
    order_ready_mode: v.orderReadyMode, inventory_deduction_stage: v.inventoryDeductionStage,
    prices_include_tax: v.pricesIncludeTax, allow_negative_stock: v.allowNegativeStock, receipt_footer: blank(v.receiptFooter),
  }).eq("tenant_id", ctx.tenant.id).select("tenant_id");

  if (error) return { ok: false, message: "Could not save settings. Please try again.", values: raw };
  if (!data?.length) return { ok: false, message: "You do not have permission to change these settings.", values: raw };
  revalidatePath(`/t/${slug}`, "layout");
  return { ok: true, message: "Settings saved." };
}

// ---------------------------------------------------------------------------
// Branding: logo and brand colour (shown on the customer menu and staff app)
// ---------------------------------------------------------------------------
export async function uploadBusinessLogo(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  return tenantAction(slug, "settings.manage", async (ctx) => {
    const { data: p } = check(await ctx.db.from("business_profile").select("logo_path").eq("tenant_id", ctx.tenant.id).single());
    const up = await uploadMenuImage(ctx.db, ctx.tenant.id, "branding", fd.get("image"));
    if (!up.ok) throw new ActionError(up.message);
    const res = await ctx.db.from("business_profile").update({ logo_path: up.path }).eq("tenant_id", ctx.tenant.id).select("tenant_id").single();
    if (res.error) { await removeMenuImage(ctx.db, ctx.tenant.id, up.path); check(res); }
    await removeMenuImage(ctx.db, ctx.tenant.id, p?.logo_path ?? null);
    return "Logo updated.";
  });
}

export async function removeBusinessLogo(slug: string): Promise<FormState> {
  return tenantAction(slug, "settings.manage", async (ctx) => {
    const { data: p } = check(await ctx.db.from("business_profile").select("logo_path").eq("tenant_id", ctx.tenant.id).single());
    check(await ctx.db.from("business_profile").update({ logo_path: null }).eq("tenant_id", ctx.tenant.id).select("tenant_id").single());
    await removeMenuImage(ctx.db, ctx.tenant.id, p?.logo_path ?? null);
    return "Logo removed.";
  });
}

export async function saveBrandColor(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["useDefault"] });
  const color = String(raw.brandColor ?? "").trim();
  if (!raw.useDefault && !isUsableBrandColor(color)) {
    return { ok: false, values: raw, errors: { brandColor: [HEX_COLOR_RE.test(color)
      ? "This colour is too light for white button text. Pick a darker shade."
      : "Pick a colour."] } };
  }
  return tenantAction(slug, "settings.manage", async (ctx) => {
    check(await ctx.db.from("business_profile").update({ brand_primary_color: raw.useDefault ? null : color.toLowerCase() })
      .eq("tenant_id", ctx.tenant.id).select("tenant_id").single());
    return raw.useDefault ? "Using the default colour." : "Brand colour saved.";
  });
}
