"use server";

import { check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { taxSettingSchema } from "@/lib/validation/management";

export async function saveTax(slug: string, taxId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isDefault", "isActive"] });
  const parsed = taxSettingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const half = Math.floor(v.ratePercent / 2);
  const components = v.split === "cgst_sgst"
    ? [{ name: "CGST", rate_bps: half }, { name: "SGST", rate_bps: v.ratePercent - half }]
    : [];
  const row = { name: v.name, rate_bps: v.ratePercent, components, is_default: v.isDefault && v.isActive, is_active: v.isActive };

  const result = await tenantAction(slug, "settings.manage", async (ctx) => {
    // Only one default: clear the current one first (unique partial index).
    if (row.is_default) {
      let q = ctx.db.from("tax_settings").update({ is_default: false }).eq("tenant_id", ctx.tenant.id).eq("is_default", true);
      if (taxId) q = q.neq("id", taxId);
      check(await q);
    }
    if (taxId) {
      check(await ctx.db.from("tax_settings").update(row).eq("tenant_id", ctx.tenant.id).eq("id", taxId).select("id").single(), "A tax rate with that name exists.");
      return "Tax rate saved.";
    }
    check(await ctx.db.from("tax_settings").insert({ ...row, tenant_id: ctx.tenant.id }).select("id").single(), "A tax rate with that name exists.");
    return "Tax rate added.";
  });
  return result.ok ? result : { ...result, values: raw };
}
