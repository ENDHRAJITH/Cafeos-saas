import "server-only";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { syncTenantToDataPlane } from "@/lib/tenancy/sync";
import { sendEmail } from "@/lib/email/resend";
import { dataPlaneStatusFor, renderBillingEmail, type EmailKind, type SubscriptionStatus } from "@/domain/billing/billing";
import { tenantBaseUrl } from "@/lib/billing/urls";

/**
 * Daily billing job (/api/cron/billing):
 *   1. cp_run_billing: trials → paid periods, renewals + invoices, overdue, limited.
 *   2. Tell data planes about subscriptions that changed (needs_sync), retried until it works.
 *   3. Send queued emails (Resend); failures retry with backoff, never block billing.
 *   4. Record this month's usage per tenant (usage_snapshots).
 */
export type BillingRunResult = {
  billing: Record<string, number>; synced: number; syncFailed: number;
  emailsSent: number; emailsSkipped: number; emailsFailed: number; usage: number; usageFailed: number;
};

export async function runBillingWorker({ budgetMs = 50_000, now }: { budgetMs?: number; now?: Date } = {}): Promise<BillingRunResult> {
  const deadline = Date.now() + budgetMs;
  const cp = controlPlaneAdmin();
  const { data: billing, error } = await cp.rpc("cp_run_billing", now ? { p_now: now.toISOString() } : {});
  if (error) throw new Error(`billing run failed: ${error.message}`);
  const sync = await syncChanged(deadline);
  const mail = await sendQueuedEmails(deadline);
  const usage = Date.now() < deadline ? await captureUsage(deadline) : { usage: 0, usageFailed: 0 };
  return { billing: billing as Record<string, number>, ...sync, ...mail, ...usage };
}

export async function syncChanged(deadline: number) {
  const cp = controlPlaneAdmin();
  const { data: subs } = await cp.from("tenant_subscriptions")
    .select("id, tenant_id, status, tenants ( status )").eq("needs_sync", true).limit(50)
    .returns<{ id: string; tenant_id: string; status: SubscriptionStatus; tenants: { status: string } | null }[]>();
  let synced = 0, syncFailed = 0;
  for (const s of subs ?? []) {
    if (Date.now() > deadline) break;
    try {
      const r = await syncTenantToDataPlane(s.tenant_id, dataPlaneStatusFor(s.tenants?.status ?? "active", s.status));
      if (r.synced || r.reason === "no data plane yet") {
        await cp.from("tenant_subscriptions").update({ needs_sync: false, last_synced_at: new Date().toISOString() }).eq("id", s.id);
        synced++;
      }
    } catch (err) {
      syncFailed++;
      console.error(JSON.stringify({ level: "error", msg: "billing sync failed", tenant: s.tenant_id, error: String(err) }));
    }
  }
  return { synced, syncFailed };
}

type Email = { id: string; tenant_id: string | null; kind: EmailKind; dedupe_key: string; recipient: string; payload: { invoice_id?: string }; attempts: number };

export async function sendQueuedEmails(deadline: number) {
  const cp = controlPlaneAdmin();
  let emailsSent = 0, emailsSkipped = 0, emailsFailed = 0;
  const { data: settings } = await cp.from("platform_settings").select("seller_name, payment_instructions, support_email").maybeSingle<{
    seller_name: string; payment_instructions: string | null; support_email: string | null }>();
  while (Date.now() < deadline) {
    const { data, error } = await cp.rpc("cp_claim_emails", { p_limit: 20 });
    if (error) throw new Error(`email claim failed: ${error.message}`);
    const batch = (data ?? []) as Email[];
    if (batch.length === 0) break;
    for (const e of batch) {
      const [{ data: t }, { data: inv }] = await Promise.all([
        e.tenant_id ? cp.from("tenants").select("slug, display_name, owner_name").eq("id", e.tenant_id).maybeSingle<{ slug: string; display_name: string; owner_name: string }>()
          : Promise.resolve({ data: null }),
        e.payload.invoice_id ? cp.from("platform_invoices").select("number, total_minor, currency, due_at, period_start, period_end, plan_name")
          .eq("id", e.payload.invoice_id).maybeSingle<{ number: string; total_minor: number; currency: string; due_at: string | null; period_start: string | null; period_end: string | null; plan_name: string | null }>()
          : Promise.resolve({ data: null }),
      ]);
      const msg = renderBillingEmail(e.kind, {
        businessName: t?.display_name ?? "your business", ownerName: t?.owner_name ?? "there",
        sellerName: settings?.seller_name ?? "CafeOS", billingUrl: t ? `${tenantBaseUrl(t.slug)}/settings/billing` : "",
        paymentInstructions: settings?.payment_instructions, supportEmail: settings?.support_email,
        invoice: inv ? { number: inv.number, totalMinor: Number(inv.total_minor), currency: inv.currency, dueAt: inv.due_at,
          periodStart: inv.period_start, periodEnd: inv.period_end, planName: inv.plan_name } : undefined,
      });
      const r = await sendEmail({ to: e.recipient, ...msg, idempotencyKey: e.dedupe_key });
      if (r.ok) {
        await cp.from("email_outbox").update({ status: "sent", provider_id: r.id, sent_at: new Date().toISOString(), last_error: null }).eq("id", e.id);
        emailsSent++;
      } else if (r.skipped) {
        await cp.from("email_outbox").update({ status: "skipped", last_error: r.error }).eq("id", e.id);
        emailsSkipped++;
      } else {
        const giveUp = !r.retryable || e.attempts >= 5;
        await cp.from("email_outbox").update({
          status: giveUp ? "failed" : "queued", last_error: r.error,
          next_attempt_at: new Date(Date.now() + Math.min(2 ** e.attempts, 60) * 60_000).toISOString(),
        }).eq("id", e.id);
        emailsFailed++;
      }
    }
  }
  return { emailsSent, emailsSkipped, emailsFailed };
}

/** Counts this month's orders etc. per active tenant from its data plane (service role). */
export async function captureUsage(deadline: number) {
  const cp = controlPlaneAdmin();
  const { data: rows } = await cp.from("tenants")
    .select("id, tenant_infrastructure ( data_planes ( id, kind, api_url, anon_key, service_key_secret_id ) )").eq("status", "active")
    .returns<{ id: string; tenant_infrastructure: { data_planes: { id: string; kind: "shared" | "dedicated"; api_url: string; anon_key: string; service_key_secret_id: string | null } | null } | null }[]>();
  const now = new Date();
  const period = `${now.toISOString().slice(0, 7)}-01`;
  let usage = 0, usageFailed = 0;
  for (const t of rows ?? []) {
    if (Date.now() > deadline) break;
    const d = t.tenant_infrastructure?.data_planes;
    if (!d) continue;
    try {
      const db = await dataPlaneAdmin({ id: d.id, kind: d.kind, url: d.api_url, anonKey: d.anon_key, serviceKeySecretId: d.service_key_secret_id });
      const count = async (table: string, f: (q: ReturnType<typeof base>) => ReturnType<typeof base>) => {
        const { count: n, error } = await f(base(table));
        if (error) throw new Error(`${table}: ${error.message}`);
        return n ?? 0;
      };
      const base = (table: string) => db.from(table).select("id", { count: "exact", head: true }).eq("tenant_id", t.id);
      const [orders, staff, branches, products, wa] = await Promise.all([
        count("orders", (q) => q.gte("business_date", period)),
        count("staff_profiles", (q) => q.eq("status", "active")),
        count("branches", (q) => q.is("deleted_at", null)),
        count("products", (q) => q.is("deleted_at", null)),
        count("notification_logs", (q) => q.eq("status", "sent").gte("created_at", `${period}T00:00:00Z`)),
      ]);
      const { error } = await cp.from("usage_snapshots").upsert({
        tenant_id: t.id, period, orders_count: orders, staff_count: staff, branches_count: branches,
        products_count: products, whatsapp_messages: wa, captured_at: new Date().toISOString(),
      });
      if (error) throw new Error(error.message);
      usage++;
    } catch (err) {
      usageFailed++;
      console.error(JSON.stringify({ level: "error", msg: "usage capture failed", tenant: t.id, error: String(err) }));
    }
  }
  return { usage, usageFailed };
}
