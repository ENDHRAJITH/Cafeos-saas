import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { razorpayWebhookTarget, verifyRazorpaySignature } from "@/domain/payments/razorpay";
import { dataPlaneAdmin, resolveTenantBySlug } from "@/lib/tenancy/resolve";
import { loadRazorpayCredentials, syncRazorpayOrder, syncRazorpayRefund } from "@/lib/payments/gateway";
import { RazorpayError } from "@/lib/payments/razorpay";

export const maxDuration = 30;
const MAX_BODY = 256 * 1024;

/**
 * Razorpay webhook for one business. The business adds this URL in its
 * Razorpay dashboard (Webhooks) with a secret it also saves in CafeOS. The
 * signature is checked with that secret; then the payload is only used to
 * find which order or refund changed. What happened is fetched from
 * Razorpay's API before anything is recorded, so a forged, stale or replayed
 * body cannot mark anything paid.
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
  const creds = await loadRazorpayCredentials(admin, tenant.id);
  if (!creds?.webhookSecret) return NextResponse.json({ error: "not configured" }, { status: 404 });

  if (!verifyRazorpaySignature(raw, req.headers.get("x-razorpay-signature"), creds.webhookSecret)) {
    console.warn(JSON.stringify({ level: "warn", msg: "razorpay webhook bad signature", tenant: tenant.id }));
    return NextResponse.json({ error: "bad signature" }, { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return NextResponse.json({ error: "bad json" }, { status: 400 }); }

  const headerId = req.headers.get("x-razorpay-event-id");
  const eventId = headerId && /^[A-Za-z0-9_-]{6,80}$/.test(headerId) ? headerId : createHash("sha256").update(raw).digest("hex");
  const eventType = String((payload as { event?: unknown })?.event ?? "unknown").slice(0, 80);
  const { error: insErr } = await admin.from("payment_webhooks").upsert({
    tenant_id: tenant.id, provider: "razorpay", event_id: eventId, event_type: eventType, signature_valid: true, payload,
  }, { onConflict: "provider,event_id", ignoreDuplicates: true });
  if (insErr) {
    console.error(JSON.stringify({ level: "error", msg: "razorpay webhook log failed", tenant: tenant.id, error: insErr.message }));
    return NextResponse.json({ error: "try again" }, { status: 500 });
  }
  const { data: logged } = await admin.from("payment_webhooks").select("id, processed_at, attempts, tenant_id")
    .eq("provider", "razorpay").eq("event_id", eventId).single<{ id: string; processed_at: string | null; attempts: number; tenant_id: string }>();
  if (!logged || logged.tenant_id !== tenant.id) return NextResponse.json({ error: "conflict" }, { status: 409 });
  if (logged.processed_at) return NextResponse.json({ ok: true, duplicate: true });

  const target = razorpayWebhookTarget(payload);
  try {
    let result = "ignored";
    if (target.kind === "payment") {
      const { data: pay } = await admin.from("payments").select("provider_order_id")
        .eq("tenant_id", tenant.id).eq("provider", "razorpay").eq("provider_ref", target.razorpayOrderId)
        .maybeSingle<{ provider_order_id: string }>();
      result = pay ? (await syncRazorpayOrder(admin, tenant.id, creds, pay.provider_order_id, "webhook")).result : "unknown_order";
    } else if (target.kind === "refund") {
      result = await syncRazorpayRefund(admin, tenant.id, creds, target.paymentId, target.refundId);
    }
    await admin.from("payment_webhooks").update({ processed_at: new Date().toISOString(), attempts: logged.attempts + 1, processing_error: null })
      .eq("id", logged.id);
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    const message = err instanceof RazorpayError ? `razorpay ${err.status}: ${err.message}` : String(err);
    await admin.from("payment_webhooks").update({ attempts: logged.attempts + 1, processing_error: message.slice(0, 500) }).eq("id", logged.id);
    console.error(JSON.stringify({ level: "error", msg: "razorpay webhook processing failed", tenant: tenant.id, error: message }));
    // 5xx: Razorpay retries later.
    return NextResponse.json({ error: "try again" }, { status: 500 });
  }
}
