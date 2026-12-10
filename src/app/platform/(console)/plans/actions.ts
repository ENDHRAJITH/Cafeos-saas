"use server";

import { redirect } from "next/navigation";
import { revalidatePath, updateTag } from "next/cache";
import { assertPlatformRole } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { auditPlatform } from "@/lib/audit";
import { parseMajorToMinor } from "@/domain/money";
import { isFeatureKey } from "@/domain/plans/features";
import { fieldErrors, formToObject, planSchema, type FormState } from "@/lib/validation/tenant";

const limit = (v: string) => (v === "" ? null : Number(v));

export async function savePlan(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await assertPlatformRole(["super_admin", "billing"]);
  const raw = formToObject(fd, { arrays: ["features"], booleans: ["isPublic", "isActive"] });
  const parsed = planSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const p = parsed.data;

  const row = {
    code: p.code, name: p.name, description: p.description || null, tier: p.tier,
    infrastructure_model: p.infrastructureModel, currency: p.currency,
    price_monthly_minor: p.priceMonthly ? parseMajorToMinor(p.priceMonthly) : null,
    price_annual_minor: p.priceAnnual ? parseMajorToMinor(p.priceAnnual) : null,
    trial_days: p.trialDays, grace_period_days: p.gracePeriodDays,
    features: p.features.filter(isFeatureKey),
    limits: { branches: limit(p.limitBranches), staff: limit(p.limitStaff), products: limit(p.limitProducts), tables: limit(p.limitTables) },
    sort_order: p.sortOrder, is_public: p.isPublic, is_active: p.isActive,
  };

  // Session client: the plans RLS write policy re-checks the platform role in the database.
  const db = await controlPlaneSession();
  const { data, error } = p.id
    ? await db.from("subscription_plans").update(row).eq("id", p.id).select("id")
    : await db.from("subscription_plans").insert(row).select("id");
  if (error) {
    if (error.code === "23505") return { ok: false, errors: { code: ["A plan with this code already exists"] }, values: raw };
    return { ok: false, message: error.message, values: raw };
  }
  if (!data?.length) return { ok: false, message: "You do not have permission to change plans.", values: raw };

  await auditPlatform({
    actorId: user.id, actorType: "platform_user", action: p.id ? "plan.update" : "plan.create",
    targetType: "subscription_plan", targetId: data[0].id, metadata: { code: row.code, monthly: row.price_monthly_minor, annual: row.price_annual_minor },
  });
  updateTag("plans");
  revalidatePath("/platform/plans");
  redirect("/platform/plans");
}
