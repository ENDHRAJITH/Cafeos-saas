import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dataPlaneAdmin, listWorkerDataPlanes } from "@/lib/tenancy/resolve";
import { refundIdFor, refundOutcome } from "@/domain/payments/cashfree";
import { razorpayRefundOutcome } from "@/domain/payments/razorpay";
import { CashfreeError, createRefund, getRefund } from "./cashfree";
import { createRefund as createRazorpayRefund, findRefund as findRazorpayRefund } from "./razorpay";
import { loadGateway, syncGatewayOrder, type ActiveGateway } from "./gateway";

/**
 * Safety net for missed webhooks (cron, /api/cron/payments): asks the gateway (Cashfree or Razorpay)
 * about online payments still open after a few minutes, and about refunds
 * that were requested but not yet confirmed. Everything it records goes
 * through the same idempotent database functions as the webhook.
 */
export type ReconcileResult = { planes: number; payments: number; refunds: number; errors: number };

export async function runPaymentReconcile(opts: { budgetMs: number }): Promise<ReconcileResult> {
  const deadline = Date.now() + opts.budgetMs;
  const out: ReconcileResult = { planes: 0, payments: 0, refunds: 0, errors: 0 };
  for (const dp of await listWorkerDataPlanes()) {
    if (Date.now() >= deadline) break;
    out.planes++;
    try {
      await runPlane(await dataPlaneAdmin(dp), deadline, out);
    } catch (err) {
      out.errors++;
      console.error(JSON.stringify({ level: "error", msg: "payment reconcile plane failed", plane: dp.id, error: String(err) }));
    }
  }
  return out;
}

async function runPlane(admin: SupabaseClient, deadline: number, out: ReconcileResult) {
  const now = Date.now();
  const gateways = new Map<string, ActiveGateway | null>();
  const gatewayFor = async (tenantId: string, provider: string) => {
    const k = `${tenantId}:${provider}`;
    if (!gateways.has(k)) gateways.set(k, await loadGateway(admin, tenantId, provider).catch(() => null));
    return gateways.get(k) ?? null;
  };

  const { data: open } = await admin.from("payments").select("tenant_id, provider, provider_order_id")
    .in("provider", ["cashfree", "razorpay"]).eq("status", "created").not("checkout_session", "is", null)
    .lt("created_at", new Date(now - 3 * 60_000).toISOString()).gt("created_at", new Date(now - 3 * 86_400_000).toISOString())
    .order("created_at", { ascending: true }).limit(100)
    .returns<{ tenant_id: string; provider: string; provider_order_id: string }[]>();
  for (const p of open ?? []) {
    if (Date.now() >= deadline) return;
    const gw = await gatewayFor(p.tenant_id, p.provider);
    if (!gw) continue;
    try {
      await syncGatewayOrder(admin, p.tenant_id, gw, p.provider_order_id, "provider_fetch");
      out.payments++;
    } catch (err) {
      out.errors++;
      console.error(JSON.stringify({ level: "warn", msg: "payment reconcile failed", tenant: p.tenant_id, error: String(err) }));
    }
  }

  const { data: refunds } = await admin.from("refunds")
    .select("id, tenant_id, status, amount_minor, reason, payments ( provider, provider_order_id, provider_payment_id, provider_environment )")
    .in("status", ["requested", "processing"])
    .lt("created_at", new Date(now - 2 * 60_000).toISOString()).gt("created_at", new Date(now - 30 * 86_400_000).toISOString())
    .order("created_at", { ascending: true }).limit(100)
    .returns<{ id: string; tenant_id: string; status: string; amount_minor: number; reason: string;
      payments: { provider: string | null; provider_order_id: string | null; provider_payment_id: string | null;
        provider_environment: string | null } | null }[]>();
  for (const r of refunds ?? []) {
    if (Date.now() >= deadline) return;
    const pay = r.payments;
    if (!pay?.provider || !pay.provider_order_id) continue;
    const gw = await gatewayFor(r.tenant_id, pay.provider);
    if (!gw || gw.creds.environment !== pay.provider_environment) continue;
    const refundId = refundIdFor(r.id);
    try {
      if (gw.provider === "razorpay") {
        if (!pay.provider_payment_id) continue;
        // Never reached Razorpay: send it now (found again by its receipt, so never twice).
        const rz = (await findRazorpayRefund(gw.creds, pay.provider_payment_id, refundId))
          ?? (r.status === "requested" ? await createRazorpayRefund(gw.creds, pay.provider_payment_id, refundId, r.amount_minor, r.reason) : null);
        if (!rz) continue;
        await admin.rpc("set_refund_result", {
          p_tenant: r.tenant_id, p_refund_id: r.id, p_outcome: razorpayRefundOutcome(rz), p_provider_refund_id: rz.id ?? null,
          p_failure: rz.status === "failed" ? "Razorpay could not process the refund" : null,
        });
        out.refunds++;
        continue;
      }
      const c = gw.creds;
      let cf;
      try {
        cf = await getRefund(c, pay.provider_order_id, refundId);
      } catch (err) {
        // Never reached Cashfree: send it now (the refund id makes this safe to repeat).
        if (err instanceof CashfreeError && err.status === 404 && r.status === "requested") {
          cf = await createRefund(c, pay.provider_order_id, refundId, r.amount_minor, r.reason);
        } else throw err;
      }
      await admin.rpc("set_refund_result", {
        p_tenant: r.tenant_id, p_refund_id: r.id, p_outcome: refundOutcome(cf),
        p_provider_refund_id: cf.cf_refund_id != null ? String(cf.cf_refund_id) : null, p_failure: cf.status_description ?? null,
      });
      out.refunds++;
    } catch (err) {
      out.errors++;
      console.error(JSON.stringify({ level: "warn", msg: "refund reconcile failed", tenant: r.tenant_id, error: String(err) }));
    }
  }
}
