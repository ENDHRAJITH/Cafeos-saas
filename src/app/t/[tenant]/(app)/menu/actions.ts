"use server";

import { randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { slugify } from "@/domain/tenancy/host";
import { removeMenuImage, uploadMenuImage } from "@/lib/media";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import {
  addonGroupSchema, addonSchema, availabilitySchema, branchOverrideSchema, categorySchema, productSchema, uuid, variantSchema,
} from "@/lib/validation/management";

const withValues = (r: FormState, raw: Record<string, unknown>): FormState => (r.ok ? r : { ...r, values: raw });

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------
export async function saveCategory(slug: string, categoryId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isActive"] });
  const parsed = categorySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return withValues(await tenantAction(slug, "menu.manage", async (ctx) => {
    if (v.parentId) {
      // One level of nesting: the parent must be a top-level category other than this one.
      const { data: parent } = await ctx.db.from("categories").select("id, parent_id").eq("tenant_id", ctx.tenant.id)
        .eq("id", v.parentId).is("deleted_at", null).maybeSingle();
      if (!parent || parent.parent_id || parent.id === categoryId) {
        throw new ActionError("Choose a top-level category as the parent.", { parentId: ["Not allowed"] });
      }
      if (categoryId) {
        const { count } = await ctx.db.from("categories").select("id", { count: "exact", head: true })
          .eq("tenant_id", ctx.tenant.id).eq("parent_id", categoryId).is("deleted_at", null);
        if (count) throw new ActionError("This category has sub-categories, so it can't be nested.", { parentId: ["Not allowed"] });
      }
    }
    const row = { name: v.name, description: v.description, parent_id: v.parentId, sort_order: v.sortOrder, is_active: v.isActive };
    if (categoryId) {
      check(await ctx.db.from("categories").update(row).eq("tenant_id", ctx.tenant.id).eq("id", categoryId).select("id").single());
      return "Category saved.";
    }
    const base = slugify(v.name) || "category";
    for (let attempt = 0; attempt < 3; attempt++) {
      const slugValue = attempt === 0 ? base : `${base.slice(0, 40)}-${randomBytes(3).toString("hex")}`;
      const res = await ctx.db.from("categories").insert({ ...row, tenant_id: ctx.tenant.id, slug: slugValue }).select("id").single();
      if (res.error?.code === "23505") continue;
      check(res);
      return "Category added.";
    }
    throw new ActionError("Could not create the category. Try a different name.");
  }), raw);
}

export async function archiveCategory(slug: string, categoryId: string): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    const [{ count: items }, { count: children }] = await Promise.all([
      ctx.db.from("products").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).eq("category_id", categoryId).is("deleted_at", null),
      ctx.db.from("categories").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).eq("parent_id", categoryId).is("deleted_at", null),
    ]);
    if (items || children) throw new ActionError("Move or archive its items and sub-categories first.");
    check(await ctx.db.from("categories").update({ deleted_at: new Date().toISOString(), is_active: false })
      .eq("tenant_id", ctx.tenant.id).eq("id", categoryId).select("id").single());
    return "Category archived.";
  });
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------
const PRODUCT_BOOLS = ["isAvailable", "isFeatured", "isSeasonal"];

export async function saveProduct(slug: string, productId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: PRODUCT_BOOLS });
  const parsed = productSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const row = {
    name: v.name, description: v.description, category_id: v.categoryId, base_price_minor: v.basePrice, food_type: v.foodType,
    sku: v.sku, allergens: v.allergens, tags: v.tags, prep_time_minutes: v.prepTimeMinutes, tax_setting_id: v.taxSettingId,
    kitchen_station_id: v.kitchenStationId, sort_order: v.sortOrder, is_available: v.isAvailable, is_featured: v.isFeatured, is_seasonal: v.isSeasonal,
  };
  let createdId: string | null = null;
  const result = await tenantAction(slug, "menu.manage", async (ctx) => {
    if (productId) {
      check(await ctx.db.from("products").update(row).eq("tenant_id", ctx.tenant.id).eq("id", productId).is("deleted_at", null).select("id").single(),
        "Another item already uses that SKU.");
      return "Item saved.";
    }
    const { data } = check(await ctx.db.from("products").insert({ ...row, tenant_id: ctx.tenant.id }).select("id").single(),
      "Another item already uses that SKU.");
    createdId = data!.id as string;
  });
  if (!result.ok) return { ...result, values: raw };
  if (createdId) redirect(`/t/${slug}/menu/products/${createdId}?created=1`);
  return result;
}

export async function archiveProduct(slug: string, productId: string): Promise<FormState> {
  const result = await tenantAction(slug, "menu.manage", async (ctx) => {
    check(await ctx.db.from("products").update({ deleted_at: new Date().toISOString(), is_available: false })
      .eq("tenant_id", ctx.tenant.id).eq("id", productId).select("id").single());
  });
  if (result.ok) redirect(`/t/${slug}/menu`);
  return result;
}

/** Quick "86" toggle from the menu list. */
export async function setProductAvailable(slug: string, productId: string, available: boolean): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    check(await ctx.db.from("products").update({ is_available: available }).eq("tenant_id", ctx.tenant.id).eq("id", productId).select("id").single());
    return available ? "Back on the menu." : "Marked sold out.";
  });
}

export async function uploadProductImage(slug: string, productId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    const { data: product } = check(await ctx.db.from("products").select("image_path").eq("tenant_id", ctx.tenant.id).eq("id", productId).single());
    const up = await uploadMenuImage(ctx.db, ctx.tenant.id, "products", fd.get("image"));
    if (!up.ok) throw new ActionError(up.message);
    const res = await ctx.db.from("products").update({ image_path: up.path }).eq("tenant_id", ctx.tenant.id).eq("id", productId).select("id").single();
    if (res.error) { await removeMenuImage(ctx.db, ctx.tenant.id, up.path); check(res); }
    await removeMenuImage(ctx.db, ctx.tenant.id, product?.image_path ?? null);
    return "Photo updated.";
  });
}

export async function removeProductImage(slug: string, productId: string): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    const { data: product } = check(await ctx.db.from("products").select("image_path").eq("tenant_id", ctx.tenant.id).eq("id", productId).single());
    check(await ctx.db.from("products").update({ image_path: null }).eq("tenant_id", ctx.tenant.id).eq("id", productId).select("id").single());
    await removeMenuImage(ctx.db, ctx.tenant.id, product?.image_path ?? null);
    return "Photo removed.";
  });
}

export async function uploadCategoryImage(slug: string, categoryId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    const { data: cat } = check(await ctx.db.from("categories").select("image_path").eq("tenant_id", ctx.tenant.id).eq("id", categoryId).single());
    const up = await uploadMenuImage(ctx.db, ctx.tenant.id, "categories", fd.get("image"));
    if (!up.ok) throw new ActionError(up.message);
    const res = await ctx.db.from("categories").update({ image_path: up.path }).eq("tenant_id", ctx.tenant.id).eq("id", categoryId).select("id").single();
    if (res.error) { await removeMenuImage(ctx.db, ctx.tenant.id, up.path); check(res); }
    await removeMenuImage(ctx.db, ctx.tenant.id, cat?.image_path ?? null);
    return "Category picture updated.";
  });
}

export async function removeCategoryImage(slug: string, categoryId: string): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    const { data: cat } = check(await ctx.db.from("categories").select("image_path").eq("tenant_id", ctx.tenant.id).eq("id", categoryId).single());
    check(await ctx.db.from("categories").update({ image_path: null }).eq("tenant_id", ctx.tenant.id).eq("id", categoryId).select("id").single());
    await removeMenuImage(ctx.db, ctx.tenant.id, cat?.image_path ?? null);
    return "Picture removed.";
  });
}

// ---------------------------------------------------------------------------
// Variants
// ---------------------------------------------------------------------------
export async function saveVariant(slug: string, productId: string, variantId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isDefault", "isActive"] });
  const parsed = variantSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return withValues(await tenantAction(slug, "menu.manage", async (ctx) => {
    const isDefault = v.isDefault && v.isActive;
    if (isDefault) {
      let q = ctx.db.from("product_variants").update({ is_default: false }).eq("tenant_id", ctx.tenant.id).eq("product_id", productId).eq("is_default", true);
      if (variantId) q = q.neq("id", variantId);
      check(await q);
    }
    const row = { name: v.name, price_minor: v.price, is_default: isDefault, is_active: v.isActive, sort_order: v.sortOrder };
    if (variantId) {
      check(await ctx.db.from("product_variants").update(row).eq("tenant_id", ctx.tenant.id).eq("id", variantId).select("id").single(), "This item already has a size with that name.");
      return "Size saved.";
    }
    check(await ctx.db.from("product_variants").insert({ ...row, tenant_id: ctx.tenant.id, product_id: productId }).select("id").single(), "This item already has a size with that name.");
    return "Size added.";
  }), raw);
}

/** Deletes an unused variant; one that appears on past orders is deactivated instead. */
export async function removeVariant(slug: string, variantId: string): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    const del = await ctx.db.from("product_variants").delete().eq("tenant_id", ctx.tenant.id).eq("id", variantId);
    if (del.error?.code === "23503") {
      check(await ctx.db.from("product_variants").update({ is_active: false, is_default: false }).eq("tenant_id", ctx.tenant.id).eq("id", variantId));
      return "Used on past orders, so it was deactivated instead.";
    }
    check(del);
    return "Size removed.";
  });
}

// ---------------------------------------------------------------------------
// Add-on groups attached to a product
// ---------------------------------------------------------------------------
export async function setProductAddonGroups(slug: string, productId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const ids = fd.getAll("addonGroupIds").map(String);
  if (!ids.every((id) => uuid.safeParse(id).success)) return { ok: false, message: "Invalid selection." };
  return tenantAction(slug, "menu.manage", async (ctx) => {
    const { data: current } = check(await ctx.db.from("product_addons").select("addon_group_id").eq("tenant_id", ctx.tenant.id).eq("product_id", productId));
    const have = new Set((current ?? []).map((r) => r.addon_group_id as string));
    const removed = [...have].filter((id) => !ids.includes(id));
    const added = ids.filter((id) => !have.has(id));
    if (removed.length) check(await ctx.db.from("product_addons").delete().eq("tenant_id", ctx.tenant.id).eq("product_id", productId).in("addon_group_id", removed));
    if (added.length) {
      check(await ctx.db.from("product_addons").insert(added.map((id) => ({
        tenant_id: ctx.tenant.id, product_id: productId, addon_group_id: id, sort_order: ids.indexOf(id),
      }))));
    }
    return "Add-ons updated.";
  });
}

// ---------------------------------------------------------------------------
// Branch overrides and availability windows
// ---------------------------------------------------------------------------
export async function saveBranchOverride(slug: string, productId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isListed", "isAvailable"] });
  const parsed = branchOverrideSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return withValues(await tenantAction(slug, "menu.manage", async (ctx) => {
    const isDefault = v.priceOverride === null && v.isListed && v.isAvailable;
    if (isDefault) {
      check(await ctx.db.from("product_branch_overrides").delete().eq("tenant_id", ctx.tenant.id).eq("product_id", productId).eq("branch_id", v.branchId));
      return "Branch uses the standard menu settings.";
    }
    check(await ctx.db.from("product_branch_overrides").upsert({
      tenant_id: ctx.tenant.id, product_id: productId, branch_id: v.branchId,
      price_override_minor: v.priceOverride, is_listed: v.isListed, is_available: v.isAvailable, updated_at: new Date().toISOString(),
    }, { onConflict: "product_id,branch_id" }));
    return "Branch settings saved.";
  }), raw);
}

export async function addAvailability(slug: string, productId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { arrays: ["weekdays"] });
  const parsed = availabilitySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return withValues(await tenantAction(slug, "menu.manage", async (ctx) => {
    check(await ctx.db.from("product_availability").insert({
      tenant_id: ctx.tenant.id, product_id: productId, branch_id: v.branchId, weekdays: [...new Set(v.weekdays)].sort(),
      start_time: v.startTime, end_time: v.endTime, start_date: v.startDate, end_date: v.endDate,
    }));
    return "Schedule added.";
  }), raw);
}

export async function removeAvailability(slug: string, windowId: string): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    check(await ctx.db.from("product_availability").delete().eq("tenant_id", ctx.tenant.id).eq("id", windowId));
    return "Schedule removed.";
  });
}

// ---------------------------------------------------------------------------
// Add-on groups and options
// ---------------------------------------------------------------------------
export async function saveAddonGroup(slug: string, groupId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isActive"] });
  const parsed = addonGroupSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return withValues(await tenantAction(slug, "menu.manage", async (ctx) => {
    const row = { name: v.name, min_select: v.minSelect, max_select: v.maxSelect, is_active: v.isActive };
    if (groupId) {
      check(await ctx.db.from("addon_groups").update(row).eq("tenant_id", ctx.tenant.id).eq("id", groupId).select("id").single(), "A group with that name exists.");
      return "Group saved.";
    }
    check(await ctx.db.from("addon_groups").insert({ ...row, tenant_id: ctx.tenant.id }).select("id").single(), "A group with that name exists.");
    return "Group added.";
  }), raw);
}

export async function saveAddon(slug: string, groupId: string, addonId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isAvailable"] });
  const parsed = addonSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return withValues(await tenantAction(slug, "menu.manage", async (ctx) => {
    const row = { name: v.name, price_minor: v.price, food_type: v.foodType, is_available: v.isAvailable, sort_order: v.sortOrder };
    if (addonId) {
      check(await ctx.db.from("addons").update(row).eq("tenant_id", ctx.tenant.id).eq("id", addonId).select("id").single(), "This group already has that option.");
      return "Option saved.";
    }
    check(await ctx.db.from("addons").insert({ ...row, tenant_id: ctx.tenant.id, group_id: groupId }).select("id").single(), "This group already has that option.");
    return "Option added.";
  }), raw);
}

export async function removeAddon(slug: string, addonId: string): Promise<FormState> {
  return tenantAction(slug, "menu.manage", async (ctx) => {
    const del = await ctx.db.from("addons").delete().eq("tenant_id", ctx.tenant.id).eq("id", addonId);
    if (del.error?.code === "23503") {
      check(await ctx.db.from("addons").update({ is_available: false }).eq("tenant_id", ctx.tenant.id).eq("id", addonId));
      return "Used on past orders, so it was marked unavailable instead.";
    }
    check(del);
    return "Option removed.";
  });
}
