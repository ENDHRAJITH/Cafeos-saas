"use server";

import { redirect } from "next/navigation";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { formToObject, fieldErrors, type FormState } from "@/lib/validation/tenant";
import { branchSchema, branchSettingsSchema, parseHours, stationSchema } from "@/lib/validation/management";

const BRANCH_BOOLS = ["isActive"];

export async function saveBranch(slug: string, branchId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: BRANCH_BOOLS });
  const parsed = branchSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const row = { code: v.code, name: v.name, phone: v.phone, address: v.address, city: v.city, timezone: v.timezone, is_active: v.isActive };
  let createdId: string | null = null;
  const result = await tenantAction(slug, "branches.manage", async (ctx) => {
    if (branchId) {
      if (!v.isActive) await assertAnotherActiveBranch(ctx.db, ctx.tenant.id, branchId);
      check(await ctx.db.from("branches").update(row).eq("tenant_id", ctx.tenant.id).eq("id", branchId).select("id").single(),
        "Another branch already uses that code.");
      return "Branch saved.";
    }
    const { data } = check(await ctx.db.from("branches").insert({ ...row, tenant_id: ctx.tenant.id }).select("id").single(),
      "Another branch already uses that code.");
    createdId = data!.id as string;
  });
  if (!result.ok) return { ...result, values: raw };
  if (createdId) redirect(`/t/${slug}/branches/${createdId}`);
  return result;
}

async function assertAnotherActiveBranch(db: import("@supabase/supabase-js").SupabaseClient, tenantId: string, branchId: string) {
  const { count } = await db.from("branches").select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).eq("is_active", true).is("deleted_at", null).neq("id", branchId);
  if (!count) throw new ActionError("You need at least one active branch.");
}

/** Soft delete: history (orders, stock) keeps pointing at the branch. */
export async function archiveBranch(slug: string, branchId: string): Promise<FormState> {
  const result = await tenantAction(slug, "branches.manage", async (ctx) => {
    await assertAnotherActiveBranch(ctx.db, ctx.tenant.id, branchId);
    check(await ctx.db.from("branches").update({ deleted_at: new Date().toISOString(), is_active: false })
      .eq("tenant_id", ctx.tenant.id).eq("id", branchId).select("id").single());
  });
  if (result.ok) redirect(`/t/${slug}/branches`);
  return result;
}

export async function saveBranchSettings(slug: string, branchId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["acceptsQrOrders", "acceptsTakeaway", "acceptsDelivery", "kitchenAutoAccept", "cashOrdersRequireStaff"] });
  const parsed = branchSettingsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const result = await tenantAction(slug, "settings.manage", async (ctx) => {
    check(await ctx.db.from("branch_settings").update({
      accepts_qr_orders: v.acceptsQrOrders, accepts_takeaway: v.acceptsTakeaway, accepts_delivery: v.acceptsDelivery,
      kitchen_auto_accept: v.kitchenAutoAccept, cash_orders_require_staff: v.cashOrdersRequireStaff,
      service_charge_bps: v.serviceChargePercent, delivery_charge_minor: v.deliveryCharge, order_ready_mode: v.orderReadyMode,
    }).eq("tenant_id", ctx.tenant.id).eq("branch_id", branchId).select("branch_id").single());
    return "Ordering settings saved.";
  });
  return result.ok ? result : { ...result, values: raw };
}

export async function saveHours(slug: string, branchId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = parseHours(fd);
  if (!parsed.ok) return { ok: false, errors: parsed.errors, message: "Check the highlighted days." };
  return tenantAction(slug, "settings.manage", async (ctx) => {
    check(await ctx.db.rpc("set_business_hours", { p_branch_id: branchId, p_hours: parsed.hours }));
    return "Opening hours saved.";
  });
}

export async function saveStation(slug: string, stationId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isActive"] });
  const parsed = stationSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const result = await tenantAction(slug, "settings.manage", async (ctx) => {
    const row = { name: v.name, sort_order: v.sortOrder, is_active: v.isActive };
    if (stationId) {
      check(await ctx.db.from("kitchen_stations").update(row).eq("tenant_id", ctx.tenant.id).eq("id", stationId).select("id").single(),
        "This branch already has a station with that name.");
      return "Station saved.";
    }
    check(await ctx.db.from("kitchen_stations").insert({ ...row, tenant_id: ctx.tenant.id, branch_id: v.branchId }).select("id").single(),
      "This branch already has a station with that name.");
    return "Station added.";
  });
  return result.ok ? result : { ...result, values: raw };
}
