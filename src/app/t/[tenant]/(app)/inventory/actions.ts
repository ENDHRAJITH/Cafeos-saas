"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { adjustmentSchema, ingredientSchema, inventorySettingsSchema, recipeSchema } from "@/lib/validation/inventory";
import { rpcCheck } from "@/lib/inventory/server";
import { ADJUSTMENT_KINDS } from "@/domain/inventory/inventory";

const id = z.uuid();

export async function saveIngredient(slug: string, ingredientId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isPerishable", "isActive"] });
  const parsed = ingredientSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  if (ingredientId && !id.safeParse(ingredientId).success) return { ok: false, message: "Unknown ingredient." };
  const v = parsed.data;
  const res = await tenantAction(slug, "inventory.manage", async (ctx) => {
    const { data: unit } = await ctx.db.from("units").select("id").eq("id", v.unitId).or(`tenant_id.is.null,tenant_id.eq.${ctx.tenant.id}`).maybeSingle();
    if (!unit) throw new ActionError("Choose a unit.");
    const row = {
      name: v.name, sku: v.sku, category: v.category, min_stock: v.minStock, reorder_qty: v.reorderQty,
      default_supplier_id: v.defaultSupplierId, is_perishable: v.isPerishable, is_active: v.isActive,
      ...(v.cost !== null ? { last_cost_minor: v.cost } : {}),
    };
    if (ingredientId) {
      // The stock unit can only change while nothing has moved (quantities are held in it).
      const { data: cur } = check(await ctx.db.from("ingredients").select("unit_id").eq("tenant_id", ctx.tenant.id).eq("id", ingredientId).single());
      if (cur?.unit_id !== v.unitId) {
        const { count } = await ctx.db.from("stock_movements").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).eq("ingredient_id", ingredientId);
        if (count) throw new ActionError("The unit can't change after stock has moved. Create a new ingredient instead.");
      }
      check(await ctx.db.from("ingredients").update({ ...row, unit_id: v.unitId }).eq("tenant_id", ctx.tenant.id).eq("id", ingredientId).select("id").single(),
        "An ingredient with that name already exists.");
      return "Ingredient saved.";
    }
    check(await ctx.db.from("ingredients").insert({ ...row, unit_id: v.unitId, tenant_id: ctx.tenant.id }).select("id").single(),
      "An ingredient with that name already exists.");
    return `${v.name} added.`;
  });
  return res.ok ? res : { ...res, values: raw };
}

export async function archiveIngredient(slug: string, ingredientId: string): Promise<FormState> {
  return tenantAction(slug, "inventory.manage", async (ctx) => {
    check(await ctx.db.from("ingredients").update({ deleted_at: new Date().toISOString(), is_active: false })
      .eq("tenant_id", ctx.tenant.id).eq("id", ingredientId).select("id").single());
    return "Ingredient archived. Recipes that used it no longer deduct it.";
  });
}

export async function postAdjustment(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = adjustmentSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: fieldErrors(parsed.error).items?.[0], errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const res = await tenantAction(slug, "inventory.manage", async (ctx) => {
    rpcCheck(await ctx.db.rpc("post_stock_adjustment", {
      p_tenant: ctx.tenant.id, p_branch: v.branchId, p_kind: v.kind, p_notes: v.notes, p_items: v.items,
    }));
  });
  if (!res.ok) return { ...res, values: raw };
  redirect(`/t/${slug}/inventory?branch=${v.branchId}&saved=${encodeURIComponent(ADJUSTMENT_KINDS[v.kind])}`);
}

export async function saveRecipe(slug: string, productId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = recipeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: fieldErrors(parsed.error).items?.[0], errors: fieldErrors(parsed.error), values: raw };
  if (!id.safeParse(productId).success) return { ok: false, message: "Unknown item." };
  const v = parsed.data;
  return tenantAction(slug, "recipes.manage", async (ctx) => {
    rpcCheck(await ctx.db.rpc("save_recipe", {
      p_tenant: ctx.tenant.id, p_product: productId, p_variant: v.variantId, p_yield: v.yieldQty, p_notes: v.notes, p_items: v.items,
    }));
    return v.items.length ? "Recipe saved. New orders use it." : "Recipe removed. This item no longer uses stock.";
  });
}

export async function saveInventorySettings(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["allowNegative"] });
  const parsed = inventorySettingsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  return tenantAction(slug, "inventory.manage", async (ctx) => {
    if (!ctx.can("settings.manage")) throw new ActionError("Only staff who manage settings can change this.");
    rpcCheck(await ctx.db.rpc("set_inventory_settings", { p_tenant: ctx.tenant.id, p_stage: parsed.data.stage, p_allow_negative: parsed.data.allowNegative }));
    return "Inventory settings saved.";
  });
}
