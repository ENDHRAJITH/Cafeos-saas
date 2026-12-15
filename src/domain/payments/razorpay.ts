import { createHmac, timingSafeEqual } from "node:crypto";
import { REFUND_ID_RE, type GatewayOutcome } from "./cashfree";

/**
 * Pure Razorpay rules (no network). Field names follow Razorpay's REST API v1
 * (the same endpoints the official `razorpay` Node SDK calls).
 */
export const RAZORPAY_API_BASE = "https://api.razorpay.com/v1";
export const RAZORPAY_CHECKOUT_SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";
export const RAZORPAY_SECRET_NAME = "razorpay.key_secret";
export const RAZORPAY_WEBHOOK_SECRET_NAME = "razorpay.webhook_secret";

/** Key IDs look like rzp_test_… (Test mode) or rzp_live_… (Live mode). */
export const RAZORPAY_KEY_ID_RE = /^rzp_(test|live)_[A-Za-z0-9]{6,40}$/;
export const RAZORPAY_SECRET_RE = /^[A-Za-z0-9]{10,64}$/;
/** Razorpay's own order ids. */
export const RAZORPAY_ORDER_ID_RE = /^order_[A-Za-z0-9]{6,40}$/;

export type RazorpayEnvironment = "sandbox" | "production";

export function razorpayEnvironment(keyId: string): RazorpayEnvironment {
  return keyId.startsWith("rzp_live_") ? "production" : "sandbox";
}

export type RzpOrder = { id?: string; receipt?: string | null; status?: string; amount?: number; amount_paid?: number; currency?: string };
export type RzpPayment = {
  id?: string; order_id?: string | null; status?: string; amount?: number; currency?: string; method?: string;
  error_code?: string | null; error_description?: string | null; created_at?: number;
};
export type RzpRefund = {
  id?: string; payment_id?: string; amount?: number; currency?: string; status?: string; receipt?: string | null;
  notes?: Record<string, string> | unknown[];
};

/** Razorpay's "upi" / "card" / "netbanking" / "wallet" / "emi" / "paylater" → our method names. */
export function razorpayMethod(method: string | undefined): string | null {
  switch (method) {
    case "upi": return "upi";
    case "card": case "emi": return "card";
    case "netbanking": return "netbanking";
    case "wallet": case "paylater": return "wallet";
    default: return method ?? null;
  }
}

/**
 * What Razorpay's own API says about one of our orders, reduced to what the
 * database needs. Only a captured payment counts as paid. An authorized one
 * must be captured first (see `capturable`). Without either, the attempt
 * stays pending until it is past its expiry, then fails.
 */
export function resolveRazorpayOutcome(payments: RzpPayment[], attemptExpired: boolean): GatewayOutcome {
  const ok = payments.find((p) => p.status === "captured" || p.status === "refunded");
  if (ok) {
    return {
      outcome: "paid", amountMinor: Number.isSafeInteger(ok.amount) ? ok.amount! : null, currency: ok.currency ?? null,
      providerPaymentId: ok.id ?? null, method: razorpayMethod(ok.method), failure: null,
    };
  }
  if (attemptExpired && !payments.some((p) => p.status === "authorized" || p.status === "created")) {
    const last = payments.find((p) => p.status === "failed");
    return { outcome: "failed", amountMinor: null, currency: null, providerPaymentId: null, method: null,
             failure: last?.error_code ?? "EXPIRED" };
  }
  return { outcome: "pending", amountMinor: null, currency: null, providerPaymentId: null, method: null, failure: null };
}

/**
 * An authorized payment the server may capture: exactly the attempt's amount
 * and currency. Anything else is left alone (Razorpay returns uncaptured money
 * to the customer by itself) and never marks the order paid.
 */
export function capturable(payments: RzpPayment[], amountMinor: number, currency: string): RzpPayment | null {
  return payments.find((p) => p.status === "authorized" && p.amount === amountMinor && p.currency === currency && !!p.id) ?? null;
}

export function razorpayRefundOutcome(r: RzpRefund): "processed" | "processing" | "failed" {
  switch (r.status) {
    case "processed": return "processed";
    case "failed": return "failed";
    default: return "processing";
  }
}

/**
 * Razorpay webhook signature: hex(HMAC-SHA256(rawBody, webhookSecret)) in
 * X-Razorpay-Signature. Constant-time compare.
 */
export function verifyRazorpaySignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature || !secret || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const got = Buffer.from(signature, "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export type RazorpayWebhookTarget =
  | { kind: "payment"; razorpayOrderId: string }
  | { kind: "refund"; paymentId: string; refundId: string }
  | { kind: "ignored" };

/**
 * Which of our records a webhook is about. Only ids in the expected format are
 * accepted; amounts and statuses in the body are never used (the server
 * fetches the truth from Razorpay).
 */
export function razorpayWebhookTarget(payload: unknown): RazorpayWebhookTarget {
  const p = payload as { event?: unknown; payload?: Record<string, { entity?: Record<string, unknown> }> } | null;
  if (!p || typeof p.event !== "string" || !p.payload || typeof p.payload !== "object") return { kind: "ignored" };
  const refund = p.payload.refund?.entity;
  if (p.event.startsWith("refund.") && refund && typeof refund.receipt === "string" && REFUND_ID_RE.test(refund.receipt)
      && typeof refund.payment_id === "string" && /^pay_[A-Za-z0-9]{6,40}$/.test(refund.payment_id)) {
    return { kind: "refund", paymentId: refund.payment_id, refundId: refund.receipt };
  }
  const orderId = p.payload.payment?.entity?.order_id ?? p.payload.order?.entity?.id;
  if ((p.event.startsWith("payment.") || p.event.startsWith("order.")) && typeof orderId === "string" && RAZORPAY_ORDER_ID_RE.test(orderId)) {
    return { kind: "payment", razorpayOrderId: orderId };
  }
  return { kind: "ignored" };
}
