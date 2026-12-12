"use server";

import { redirect } from "next/navigation";
import { newQrToken } from "@/lib/qr";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { bulkTablesSchema, tableSchema } from "@/lib/validation/management";

export async function saveTable(slug: string, tableId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isActive"] });
  const parsed = tableSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const row = { label: v.label, capacity: v.capacity, area: v.area, is_active: v.isActive };
  const result = await tenantAction(slug, "tables.manage", async (ctx) => {
    if (tableId) {
      check(await ctx.db.from("restaurant_tables").update(row).eq("tenant_id", ctx.tenant.id).eq("id", tableId).select("id").single(),
        "This branch already has a table with that label.");
      if (!v.isActive) {
        // A table that is out of use must not accept orders from its printed QR.
        check(await ctx.db.from("qr_codes").update({ is_active: false, deactivated_at: new Date().toISOString() })
          .eq("tenant_id", ctx.tenant.id).eq("table_id", tableId).eq("is_active", true));
      }
      return v.isActive ? "Table saved." : "Table deactivated; its QR code no longer works.";
    }
    const { data } = check(await ctx.db.from("restaurant_tables").insert({ ...row, tenant_id: ctx.tenant.id, branch_id: v.branchId }).select("id").single(),
      "This branch already has a table with that label.");
    check(await ctx.db.rpc("rotate_table_qr", { p_table_id: data!.id, p_token: newQrToken() }));
    return `Table ${v.label} added with a QR code.`;
  });
  return result.ok ? result : { ...result, values: raw };
}

export async function addTables(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = bulkTablesSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const width = String(v.to).length < 2 ? 2 : String(v.to).length;
  const labels = Array.from({ length: v.to - v.from + 1 }, (_, i) => `${v.prefix}${String(v.from + i).padStart(width, "0")}`);
  const result = await tenantAction(slug, "tables.manage", async (ctx) => {
    const { data } = check(await ctx.db.from("restaurant_tables").insert(labels.map((label) => ({
      tenant_id: ctx.tenant.id, branch_id: v.branchId, label, capacity: v.capacity, area: v.area,
    }))).select("id"), `Some of ${labels[0]}–${labels.at(-1)} already exist in this branch.`);
    for (const t of data ?? []) check(await ctx.db.rpc("rotate_table_qr", { p_table_id: t.id, p_token: newQrToken() }));
    return `Added ${labels.length} tables (${labels[0]}–${labels.at(-1)}) with QR codes.`;
  });
  return result.ok ? result : { ...result, values: raw };
}

/** Issues a new QR for the table; the previously printed code stops working. */
export async function regenerateTableQr(slug: string, tableId: string): Promise<FormState> {
  return tenantAction(slug, "tables.manage", async (ctx) => {
    const { data: table } = check(await ctx.db.from("restaurant_tables").select("is_active").eq("tenant_id", ctx.tenant.id).eq("id", tableId).single());
    if (!table?.is_active) throw new ActionError("Activate the table first.");
    check(await ctx.db.rpc("rotate_table_qr", { p_table_id: tableId, p_token: newQrToken() }));
    return "New QR code issued. Print it and replace the old one.";
  });
}

/** Takeaway / counter QR for a branch (one active code per kind). */
export async function regenerateBranchQr(slug: string, branchId: string, kind: "takeaway" | "counter"): Promise<FormState> {
  return tenantAction(slug, "tables.manage", async (ctx) => {
    check(await ctx.db.from("qr_codes").update({ is_active: false, deactivated_at: new Date().toISOString() })
      .eq("tenant_id", ctx.tenant.id).eq("branch_id", branchId).eq("kind", kind).eq("is_active", true));
    check(await ctx.db.from("qr_codes").insert({ tenant_id: ctx.tenant.id, branch_id: branchId, kind, token: newQrToken() }));
    return `New ${kind} QR code issued.`;
  });
}

export async function deleteTable(slug: string, tableId: string): Promise<FormState> {
  const result = await tenantAction(slug, "tables.manage", async (ctx) => {
    const del = await ctx.db.from("restaurant_tables").delete().eq("tenant_id", ctx.tenant.id).eq("id", tableId);
    if (del.error?.code === "23503") throw new ActionError("This table has order history. Deactivate it instead.");
    check(del);
  });
  if (result.ok) redirect(`/t/${slug}/tables`);
  return result;
}

/** Ends the table's open session once its orders are finished, freeing the table. */
export async function clearTable(slug: string, tableId: string): Promise<FormState> {
  return tenantAction(slug, "tables.manage", async (ctx) => {
    const res = await ctx.db.rpc("close_table_session", { p_table_id: tableId });
    if (res.error?.code === "P0001") throw new ActionError("This table still has open orders. Complete or cancel them first.");
    if (res.error?.code === "P0002") throw new ActionError("This table has no open session.");
    check(res);
    return "Table cleared.";
  });
}
