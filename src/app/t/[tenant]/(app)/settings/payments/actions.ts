"use server";

import { check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { paymentSettingsSchema } from "@/lib/validation/management";

export async function savePaymentSettings(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["upiEnabled"] });
  const parsed = paymentSettingsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return tenantAction(slug, "settings.manage", async (ctx) => {
    // RLS (settings.manage) authorizes the write again in the database.
    check(await ctx.db.from("payment_settings").upsert({
      tenant_id: ctx.tenant.id,
      upi_enabled: v.upiEnabled,
      upi_vpa: v.upiVpa || null,
      upi_payee_name: v.upiPayeeName || null,
    }, { onConflict: "tenant_id" }).select("tenant_id").single());
    return v.upiEnabled ? "UPI payments are on." : "Payment settings saved.";
  });
}
