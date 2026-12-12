"use server";

import { randomBytes } from "node:crypto";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { couponSchema } from "@/lib/validation/management";
import { OFFER_CODE_PREFIX } from "@/domain/promotions/promotions";
import { zonedDayStart } from "@/lib/utils";

/** Creates or updates an offer (applied by itself) or a coupon code. loyalty.manage; RLS checks again; audited. */
export async function saveCoupon(slug: string, id: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { arrays: ["days", "channels", "branchIds"], booleans: ["firstOrderOnly", "isActive"] });
  const parsed = couponSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return tenantAction(slug, "loyalty.manage", async (ctx) => {
    const { data: bp } = await ctx.db.from("business_profile").select("timezone").eq("tenant_id", ctx.tenant.id).maybeSingle();
    const tz = bp?.timezone ?? "Asia/Kolkata";
    const row = {
      tenant_id: ctx.tenant.id,
      name: v.name, description: v.description, kind: v.kind, value: v.value,
      max_discount_minor: v.kind === "percent" ? v.maxDiscount : null,
      min_order_minor: v.minOrder ?? 0,
      starts_at: v.startsOn ? zonedDayStart(v.startsOn, tz, 0) : null,
      ends_at: v.endsOn ? zonedDayStart(v.endsOn, tz, 1) : null,          // through the end of that day
      valid_days: v.days.length > 0 && v.days.length < 7 ? [...new Set(v.days)].sort() : null,
      valid_from: v.fromTime, valid_to: v.toTime,
      channels: v.channels, branch_ids: v.branchIds.length ? v.branchIds : null,
      usage_limit_total: v.usageLimitTotal, usage_limit_per_customer: v.usageLimitPerCustomer,
      first_order_only: v.firstOrderOnly, is_active: v.isActive, auto_apply: v.type === "offer",
    };
    if (id) {
      const { data: cur } = await ctx.db.from("coupons").select("auto_apply").eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle();
      if (!cur) throw new ActionError("Not found. It may have been removed.");
      if (cur.auto_apply !== row.auto_apply) throw new ActionError("An offer can't be turned into a code (or back). Create a new one instead.");
      const patch = v.type === "code" ? { ...row, code: v.code } : row;
      check(await ctx.db.from("coupons").update(patch).eq("tenant_id", ctx.tenant.id).eq("id", id).select("id").single(), "That code is already used by another coupon.");
      return "Saved.";
    }
    const code = v.type === "code" ? v.code : `${OFFER_CODE_PREFIX}${randomBytes(5).toString("hex").toUpperCase()}`;
    check(await ctx.db.from("coupons").insert({ ...row, code }).select("id").single(), "That code is already used by another coupon.");
    return v.type === "offer" ? "Offer created." : `Coupon ${code} created.`;
  });
}

export async function setCouponActive(slug: string, id: string, active: boolean): Promise<FormState> {
  return tenantAction(slug, "loyalty.manage", async (ctx) => {
    check(await ctx.db.from("coupons").update({ is_active: active }).eq("tenant_id", ctx.tenant.id).eq("id", id).select("id").single());
    return active ? "Switched on." : "Switched off.";
  });
}

/** Only coupons that were never used can be deleted; used ones are switched off instead (history stays). */
export async function deleteCoupon(slug: string, id: string): Promise<FormState> {
  return tenantAction(slug, "loyalty.manage", async (ctx) => {
    const res = await ctx.db.from("coupons").delete().eq("tenant_id", ctx.tenant.id).eq("id", id).select("id");
    if (res.error?.code === "23503") throw new ActionError("This has been used on orders, so it can't be deleted. Switch it off instead.");
    check(res);
    if (!res.data?.length) throw new ActionError("Not found. It may have been removed.");
    return "Deleted.";
  });
}
