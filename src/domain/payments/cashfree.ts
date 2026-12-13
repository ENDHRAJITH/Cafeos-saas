import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Pure Cashfree Payment Gateway rules (no network). Field names follow
 * Cashfree's PG API (x-api-version 2026-01-01, the version the official
 * `cashfree-pg` SDK 6.x sends).
 */
export const CASHFREE_API_VERSION = "2026-01-01";
export const CASHFREE_SECRET_NAME = "cashfree.client_secret";
export type CashfreeEnvironment = "sandbox" | "production";

export const CASHFREE_BASE: Record<CashfreeEnvironment, string> = {
  sandbox: "https://sandbox.cashfree.com/pg",
  production: "https://api.cashfree.com/pg",
};

/** Our Cashfree order ids: "cafeos_" + the payment attempt's uuid without dashes. */
export const PROVIDER_ORDER_ID_RE = /^cafeos_[0-9a-f]{32}$/;
/** Our Cashfree refund ids: "rf_" + the refund's uuid without dashes. */
export const REFUND_ID_RE = /^rf_([0-9a-f]{32})$/;

export const APP_ID_RE = /^[A-Za-z0-9_.-]{6,100}$/;

export function refundIdFor(refundUuid: string): string {
  return `rf_${refundUuid.replace(/-/g, "").toLowerCase()}`;
}

export function refundUuidFrom(refundId: string): string | null {
  const m = REFUND_ID_RE.exec(refundId);
  if (!m) return null;
  const h = m[1];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Paise → rupees with at most two decimals, as Cashfree expects. */
export function toMajor(minor: number): number {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error("amount must be a non-negative integer of paise");
  return Math.round(minor) / 100;
}

/** Rupees (as Cashfree reports them) → paise. */
export function toMinor(major: unknown): number | null {
  const n = typeof major === "string" ? Number(major) : major;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

/**
 * Cashfree wants a 10-digit number for Indian customers ("+" prefix for any
 * other country). Accepts what we store (E.164) or what a customer types.
 */
export function cashfreePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.replace(/[\s()-]/g, "");
  if (/^\+91[6-9]\d{9}$/.test(s)) return s.slice(3);
  if (/^(?:0|91)?[6-9]\d{9}$/.test(s)) return s.slice(-10);
  if (/^\+[1-9]\d{6,14}$/.test(s)) return s;
  return null;
}

/** Cashfree customer_id must be alphanumeric. */
export function cashfreeCustomerId(customerId: string | null | undefined, phone: string): string {
  if (customerId) return `c${customerId.replace(/[^0-9a-f]/gi, "")}`.slice(0, 50);
  return `g${phone.replace(/\D/g, "")}`;
}

export type CfOrder = {
  cf_order_id?: string | number; order_id?: string; order_status?: string;
  order_amount?: number; order_currency?: string; payment_session_id?: string; order_expiry_time?: string;
};
export type CfPayment = {
  cf_payment_id?: string | number; order_id?: string; payment_status?: string; payment_amount?: number;
  payment_currency?: string; payment_group?: string; payment_message?: string; payment_time?: string;
};
export type CfRefund = {
  cf_refund_id?: string | number; refund_id?: string; order_id?: string; refund_status?: string;
  refund_amount?: number; status_description?: string;
};

export type GatewayOutcome = {
  outcome: "paid" | "failed" | "pending";
  amountMinor: number | null;
  currency: string | null;
  providerPaymentId: string | null;
  method: string | null;
  failure: string | null;
};

/**
 * What Cashfree's own API says about an order, reduced to what the database
 * needs. Only a SUCCESS payment counts as paid. An ACTIVE order with failed
 * attempts stays "pending": the customer may still retry in the same session.
 */
export function resolveOutcome(order: CfOrder, payments: CfPayment[]): GatewayOutcome {
  const ok = payments.find((p) => p.payment_status === "SUCCESS");
  if (ok) {
    return {
      outcome: "paid",
      amountMinor: toMinor(ok.payment_amount),
      currency: ok.payment_currency ?? order.order_currency ?? null,
      providerPaymentId: ok.cf_payment_id != null ? String(ok.cf_payment_id) : null,
      method: ok.payment_group ?? null,
      failure: null,
    };
  }
  if (order.order_status === "EXPIRED" || order.order_status === "TERMINATED") {
    return { outcome: "failed", amountMinor: null, currency: null, providerPaymentId: null, method: null, failure: order.order_status };
  }
  return { outcome: "pending", amountMinor: null, currency: null, providerPaymentId: null, method: null, failure: null };
}

export function refundOutcome(r: CfRefund): "processed" | "processing" | "failed" {
  switch (r.refund_status) {
    case "SUCCESS": return "processed";
    case "CANCELLED": return "failed";
    default: return "processing";
  }
}

/**
 * Cashfree webhook signature: base64(HMAC-SHA256(timestamp + rawBody, secret)),
 * sent in x-webhook-signature with x-webhook-timestamp. Constant-time compare.
 */
export function verifyCashfreeSignature(rawBody: string, timestamp: string | null, signature: string | null, secret: string): boolean {
  if (!timestamp || !signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(timestamp + rawBody).digest();
  let got: Buffer;
  try {
    got = Buffer.from(signature, "base64");
  } catch {
    return false;
  }
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export type WebhookTarget =
  | { kind: "payment"; providerOrderId: string }
  | { kind: "refund"; providerOrderId: string; refundId: string }
  | { kind: "ignored" };

/**
 * Which of our records a webhook is about. Only ids in our own format are
 * accepted; the payload's amounts and statuses are never used directly (the
 * server fetches the truth from Cashfree).
 */
export function webhookTarget(payload: unknown): WebhookTarget {
  const data = (payload as { data?: Record<string, unknown> } | null)?.data;
  if (!data || typeof data !== "object") return { kind: "ignored" };
  const refund = data.refund as { refund_id?: unknown; order_id?: unknown } | undefined;
  if (refund && typeof refund.refund_id === "string" && typeof refund.order_id === "string"
      && REFUND_ID_RE.test(refund.refund_id) && PROVIDER_ORDER_ID_RE.test(refund.order_id)) {
    return { kind: "refund", providerOrderId: refund.order_id, refundId: refund.refund_id };
  }
  const order = data.order as { order_id?: unknown } | undefined;
  if (order && typeof order.order_id === "string" && PROVIDER_ORDER_ID_RE.test(order.order_id)) {
    return { kind: "payment", providerOrderId: order.order_id };
  }
  return { kind: "ignored" };
}
