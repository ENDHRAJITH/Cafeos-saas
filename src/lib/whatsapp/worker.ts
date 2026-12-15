import "server-only";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dataPlaneAdmin, listWorkerDataPlanes, type DataPlaneRef } from "@/lib/tenancy/resolve";
import { eventForStatus, messageFor, renderMessage, waDigits, WHATSAPP_EVENTS, type WhatsAppEvent } from "@/domain/notifications/whatsapp";
import { gatewayConfig, loadWhatsAppSettings, type WhatsAppSettings } from "./config";
import { GatewayError, sendText, type GatewayConfig } from "./gateway";

/**
 * Notification worker. Runs from cron (/api/cron/notifications) and right after
 * order status changes. Everything happens after the order is committed, so a
 * WhatsApp failure can never block or roll back an order.
 *
 *   outbox_events (order.status_changed) → queue_order_notification (consent,
 *   settings and dedupe decided in the database) → claim_due_notifications →
 *   gateway sendText (OpenWA or Evolution) → finish_notification (sent / retry with backoff).
 */
type Outbox = { id: number; tenant_id: string; topic: string; created_at: string; payload: { order_id?: string; to?: string } };
type Log = { id: string; tenant_id: string; order_id: string | null; event_key: string; recipient: string | null; created_at: string };

/** Messages older than this are dropped instead of sent late (an hour-old "ready" helps nobody). */
const STALE_MS = 2 * 60 * 60 * 1000;

export type WorkerResult = { planes: number; events: number; sent: number; failed: number; errors: number };

async function drainOutbox(admin: SupabaseClient, deadline: number): Promise<number> {
  let n = 0;
  while (Date.now() < deadline) {
    const { data, error } = await admin.rpc("claim_outbox_events", { p_limit: 50, p_lease_seconds: 60 });
    if (error) throw new Error(`outbox claim failed: ${error.message}`);
    const events = (data ?? []) as Outbox[];
    if (events.length === 0) break;
    for (const e of events) {
      let ok = true; let msg: string | null = null;
      try {
        const event = e.topic === "order.status_changed" && e.payload.to ? eventForStatus(e.payload.to) : null;
        if (event && e.payload.order_id) {
          const { error: qErr } = await admin.rpc("queue_order_notification", {
            p_tenant: e.tenant_id, p_order_id: e.payload.order_id, p_event_key: event, p_event_at: e.created_at,
          });
          if (qErr) { ok = false; msg = qErr.message; }
        }
      } catch (err) { ok = false; msg = String(err); }
      await admin.rpc("complete_outbox_event", { p_id: e.id, p_ok: ok, p_error: msg });
      n++;
    }
  }
  return n;
}

type TenantBundle = { settings: WhatsAppSettings; cfg: GatewayConfig | null; business: string; slug: string };

async function tenantBundle(admin: SupabaseClient, tenantId: string): Promise<TenantBundle> {
  const [settings, profile, tenant] = await Promise.all([
    loadWhatsAppSettings(admin, tenantId),
    admin.from("business_profile").select("display_name").eq("tenant_id", tenantId).maybeSingle<{ display_name: string }>(),
    admin.from("tenants").select("slug, name").eq("id", tenantId).single<{ slug: string; name: string }>(),
  ]);
  const cfg = settings.mode === "gateway" ? await gatewayConfig(admin, tenantId, settings) : null;
  return { settings, cfg, business: profile.data?.display_name ?? tenant.data?.name ?? "our cafe", slug: tenant.data?.slug ?? "" };
}

function statusLink(slug: string, order: { id: string; source: string; idempotency_key: string }): string | null {
  if (order.source !== "qr" || !slug) return null;     // only QR customers have a tracking page
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  return base ? `${base}/order/${slug}/o/${order.id}?k=${encodeURIComponent(order.idempotency_key)}` : null;
}

async function deliver(admin: SupabaseClient, deadline: number): Promise<{ sent: number; failed: number }> {
  let sent = 0; let failed = 0;
  const bundles = new Map<string, TenantBundle>();
  const finish = (id: string, ok: boolean, providerId: string | null, err: string | null, retry = true) =>
    admin.rpc("finish_notification", { p_id: id, p_ok: ok, p_provider_message_id: providerId, p_error: err, p_retry: retry });

  while (Date.now() < deadline) {
    const { data, error } = await admin.rpc("claim_due_notifications", { p_limit: 20 });
    if (error) throw new Error(`notification claim failed: ${error.message}`);
    const logs = (data ?? []) as Log[];
    if (logs.length === 0) break;
    for (const log of logs) {
      try {
        if (!bundles.has(log.tenant_id)) bundles.set(log.tenant_id, await tenantBundle(admin, log.tenant_id));
        const b = bundles.get(log.tenant_id)!;
        const number = log.recipient ? waDigits(log.recipient) : null;
        if (!WHATSAPP_EVENTS.includes(log.event_key as WhatsAppEvent) || !number || !log.order_id) {
          await finish(log.id, false, null, "invalid message", false); failed++; continue;
        }
        if (Date.now() - Date.parse(log.created_at) > STALE_MS) {
          await finish(log.id, false, null, "too old to send", false); failed++; continue;
        }
        if (b.settings.mode !== "gateway" || !b.cfg) {
          await finish(log.id, false, null, "automatic sending is off or not set up", false); failed++; continue;
        }
        const { data: order } = await admin.from("orders").select("id, order_number, customer_name, source, idempotency_key")
          .eq("tenant_id", log.tenant_id).eq("id", log.order_id)
          .single<{ id: string; order_number: number; customer_name: string | null; source: string; idempotency_key: string }>();
        if (!order) { await finish(log.id, false, null, "order not found", false); failed++; continue; }
        const event = log.event_key as WhatsAppEvent;
        const text = renderMessage(messageFor(event, b.settings.messages), {
          name: order.customer_name, order: order.order_number, business: b.business, link: statusLink(b.slug, order),
        });
        const id = await sendText(b.cfg, number, text);
        await finish(log.id, true, id, null); sent++;
      } catch (err) {
        const ge = err instanceof GatewayError ? err : null;
        await finish(log.id, false, null, ge ? ge.message : "unexpected error", ge ? !ge.permanent : true);
        if (ge && (ge.status === 401 || ge.status === 403 || ge.status === 404)) {
          await admin.rpc("set_whatsapp_connection", { p_tenant: log.tenant_id, p_state: "error", p_error: ge.message });
        }
        if (!ge) console.error(JSON.stringify({ level: "error", msg: "whatsapp send failed", error: String(err) }));
        failed++;
      }
    }
  }
  return { sent, failed };
}

export async function runPlane(dp: DataPlaneRef, deadline: number): Promise<Omit<WorkerResult, "planes" | "errors">> {
  const admin = await dataPlaneAdmin(dp);
  const events = await drainOutbox(admin, deadline);
  const { sent, failed } = await deliver(admin, deadline);
  return { events, sent, failed };
}

export async function runNotificationWorker({ budgetMs }: { budgetMs: number }): Promise<WorkerResult> {
  const deadline = Date.now() + budgetMs;
  const out: WorkerResult = { planes: 0, events: 0, sent: 0, failed: 0, errors: 0 };
  for (const dp of await listWorkerDataPlanes()) {
    if (Date.now() >= deadline) break;
    out.planes++;
    try {
      const r = await runPlane(dp, deadline);
      out.events += r.events; out.sent += r.sent; out.failed += r.failed;
    } catch (err) {
      out.errors++;
      console.error(JSON.stringify({ level: "error", msg: "notification worker plane failed", plane: dp.id, error: String(err) }));
    }
  }
  return out;
}

/** Fire-and-forget kick for one data plane after an order change (call inside `after()`). Never throws. */
export async function kickNotifications(dp: DataPlaneRef | null): Promise<void> {
  if (!dp) return;
  try { await runPlane(dp, Date.now() + 8_000); }
  catch (err) { console.error(JSON.stringify({ level: "error", msg: "notification kick failed", error: String(err) })); }
}

/** Schedules a kick after the response is sent, so order updates go out within seconds. */
export function notifyAfterOrderChange(dp: DataPlaneRef | null): void {
  after(() => kickNotifications(dp));
}
