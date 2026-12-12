"use server";

import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { notifyAfterOrderChange } from "@/lib/whatsapp/worker";
import { isKitchenStatus, KITCHEN_NEXT } from "@/domain/kitchen/tickets";
import type { FormState } from "@/lib/validation/tenant";

/**
 * Moves a kitchen ticket one step. Reads the ticket (kitchen.view) rather than
 * the order, so kitchen staff need no access to bills or prices. The database
 * function checks the permission for the target status and branch access.
 */
export async function advanceTicket(slug: string, orderId: string, from: string): Promise<FormState> {
  if (!isKitchenStatus(from)) return { ok: false, message: "This ticket can't be moved from here." };
  const step = KITCHEN_NEXT[from];
  return tenantAction(slug, step.to === "completed" ? "orders.update_status" : "kitchen.update", async (ctx) => {
    const { data: t } = await ctx.db.from("kitchen_tickets").select("status").eq("tenant_id", ctx.tenant.id).eq("order_id", orderId).maybeSingle();
    if (!t) throw new ActionError("Ticket not found.");
    if (t.status !== from) throw new ActionError("Someone already updated this ticket.");
    const res = await ctx.db.rpc("transition_order", { p_order_id: orderId, p_to: step.to, p_reason: null });
    if (res.error?.code === "23514") throw new ActionError("Someone already updated this ticket.");
    check(res);
    notifyAfterOrderChange(ctx.tenant.dataPlane);
    return step.to === "ready" ? "Marked ready." : step.to === "completed" ? "Picked up." : "Updated.";
  });
}
