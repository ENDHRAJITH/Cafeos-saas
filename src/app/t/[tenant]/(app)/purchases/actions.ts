"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { purchaseOrderSchema, receiptSchema, supplierSchema } from "@/lib/validation/inventory";
import { rpcCheck } from "@/lib/inventory/server";

const id = z.uuid();

export async function saveSupplier(slug: string, supplierId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["isActive"] });
  const parsed = supplierSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  if (supplierId && !id.safeParse(supplierId).success) return { ok: false, message: "Unknown supplier." };
  const v = parsed.data;
  const row = {
    name: v.name, contact_name: v.contactName, phone: v.phone, email: v.email, tax_registration_no: v.taxNo, address: v.address,
    payment_terms_days: v.paymentTermsDays, notes: v.notes, is_active: v.isActive,
  };
  const res = await tenantAction(slug, "suppliers.manage", async (ctx) => {
    if (supplierId) {
      check(await ctx.db.from("suppliers").update(row).eq("tenant_id", ctx.tenant.id).eq("id", supplierId).select("id").single(), "A supplier with that name already exists.");
      return "Supplier saved.";
    }
    check(await ctx.db.from("suppliers").insert({ ...row, tenant_id: ctx.tenant.id }).select("id").single(), "A supplier with that name already exists.");
    return `${v.name} added.`;
  });
  return res.ok ? res : { ...res, values: raw };
}

export async function savePurchaseOrder(slug: string, poId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = purchaseOrderSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: fieldErrors(parsed.error).items?.[0], errors: fieldErrors(parsed.error), values: raw };
  if (poId && !id.safeParse(poId).success) return { ok: false, message: "Unknown purchase order." };
  const v = parsed.data;
  let saved: string | null = null;
  const res = await tenantAction(slug, "purchases.manage", async (ctx) => {
    const { data } = rpcCheck(await ctx.db.rpc("save_purchase_order", {
      p_tenant: ctx.tenant.id, p_po: poId, p_branch: v.branchId, p_supplier: v.supplierId, p_expected: v.expectedDate, p_notes: v.notes, p_items: v.items,
    }));
    saved = data as string;
  });
  if (!res.ok || !saved) return { ...res, values: raw };
  redirect(`/t/${slug}/purchases/${saved}?saved=1`);
}

export async function setPoStatus(slug: string, poId: string, action: "submit" | "approve" | "cancel" | "close", _prev: FormState, fd: FormData): Promise<FormState> {
  const reason = String(fd.get("reason") ?? "").trim().slice(0, 200);
  const permission = action === "approve" ? "purchases.approve" : "purchases.manage";
  return tenantAction(slug, permission, async (ctx) => {
    if (!id.safeParse(poId).success) throw new ActionError("Unknown purchase order.");
    rpcCheck(await ctx.db.rpc("set_purchase_order_status", { p_po: poId, p_action: action, p_reason: reason || null }));
    return { submit: "Sent for approval.", approve: "Approved. You can receive the goods when they arrive.", cancel: "Purchase order cancelled.", close: "Purchase order closed." }[action];
  });
}

export async function receiveGoods(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = receiptSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: fieldErrors(parsed.error).items?.[0], errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  let receipt: string | null = null;
  const res = await tenantAction(slug, "purchases.manage", async (ctx) => {
    const { data } = rpcCheck(await ctx.db.rpc("receive_goods", {
      p_tenant: ctx.tenant.id, p_branch: v.branchId, p_supplier: v.supplierId, p_po: v.purchaseOrderId, p_notes: v.notes, p_items: v.items,
    }));
    const { data: gr } = await ctx.db.from("goods_receipts").select("receipt_number").eq("id", data as string).single();
    receipt = gr?.receipt_number ?? "Receipt";
  });
  if (!res.ok || !receipt) return { ...res, values: raw };
  redirect(v.purchaseOrderId ? `/t/${slug}/purchases/${v.purchaseOrderId}?received=${encodeURIComponent(receipt)}`
    : `/t/${slug}/inventory?branch=${v.branchId}&saved=${encodeURIComponent(`Delivery ${receipt}`)}`);
}
