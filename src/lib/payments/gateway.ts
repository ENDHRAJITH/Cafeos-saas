import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getIntegrationSecret } from "@/lib/integrations/secrets";
import {
  CASHFREE_SECRET_NAME, refundOutcome, refundUuidFrom, resolveOutcome, type CashfreeEnvironment,
} from "@/domain/payments/cashfree";
import { getOrder, getOrderPayments, getRefund, type CashfreeCredentials } from "./cashfree";
import {
  RAZORPAY_SECRET_NAME, RAZORPAY_WEBHOOK_SECRET_NAME, capturable, razorpayEnvironment, razorpayRefundOutcome, resolveRazorpayOutcome,
} from "@/domain/payments/razorpay";
import {
  RazorpayError, capturePayment, findRefund as findRazorpayRefund, getOrderPayments as getRzpOrderPayments, type RazorpayCredentials,
} from "./razorpay";

/**
 * Glue between the payment gateways (Cashfree, Razorpay) and the tenant database. `admin` is always a
 * data-plane service client, used only after the caller was authorized (staff
 * permission, the order's secret key, a valid webhook signature or CRON_SECRET).
 */

export type CashfreeSettings = { enabled: boolean; appId: string | null; environment: CashfreeEnvironment; verifiedAt: string | null };

export async function loadCashfreeSettings(db: SupabaseClient, tenantId: string): Promise<CashfreeSettings> {
  const { data, error } = await db.from("payment_settings")
    .select("cashfree_enabled, cashfree_app_id, cashfree_environment, cashfree_verified_at")
    .eq("tenant_id", tenantId)
    .maybeSingle<{ cashfree_enabled: boolean; cashfree_app_id: string | null; cashfree_environment: CashfreeEnvironment; cashfree_verified_at: string | null }>();
  if (error) throw new Error(`payment settings load failed: ${error.message}`);
  return {
    enabled: data?.cashfree_enabled ?? false, appId: data?.cashfree_app_id ?? null,
    environment: data?.cashfree_environment ?? "sandbox", verifiedAt: data?.cashfree_verified_at ?? null,
  };
}

/** The business's own Cashfree keys (secret decrypted), or null when not set up. */
export async function loadCashfreeCredentials(admin: SupabaseClient, tenantId: string): Promise<CashfreeCredentials | null> {
  const s = await loadCashfreeSettings(admin, tenantId);
  if (!s.appId) return null;
  const secret = await getIntegrationSecret(admin, tenantId, CASHFREE_SECRET_NAME);
  return secret ? { appId: s.appId, secret, environment: s.environment } : null;
}

export type SyncResult = { result: string; payment_id?: string; order_paid?: boolean; needs_refund?: boolean };

/**
 * Asks Cashfree what happened to one of our gateway orders and records it.
 * Safe to call any number of times (the database makes it idempotent).
 */
export async function syncCashfreeOrder(
  admin: SupabaseClient, tenantId: string, creds: CashfreeCredentials, providerOrderId: string,
  source: "provider_fetch" | "webhook",
): Promise<SyncResult> {
  const { data: pay } = await admin.from("payments").select("provider_environment")
    .eq("tenant_id", tenantId).eq("provider", "cashfree").eq("provider_order_id", providerOrderId)
    .maybeSingle<{ provider_environment: CashfreeEnvironment }>();
  if (!pay) return { result: "unknown_order" };
  // Keys for one mode cannot read the other mode's orders.
  if (pay.provider_environment !== creds.environment) return { result: "other_environment" };

  const [order, payments] = await Promise.all([getOrder(creds, providerOrderId), getOrderPayments(creds, providerOrderId)]);
  if (order.order_id && order.order_id !== providerOrderId) throw new Error("Cashfree returned a different order");
  const o = resolveOutcome(order, payments);
  const { data, error } = await admin.rpc("apply_gateway_result", {
    p_tenant: tenantId, p_provider_order_id: providerOrderId, p_outcome: o.outcome,
    p_amount_minor: o.amountMinor, p_currency: o.currency, p_provider_payment_id: o.providerPaymentId,
    p_method: o.method, p_source: source, p_failure: o.failure,
    p_payload: { order_status: order.order_status ?? null, cf_order_id: order.cf_order_id != null ? String(order.cf_order_id) : null,
                 payment_status: payments.map((p) => p.payment_status ?? null) },
  });
  if (error) throw new Error(`apply_gateway_result failed: ${error.message}`);
  const r = data as SyncResult;
  if (r.needs_refund) {
    console.warn(JSON.stringify({ level: "warn", msg: "gateway payment needs refund", tenant: tenantId, payment: r.payment_id }));
  }
  return r;
}

/** Asks Cashfree for a refund's status and records it. */
export async function syncCashfreeRefund(
  admin: SupabaseClient, tenantId: string, creds: CashfreeCredentials, providerOrderId: string, refundId: string,
): Promise<string> {
  const uuid = refundUuidFrom(refundId);
  if (!uuid) return "unknown_refund";
  const r = await getRefund(creds, providerOrderId, refundId);
  const { data, error } = await admin.rpc("set_refund_result", {
    p_tenant: tenantId, p_refund_id: uuid, p_outcome: refundOutcome(r),
    p_provider_refund_id: r.cf_refund_id != null ? String(r.cf_refund_id) : null, p_failure: r.status_description ?? null,
  });
  if (error) throw new Error(`set_refund_result failed: ${error.message}`);
  return (data as { status: string }).status;
}

// -----------------------------------------------------------------------------
// Razorpay
// -----------------------------------------------------------------------------

export type RazorpaySettings = { enabled: boolean; keyId: string | null; verifiedAt: string | null };

export async function loadRazorpaySettings(db: SupabaseClient, tenantId: string): Promise<RazorpaySettings> {
  const { data, error } = await db.from("payment_settings")
    .select("razorpay_enabled, razorpay_key_id, razorpay_verified_at")
    .eq("tenant_id", tenantId)
    .maybeSingle<{ razorpay_enabled: boolean; razorpay_key_id: string | null; razorpay_verified_at: string | null }>();
  if (error) throw new Error(`payment settings load failed: ${error.message}`);
  return { enabled: data?.razorpay_enabled ?? false, keyId: data?.razorpay_key_id ?? null, verifiedAt: data?.razorpay_verified_at ?? null };
}

/** The business's own Razorpay keys (secrets decrypted), or null when not set up. */
export async function loadRazorpayCredentials(admin: SupabaseClient, tenantId: string): Promise<RazorpayCredentials | null> {
  const s = await loadRazorpaySettings(admin, tenantId);
  if (!s.keyId) return null;
  const [secret, webhookSecret] = await Promise.all([
    getIntegrationSecret(admin, tenantId, RAZORPAY_SECRET_NAME),
    getIntegrationSecret(admin, tenantId, RAZORPAY_WEBHOOK_SECRET_NAME),
  ]);
  return secret ? { keyId: s.keyId, secret, environment: razorpayEnvironment(s.keyId), webhookSecret } : null;
}

/**
 * Asks Razorpay what happened to one of our attempts and records it. An
 * authorized payment for exactly the attempt's amount is captured first.
 * Safe to call any number of times.
 */
export async function syncRazorpayOrder(
  admin: SupabaseClient, tenantId: string, creds: RazorpayCredentials, providerOrderId: string,
  source: "provider_fetch" | "webhook",
): Promise<SyncResult> {
  const { data: pay } = await admin.from("payments")
    .select("provider_environment, provider_ref, amount_minor, currency, checkout_expires_at, created_at")
    .eq("tenant_id", tenantId).eq("provider", "razorpay").eq("provider_order_id", providerOrderId)
    .maybeSingle<{ provider_environment: string; provider_ref: string | null; amount_minor: number; currency: string;
      checkout_expires_at: string | null; created_at: string }>();
  if (!pay) return { result: "unknown_order" };
  if (pay.provider_environment !== creds.environment) return { result: "other_environment" };
  if (!pay.provider_ref) return { result: "pending" };

  let payments = await getRzpOrderPayments(creds, pay.provider_ref);
  const toCapture = capturable(payments, pay.amount_minor, pay.currency);
  if (toCapture?.id) {
    try {
      await capturePayment(creds, toCapture.id, pay.amount_minor, pay.currency);
    } catch (err) {
      // Already captured (auto-capture on the account, or a parallel call): fetch again below.
      if (!(err instanceof RazorpayError) || err.status !== 400) throw err;
    }
    payments = await getRzpOrderPayments(creds, pay.provider_ref);
  }
  const expiry = Date.parse(pay.checkout_expires_at ?? pay.created_at) + 15 * 60_000;
  const o = resolveRazorpayOutcome(payments, Date.now() > expiry);
  const { data, error } = await admin.rpc("apply_gateway_result", {
    p_tenant: tenantId, p_provider_order_id: providerOrderId, p_outcome: o.outcome,
    p_amount_minor: o.amountMinor, p_currency: o.currency, p_provider_payment_id: o.providerPaymentId,
    p_method: o.method, p_source: source, p_failure: o.failure,
    p_payload: { razorpay_order_id: pay.provider_ref, payment_status: payments.map((p) => p.status ?? null) },
  });
  if (error) throw new Error(`apply_gateway_result failed: ${error.message}`);
  const r = data as SyncResult;
  if (r.needs_refund) {
    console.warn(JSON.stringify({ level: "warn", msg: "gateway payment needs refund", tenant: tenantId, payment: r.payment_id }));
  }
  return r;
}

/** Looks up our refund at Razorpay (by its receipt) and records its status. */
export async function syncRazorpayRefund(
  admin: SupabaseClient, tenantId: string, creds: RazorpayCredentials, paymentId: string, refundId: string,
): Promise<string> {
  const uuid = refundUuidFrom(refundId);
  if (!uuid) return "unknown_refund";
  const r = await findRazorpayRefund(creds, paymentId, refundId);
  if (!r) return "unknown_refund";
  const { data, error } = await admin.rpc("set_refund_result", {
    p_tenant: tenantId, p_refund_id: uuid, p_outcome: razorpayRefundOutcome(r), p_provider_refund_id: r.id ?? null,
    p_failure: r.status === "failed" ? "Razorpay could not process the refund" : null,
  });
  if (error) throw new Error(`set_refund_result failed: ${error.message}`);
  return (data as { status: string }).status;
}

// -----------------------------------------------------------------------------
// Whichever gateway a business uses
// -----------------------------------------------------------------------------

export type ActiveGateway =
  | { provider: "cashfree"; creds: CashfreeCredentials }
  | { provider: "razorpay"; creds: RazorpayCredentials };

/** Credentials for a provider, or null when that provider is not set up. */
export async function loadGateway(admin: SupabaseClient, tenantId: string, provider: string): Promise<ActiveGateway | null> {
  if (provider === "cashfree") {
    const creds = await loadCashfreeCredentials(admin, tenantId);
    return creds ? { provider, creds } : null;
  }
  if (provider === "razorpay") {
    const creds = await loadRazorpayCredentials(admin, tenantId);
    return creds ? { provider, creds } : null;
  }
  return null;
}

export function syncGatewayOrder(admin: SupabaseClient, tenantId: string, gw: ActiveGateway, providerOrderId: string,
                                 source: "provider_fetch" | "webhook"): Promise<SyncResult> {
  return gw.provider === "cashfree"
    ? syncCashfreeOrder(admin, tenantId, gw.creds, providerOrderId, source)
    : syncRazorpayOrder(admin, tenantId, gw.creds, providerOrderId, source);
}
