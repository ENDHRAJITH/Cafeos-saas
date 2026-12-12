"use server";

import { check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { loyaltySettingsSchema } from "@/lib/validation/management";

export async function saveLoyaltySettings(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isEnabled"] });
  const parsed = loyaltySettingsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return tenantAction(slug, "loyalty.manage", async (ctx) => {
    // Stored as points per ₹1 (per 100 paise); the form asks per ₹100.
    check(await ctx.db.from("loyalty_settings").upsert({
      tenant_id: ctx.tenant.id, is_enabled: v.isEnabled, points_per_100_minor: v.pointsPer100 / 100,
      point_value_minor: v.pointValue, min_redeem_points: v.minRedeemPoints, max_redeem_pct_bps: v.maxRedeemPct,
    }, { onConflict: "tenant_id" }).select("tenant_id").single());
    return v.isEnabled ? "Loyalty points are on." : "Saved. Loyalty points are off.";
  });
}
