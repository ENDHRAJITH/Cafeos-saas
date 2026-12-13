import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dataPlaneAdmin, listWorkerDataPlanes } from "@/lib/tenancy/resolve";
import { refundIdFor, refundOutcome } from "@/domain/payments/cashfree";
import { CashfreeError, createRefund, getRefund, type CashfreeCredentials } from "./cashfree";
import { loadCashfreeCredentials, syncCashfreeOrder } from "./gateway";

/**
 * Safety net for missed webhooks (cron, /api/cron/payments): asks Cashfree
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
  const creds = new Map<string, CashfreeCredentials | null>();
  const credsFor = async (tenantId: string) => {
    if (!creds.has(tenantId)) creds.set(tenantId, await loadCashfreeCredentials(admin, tenantId).catch(() => null));
    return creds.get(tenantId) ?? null;
  };

  const { data: open } = await admin.from("payments").select("tenant_id, provider_order_id")
    .eq("provider", "cashfree").eq("status", "created").not("checkout_session", "is", null)
    .lt("created_at", new Date(now - 3 * 60_000).toISOString()).gt("created_at", new Date(now - 3 * 86_400_000).toISOString())
    .order("created_at", { ascending: true }).limit(100)
    .returns<{ tenant_id: string; provider_order_id: string }[]>();
  for (const p of open ?? []) {
    if (Date.now() >= deadline) return;
    const c = await credsFor(p.tenant_id);
    if (!c) continue;
    try {
      await syncCashfreeOrder(admin, p.tenant_id, c, p.provider_order_id, "provider_fetch");
      out.payments++;
    } catch (err) {
      out.errors++;
      console.error(JSON.stringify({ level: "warn", msg: "payment reconcile failed", tenant: p.tenant_id, error: String(err) }));
    }
  }

  const { data: refunds } = await admin.from("refunds")
    .select("id, tenant_id, status, amount_minor, reason, payments ( provider, provider_order_id, provider_environment )")
    .in("status", ["requested", "processing"])
    .lt("created_at", new Date(now - 2 * 60_000).toISOString()).gt("created_at", new Date(now - 30 * 86_400_000).toISOString())
    .order("created_at", { ascending: true }).limit(100)
    .returns<{ id: string; tenant_id: string; status: string; amount_minor: number; reason: string;
      payments: { provider: string | null; provider_order_id: string | null; provider_environment: string | null } | null }[]>();
  for (const r of refunds ?? []) {
    if (Date.now() >= deadline) return;
    const pay = r.payments;
    if (pay?.provider !== "cashfree" || !pay.provider_order_id) continue;
    const c = await credsFor(r.tenant_id);
    if (!c || c.environment !== pay.provider_environment) continue;
    const refundId = refundIdFor(r.id);
    try {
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
