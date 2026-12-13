import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getIntegrationSecret } from "@/lib/integrations/secrets";
import {
  CASHFREE_SECRET_NAME, refundOutcome, refundUuidFrom, resolveOutcome, type CashfreeEnvironment,
} from "@/domain/payments/cashfree";
import { getOrder, getOrderPayments, getRefund, type CashfreeCredentials } from "./cashfree";

/**
 * Glue between Cashfree and the tenant database. `admin` is always a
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
