"use server";

import { unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requestMeta } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { dataPlaneAdmin, isTenantOperational, resolveTenantBySlug } from "@/lib/tenancy/resolve";
import { IDEMPOTENCY_KEY_RE, upiClaimSchema } from "@/lib/validation/ordering";
import { env } from "@/lib/env";
import { cashfreeCustomerId, cashfreePhone } from "@/domain/payments/cashfree";
import { CashfreeError, createOrder } from "@/lib/payments/cashfree";
import { loadGateway } from "@/lib/payments/gateway";
import { RazorpayError, createOrder as createRazorpayOrder } from "@/lib/payments/razorpay";

export type ClaimState = { ok: boolean; message?: string; error?: string };

/**
 * Customer says "I've paid by UPI". This only records the claim and flags the
 * order for staff: it never marks the order paid. The order id plus the secret
 * checkout key from the customer's link authorize the call; the database checks
 * the key again.
 */
export async function claimUpiPaid(slug: string, orderId: string, key: string, _prev: ClaimState, fd: FormData): Promise<ClaimState> {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !IDEMPOTENCY_KEY_RE.test(key)) return { ok: false, message: "Order not found." };
    const parsed = upiClaimSchema.safeParse({ reference: String(fd.get("reference") ?? "") });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message };

    const { ip } = await requestMeta();
    const [ipOk, orderOk] = await Promise.all([
      rateLimit(`upi-claim:ip:${ip ?? "unknown"}`, 30, 600),
      rateLimit(`upi-claim:order:${orderId}`, 6, 600),
    ]);
    if (!ipOk || !orderOk) return { ok: false, message: "Too many tries. Please wait a few minutes or tell our staff." };

    const tenant = await resolveTenantBySlug(slug);
    if (!tenant || !isTenantOperational(tenant) || !tenant.dataPlane) return { ok: false, message: "Order not found." };
    const db = await dataPlaneAdmin(tenant.dataPlane);
    const { error } = await db.rpc("claim_upi_payment", {
      p_tenant: tenant.id, p_order_id: orderId, p_order_key: key, p_reference: parsed.data.reference || null,
    });
    if (error) {
      const hint = (error as { hint?: string }).hint;
      if (error.code === "P0002") return { ok: false, message: "Order not found." };
      if (hint === "upi_disabled") return { ok: false, message: "UPI payments aren't available right now. Please pay at the counter." };
      if (hint === "not_payable") return { ok: false, message: "This order isn't waiting for a payment." };
      console.error(JSON.stringify({ level: "error", msg: "claim_upi_payment failed", tenant: tenant.id, code: error.code }));
      return { ok: false, message: "Something went wrong. Please try again or tell our staff." };
    }
    revalidatePath(`/order/${slug}/o/${orderId}`);
    return { ok: true, message: "Thanks! Our staff will check the payment and confirm it here." };
  } catch (err) {
    unstable_rethrow(err);
    console.error(JSON.stringify({ level: "error", msg: "claimUpiPaid crashed", error: String(err) }));
    return { ok: false, message: "Something went wrong. Please try again or tell our staff." };
  }
}

export type OnlinePayResult =
  | { ok: true; provider: "cashfree"; sessionId: string; mode: "sandbox" | "production" }
  | { ok: true; provider: "razorpay"; keyId: string; orderId: string; amountMinor: number; currency: string;
      businessName: string; description: string; prefill: { name?: string; contact?: string } }
  | { ok: false; message: string; needPhone?: boolean };

type Attempt = {
  reuse: boolean; provider: "cashfree" | "razorpay"; payment_id: string; provider_order_id: string; environment: "sandbox" | "production";
  checkout_session?: string; amount_minor?: number; currency?: string; order_number?: number; key_id?: string | null;
  customer_id?: string | null; customer_name?: string | null; customer_phone?: string | null;
};

/**
 * Customer taps "Pay online". The database prices the attempt from the order
 * (the browser sends no amount) and picks the business's gateway (Cashfree or
 * Razorpay); then that gateway creates a checkout on the business's own
 * account. Paying there does NOT mark the order paid; only the server's check
 * with the gateway (on return, by webhook or by the reconcile job) does.
 */
export async function startOnlinePayment(slug: string, orderId: string, key: string, phoneInput: string | null): Promise<OnlinePayResult> {
  const fail = "We couldn't start the online payment. Please try again or pay at the counter.";
  const off = "Online payments aren't available right now. Please pay at the counter.";
  try {
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !IDEMPOTENCY_KEY_RE.test(key)) return { ok: false, message: "Order not found." };
    if (phoneInput !== null && (typeof phoneInput !== "string" || phoneInput.length > 20)) return { ok: false, message: "Enter a valid phone number.", needPhone: true };

    const { ip } = await requestMeta();
    const [ipOk, orderOk] = await Promise.all([
      rateLimit(`cf-start:ip:${ip ?? "unknown"}`, 30, 600),
      rateLimit(`cf-start:order:${orderId}`, 10, 600),
    ]);
    if (!ipOk || !orderOk) return { ok: false, message: "Too many tries. Please wait a few minutes or tell our staff." };

    const tenant = await resolveTenantBySlug(slug);
    if (!tenant || !isTenantOperational(tenant) || !tenant.dataPlane) return { ok: false, message: "Order not found." };
    const admin = await dataPlaneAdmin(tenant.dataPlane);

    const { data, error } = await admin.rpc("start_gateway_payment", { p_tenant: tenant.id, p_order_id: orderId, p_order_key: key });
    if (error) {
      const hint = (error as { hint?: string }).hint;
      if (error.code === "P0002") return { ok: false, message: "Order not found." };
      if (hint === "gateway_disabled") return { ok: false, message: off };
      if (hint === "not_payable") return { ok: false, message: "This order isn't waiting for a payment." };
      console.error(JSON.stringify({ level: "error", msg: "start_gateway_payment failed", tenant: tenant.id, code: error.code }));
      return { ok: false, message: fail };
    }
    const a = data as Attempt;
    const gw = await loadGateway(admin, tenant.id, a.provider);
    if (!gw) {
      await admin.rpc("abandon_gateway_payment", { p_tenant: tenant.id, p_payment_id: a.payment_id, p_reason: "gateway keys missing" });
      return { ok: false, message: off };
    }
    const note = `Order ${a.order_number} ${tenant.displayName}`;

    if (gw.provider === "razorpay") {
      // Razorpay asks for the phone in its own form when we don't have one.
      const contact = cashfreePhone(a.customer_phone) ?? cashfreePhone(phoneInput);
      const prefill = {
        ...(a.customer_name ? { name: a.customer_name.slice(0, 100) } : {}),
        ...(contact ? { contact } : {}),
      };
      const ok = (rzpOrderId: string) => ({
        ok: true as const, provider: "razorpay" as const, keyId: gw.creds.keyId, orderId: rzpOrderId,
        amountMinor: a.amount_minor!, currency: a.currency!, businessName: tenant.displayName, description: note, prefill,
      });
      if (a.reuse && a.checkout_session) return ok(a.checkout_session);
      try {
        const order = await createRazorpayOrder(gw.creds, {
          receipt: a.provider_order_id, amountMinor: a.amount_minor!, currency: a.currency!,
          notes: { cafeos_payment: a.provider_order_id, cafeos_order: String(a.order_number ?? "") },
        });
        if (!order.id) throw new RazorpayError("Razorpay did not return an order id", 502);
        const { error: attachErr } = await admin.rpc("attach_gateway_session", {
          p_tenant: tenant.id, p_payment_id: a.payment_id, p_session: order.id,
          p_expires_at: new Date(Date.now() + 30 * 60_000).toISOString(), p_provider_ref: order.id,
        });
        if (attachErr) throw new Error(`attach failed: ${attachErr.message}`);
        return ok(order.id);
      } catch (err) {
        await admin.rpc("abandon_gateway_payment", { p_tenant: tenant.id, p_payment_id: a.payment_id, p_reason: String((err as Error).message ?? err).slice(0, 200) });
        console.error(JSON.stringify({ level: "error", msg: "razorpay create order failed", tenant: tenant.id,
          status: err instanceof RazorpayError ? err.status : null, error: err instanceof RazorpayError ? err.message : String(err) }));
        return { ok: false, message: fail };
      }
    }

    if (a.reuse && a.checkout_session) return { ok: true, provider: "cashfree", sessionId: a.checkout_session, mode: a.environment };
    const phone = cashfreePhone(a.customer_phone) ?? cashfreePhone(phoneInput);
    if (!phone) {
      await admin.rpc("abandon_gateway_payment", { p_tenant: tenant.id, p_payment_id: a.payment_id, p_reason: "no phone number" });
      return { ok: false, message: "Enter your mobile number to pay online.", needPhone: true };
    }
    const appUrl = env().APP_URL.replace(/\/$/, "");
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    try {
      const cf = await createOrder(gw.creds, {
        orderId: a.provider_order_id, amountMinor: a.amount_minor!, currency: a.currency!,
        customer: { id: cashfreeCustomerId(a.customer_id, phone), phone, name: a.customer_name },
        returnUrl: `${appUrl}/order/${slug}/o/${orderId}?k=${encodeURIComponent(key)}&paid=1`,
        notifyUrl: `${appUrl}/api/payments/cashfree/${slug}`,
        expiresAt, note,
      });
      const { error: attachErr } = await admin.rpc("attach_gateway_session", {
        p_tenant: tenant.id, p_payment_id: a.payment_id, p_session: cf.payment_session_id,
        p_expires_at: cf.order_expiry_time ?? expiresAt.toISOString(), p_provider_ref: cf.cf_order_id != null ? String(cf.cf_order_id) : null,
      });
      if (attachErr) throw new Error(`attach failed: ${attachErr.message}`);
      return { ok: true, provider: "cashfree", sessionId: cf.payment_session_id!, mode: a.environment };
    } catch (err) {
      await admin.rpc("abandon_gateway_payment", { p_tenant: tenant.id, p_payment_id: a.payment_id, p_reason: String((err as Error).message ?? err).slice(0, 200) });
      console.error(JSON.stringify({ level: "error", msg: "cashfree create order failed", tenant: tenant.id,
        status: err instanceof CashfreeError ? err.status : null, error: err instanceof CashfreeError ? err.message : String(err) }));
      return { ok: false, message: fail };
    }
  } catch (err) {
    unstable_rethrow(err);
    console.error(JSON.stringify({ level: "error", msg: "startOnlinePayment crashed", error: String(err) }));
    return { ok: false, message: fail };
  }
}
