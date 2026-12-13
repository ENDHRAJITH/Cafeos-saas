import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { verifyCashfreeSignature, webhookTarget } from "@/domain/payments/cashfree";
import { dataPlaneAdmin, resolveTenantBySlug } from "@/lib/tenancy/resolve";
import { loadCashfreeCredentials, syncCashfreeOrder, syncCashfreeRefund } from "@/lib/payments/gateway";
import { CashfreeError } from "@/lib/payments/cashfree";

export const maxDuration = 30;
const MAX_BODY = 256 * 1024;

/**
 * Cashfree webhook for one business (its notify_url, set on every order we
 * create). The signature is checked with that business's own secret key; then
 * the payload is only used to find which order changed. What actually
 * happened is fetched from Cashfree's API before anything is recorded, so a
 * forged, stale or replayed body cannot mark anything paid.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await ctx.params;
  if (!/^[a-z0-9-]{2,63}$/.test(slug)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return NextResponse.json({ error: "too large" }, { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "too large" }, { status: 413 });

  const tenant = await resolveTenantBySlug(slug);
  if (!tenant?.dataPlane) return NextResponse.json({ error: "not found" }, { status: 404 });
  const admin = await dataPlaneAdmin(tenant.dataPlane);
  const creds = await loadCashfreeCredentials(admin, tenant.id);
  if (!creds) return NextResponse.json({ error: "not configured" }, { status: 404 });

  if (!verifyCashfreeSignature(raw, req.headers.get("x-webhook-timestamp"), req.headers.get("x-webhook-signature"), creds.secret)) {
    console.warn(JSON.stringify({ level: "warn", msg: "cashfree webhook bad signature", tenant: tenant.id }));
    return NextResponse.json({ error: "bad signature" }, { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return NextResponse.json({ error: "bad json" }, { status: 400 }); }

  const eventId = createHash("sha256").update(raw).digest("hex");
  const eventType = String((payload as { type?: unknown })?.type ?? "unknown").slice(0, 80);
  const { error: insErr } = await admin.from("payment_webhooks").upsert({
    tenant_id: tenant.id, provider: "cashfree", event_id: eventId, event_type: eventType, signature_valid: true, payload,
  }, { onConflict: "provider,event_id", ignoreDuplicates: true });
  if (insErr) {
    console.error(JSON.stringify({ level: "error", msg: "cashfree webhook log failed", tenant: tenant.id, error: insErr.message }));
    return NextResponse.json({ error: "try again" }, { status: 500 });
  }
  const { data: logged } = await admin.from("payment_webhooks").select("id, processed_at, attempts, tenant_id")
    .eq("provider", "cashfree").eq("event_id", eventId).single<{ id: string; processed_at: string | null; attempts: number; tenant_id: string }>();
  if (!logged || logged.tenant_id !== tenant.id) return NextResponse.json({ error: "conflict" }, { status: 409 });
  if (logged.processed_at) return NextResponse.json({ ok: true, duplicate: true });

  const target = webhookTarget(payload);
  try {
    let result = "ignored";
    if (target.kind === "payment") {
      result = (await syncCashfreeOrder(admin, tenant.id, creds, target.providerOrderId, "webhook")).result;
    } else if (target.kind === "refund") {
      result = await syncCashfreeRefund(admin, tenant.id, creds, target.providerOrderId, target.refundId);
    }
    await admin.from("payment_webhooks").update({ processed_at: new Date().toISOString(), attempts: logged.attempts + 1, processing_error: null })
      .eq("id", logged.id);
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    const message = err instanceof CashfreeError ? `cashfree ${err.status}: ${err.message}` : String(err);
    await admin.from("payment_webhooks").update({ attempts: logged.attempts + 1, processing_error: message.slice(0, 500) }).eq("id", logged.id);
    console.error(JSON.stringify({ level: "error", msg: "cashfree webhook processing failed", tenant: tenant.id, error: message }));
    // 5xx: Cashfree retries later.
    return NextResponse.json({ error: "try again" }, { status: 500 });
  }
}
