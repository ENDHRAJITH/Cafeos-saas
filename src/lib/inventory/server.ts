import "server-only";
import type { PostgrestError } from "@supabase/supabase-js";
import type { StaffContext } from "@/lib/auth/tenant";
import { ActionError, check } from "@/lib/tenant-action";
import type { EditorIngredient, EditorUnit } from "@/components/inventory/line-editor";

/**
 * Inventory RPCs raise readable messages with a hint (check_violation) for
 * mistakes the user can fix; those are shown as they are. Anything else maps
 * to the generic safe messages.
 */
export function rpcCheck<T extends { error: PostgrestError | null }>(res: T): T {
  const e = res.error;
  if (e?.hint && e.code === "23514") throw new ActionError(e.message);
  if (e?.code === "42501" && e.hint === "not_allowed" && e.message !== "not allowed") throw new ActionError(e.message);
  if (e?.code === "23514" && /insufficient stock/.test(e.message)) {
    throw new ActionError("Not enough stock for that. Turn on “allow negative stock” in inventory settings or count the stock first.");
  }
  return check(res);
}

export type BranchOption = { id: string; name: string };

/** Branches this staff member can work in. */
export async function staffBranches(ctx: StaffContext): Promise<BranchOption[]> {
  let q = ctx.db.from("branches").select("id, name").eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("created_at");
  if (ctx.branchIds) q = q.in("id", ctx.branchIds);
  const { data } = await q;
  return data ?? [];
}

export function pickBranch(branches: BranchOption[], wanted: unknown): BranchOption | null {
  return branches.find((b) => b.id === wanted) ?? branches[0] ?? null;
}

type UnitRow = { id: string; code: string; name: string; dimension: string; factor_to_base: number };
export async function loadUnits(ctx: StaffContext): Promise<(EditorUnit & { name: string; factor: number })[]> {
  const { data } = await ctx.db.from("units").select("id, code, name, dimension, factor_to_base")
    .or(`tenant_id.is.null,tenant_id.eq.${ctx.tenant.id}`).order("dimension").order("factor_to_base").returns<UnitRow[]>();
  return (data ?? []).map((u) => ({ id: u.id, code: u.code, name: u.name, dimension: u.dimension, factor: Number(u.factor_to_base) }));
}

type IngRow = { id: string; name: string; unit_id: string; last_cost_minor: number | null; units: { code: string; dimension: string } | null };
/** Active ingredients for the line editor, with the stock at `branchId` when given. */
export async function loadIngredientOptions(ctx: StaffContext, branchId?: string | null): Promise<(EditorIngredient & { lastCost: number | null })[]> {
  const [{ data }, stock] = await Promise.all([
    ctx.db.from("ingredients").select("id, name, unit_id, last_cost_minor, units ( code, dimension )")
      .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).eq("is_active", true).order("name").returns<IngRow[]>(),
    branchId
      ? ctx.db.from("ingredient_stock").select("ingredient_id, quantity").eq("tenant_id", ctx.tenant.id).eq("branch_id", branchId)
      : Promise.resolve({ data: [] as { ingredient_id: string; quantity: number }[] }),
  ]);
  const qty = new Map((stock.data ?? []).map((s) => [s.ingredient_id, Number(s.quantity)]));
  return (data ?? []).map((i) => ({
    id: i.id, name: i.name, unitId: i.unit_id, unitCode: i.units?.code ?? "", dimension: i.units?.dimension ?? "",
    stock: branchId ? (qty.get(i.id) ?? 0) : null, lastCost: i.last_cost_minor,
  }));
}
