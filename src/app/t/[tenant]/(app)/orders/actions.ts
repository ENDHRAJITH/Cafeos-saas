"use server";

import { z } from "zod";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { notifyAfterOrderChange } from "@/lib/whatsapp/worker";
import type { Permission } from "@/domain/rbac/permissions";
import type { FormState } from "@/lib/validation/tenant";
import { formatMoney, parseMajorToMinor } from "@/domain/money";
import { refundIdFor, refundOutcome } from "@/domain/payments/cashfree";
import { CashfreeError, createRefund } from "@/lib/payments/cashfree";
import { loadGateway } from "@/lib/payments/gateway";
import { razorpayRefundOutcome } from "@/domain/payments/razorpay";
import { RazorpayError, createRefund as createRazorpayRefund, findRefund as findRazorpayRefund } from "@/lib/payments/razorpay";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";

const STALE = "This order was already updated by someone else. The list has been refreshed.";

/** Sends an unpaid ("pay at counter") QR order to the kitchen. Payment stays unpaid. */
export async function confirmOrder(slug: string, orderId: string): Promise<FormState> {
  return tenantAction(slug, "orders.update_status", async (ctx) => {
    const res = await ctx.db.rpc("confirm_unpaid_order", { p_order_id: orderId });
    if (res.error?.code === "23514") throw new ActionError(STALE);
    check(res);
    notifyAfterOrderChange(ctx.tenant.dataPlane);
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
    notifyAfterOrderChange(ctx.tenant.dataPlane);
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
    notifyAfterOrderChange(ctx.tenant.dataPlane);
    return "Order cancelled.";
  });
}

const METHOD_LABEL = { cash: "Cash", upi: "UPI", card: "Card" } as const;
type ManualMethod = keyof typeof METHOD_LABEL;

/**
 * Staff record that the full amount was received. For "upi" an open customer
 * claim is captured; staff must have checked their UPI app or bank first.
 * A customer's claim alone never marks an order paid.
 */
export async function recordPayment(slug: string, orderId: string, method: ManualMethod): Promise<FormState> {
  if (!(method in METHOD_LABEL)) return { ok: false, message: "Choose cash, UPI or card." };
  return tenantAction(slug, "payments.record_manual", async (ctx) => {
    const res = await ctx.db.rpc("record_order_payment", { p_order_id: orderId, p_method: method });
    if (res.error?.code === "23514") throw new ActionError("This order is already paid or can't take a payment. The list has been refreshed.");
    check(res);
    notifyAfterOrderChange(ctx.tenant.dataPlane);
    return `${METHOD_LABEL[method]} payment recorded.`;
  });
}

/** The customer said they paid by UPI but the money isn't there. The customer is asked to try again. */
export async function rejectPaymentClaim(slug: string, orderId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const reason = reasonSchema.safeParse(fd.get("reason") ?? "");
  if (!reason.success) return { ok: false, errors: { reason: [reason.error.issues[0].message] } };
  return tenantAction(slug, "payments.record_manual", async (ctx) => {
    const res = await ctx.db.rpc("reject_upi_claim", { p_order_id: orderId, p_reason: reason.data });
    if (res.error?.code === "23514") throw new ActionError("There's no payment claim waiting on this order any more.");
    check(res);
    return "Marked as not received. The customer will be asked to pay again.";
  });
}

/**
 * Refund (part of) an online payment. The database checks payments.refund,
 * branch access and that refunds never exceed the payment; then the gateway (Cashfree or Razorpay) is
 * asked to send the money back. The request key makes double clicks safe.
 */
export async function refundOnlinePayment(slug: string, paymentId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const amountMinor = parseMajorToMinor(String(fd.get("amount") ?? ""));
  const reason = String(fd.get("reason") ?? "").trim();
  const key = String(fd.get("key") ?? "");
  const errors: Record<string, string[]> = {};
  if (!amountMinor || amountMinor <= 0) errors.amount = ["Enter an amount"];
  if (reason.length < 3 || reason.length > 300) errors.reason = ["Give a reason (3 to 300 characters)"];
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return { ok: false, message: "Please reload the page and try again." };
  if (Object.keys(errors).length) return { ok: false, errors, values: { amount: String(fd.get("amount") ?? ""), reason } };

  return tenantAction(slug, "payments.refund", async (ctx) => {
    if (!ctx.tenant.dataPlane) throw new ActionError("Refunds are unavailable right now.");
    const res = await ctx.db.rpc("request_gateway_refund", { p_payment_id: paymentId, p_amount_minor: amountMinor, p_reason: reason, p_key: key });
    if (res.error) {
      const hint = (res.error as { hint?: string }).hint;
      if (res.error.code === "23514" && !hint) throw new ActionError("That is more than what is left to refund on this payment.");
      if (hint === "not_refundable") throw new ActionError("This payment can't be refunded here.");
      if (hint === "forbidden") throw new ActionError("You don't have permission to refund payments.");
      check(res);
    }
    const r = res.data as { refund_id: string; status: string; amount_minor: number; provider: "cashfree" | "razorpay";
      provider_order_id: string; provider_payment_id: string | null; environment: string; reason: string };
    if (r.status === "processed") return "This refund was already completed.";
    if (r.status === "processing") return "This refund is already on its way.";
    if (r.status === "failed") throw new ActionError("This refund failed earlier. Start a new one.");

    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
    const gw = await loadGateway(admin, ctx.tenant.id, r.provider);
    const name = r.provider === "razorpay" ? "Razorpay" : "Cashfree";
    if (!gw || gw.creds.environment !== r.environment) {
      throw new ActionError(`Your ${name} keys for this payment's mode are not saved, so the refund can't be sent. Settings → Payments.`);
    }
    const refundId = refundIdFor(r.refund_id);
    try {
      let outcome: "processed" | "processing" | "failed";
      let providerRefundId: string | null;
      let failure: string | null;
      if (gw.provider === "razorpay") {
        if (!r.provider_payment_id) throw new ActionError("This payment has no Razorpay payment id yet, so it can't be refunded.");
        // Found again by its receipt first, so pressing Refund twice never refunds twice.
        const rz = (await findRazorpayRefund(gw.creds, r.provider_payment_id, refundId))
          ?? (await createRazorpayRefund(gw.creds, r.provider_payment_id, refundId, r.amount_minor, r.reason));
        outcome = razorpayRefundOutcome(rz);
        providerRefundId = rz.id ?? null;
        failure = outcome === "failed" ? "Razorpay could not process the refund" : null;
      } else {
        const cf = await createRefund(gw.creds, r.provider_order_id, refundId, r.amount_minor, r.reason);
        outcome = refundOutcome(cf);
        providerRefundId = cf.cf_refund_id != null ? String(cf.cf_refund_id) : null;
        failure = cf.status_description ?? null;
      }
      const { error } = await admin.rpc("set_refund_result", {
        p_tenant: ctx.tenant.id, p_refund_id: r.refund_id, p_outcome: outcome, p_provider_refund_id: providerRefundId, p_failure: failure,
      });
      if (error) throw new Error(error.message);
      if (outcome === "failed") throw new ActionError(`${name} did not accept the refund${failure ? `: ${failure}` : "."}`);
      return outcome === "processed"
        ? `Refunded ${formatMoney(r.amount_minor)}.`
        : `Refund of ${formatMoney(r.amount_minor)} sent to ${name}. Banks usually take 5–7 working days.`;
    } catch (err) {
      if (err instanceof ActionError) throw err;
      const status = err instanceof CashfreeError || err instanceof RazorpayError ? err.status : 0;
      if (status >= 400 && status < 500) {
        const message = (err as Error).message;
        await admin.rpc("set_refund_result", { p_tenant: ctx.tenant.id, p_refund_id: r.refund_id, p_outcome: "failed", p_provider_refund_id: null, p_failure: message });
        throw new ActionError(`${name} refused the refund: ${message}`);
      }
      // Network trouble or a gateway outage: the refund stays "requested" and
      // the reconcile job (or pressing Refund again with the same form) retries it.
      console.error(JSON.stringify({ level: "error", msg: "gateway refund call failed", provider: r.provider, tenant: ctx.tenant.id, error: String(err) }));
      throw new ActionError(`Couldn't reach ${name}. The refund is saved and will be retried; you can also press Refund again.`);
    }
  });
}
