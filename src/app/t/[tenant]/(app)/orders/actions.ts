"use server";

import { z } from "zod";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import type { Permission } from "@/domain/rbac/permissions";
import type { FormState } from "@/lib/validation/tenant";

const STALE = "This order was already updated by someone else. The list has been refreshed.";

/** Sends an unpaid ("pay at counter") QR order to the kitchen. Payment stays unpaid. */
export async function confirmOrder(slug: string, orderId: string): Promise<FormState> {
  return tenantAction(slug, "orders.update_status", async (ctx) => {
    const res = await ctx.db.rpc("confirm_unpaid_order", { p_order_id: orderId });
    if (res.error?.code === "23514") throw new ActionError(STALE);
    check(res);
    return "Order confirmed and sent to the kitchen.";
  });
}

const NEXT: Record<string, { to: string; permission: Permission; done: string }> = {
  confirmed: { to: "accepted", permission: "kitchen.update", done: "Order accepted." },
  accepted: { to: "preparing", permission: "kitchen.update", done: "Marked as preparing." },
  preparing: { to: "ready", permission: "kitchen.update", done: "Marked as ready." },
  ready: { to: "completed", permission: "orders.update_status", done: "Order completed." },
};

/** Moves an order one step forward. `from` guards against double clicks and stale screens. */
export async function advanceOrder(slug: string, orderId: string, from: string): Promise<FormState> {
  const step = NEXT[from];
  if (!step) return { ok: false, message: "This order can't be moved forward from here." };
  return tenantAction(slug, step.permission, async (ctx) => {
    const { data: cur } = await ctx.db.from("orders").select("status").eq("tenant_id", ctx.tenant.id).eq("id", orderId).maybeSingle();
    if (!cur) throw new ActionError("Order not found.");
    if (cur.status !== from) throw new ActionError(STALE);
    const res = await ctx.db.rpc("transition_order", { p_order_id: orderId, p_to: step.to, p_reason: null });
    if (res.error?.code === "23514") throw new ActionError(STALE);
    check(res);
    return step.done;
  });
}

const reasonSchema = z.string().trim().min(3, "Give a short reason (at least 3 characters).").max(300);

export async function cancelOrder(slug: string, orderId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const reason = reasonSchema.safeParse(fd.get("reason") ?? "");
  if (!reason.success) return { ok: false, errors: { reason: [reason.error.issues[0].message] } };
  return tenantAction(slug, "orders.cancel", async (ctx) => {
    const res = await ctx.db.rpc("transition_order", { p_order_id: orderId, p_to: "cancelled", p_reason: reason.data });
    if (res.error?.code === "23514") throw new ActionError("This order can no longer be cancelled.");
    check(res);
    return "Order cancelled.";
  });
}
