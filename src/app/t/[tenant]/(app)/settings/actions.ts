"use server";

import { revalidatePath } from "next/cache";
import { assertStaff } from "@/lib/auth/tenant";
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
