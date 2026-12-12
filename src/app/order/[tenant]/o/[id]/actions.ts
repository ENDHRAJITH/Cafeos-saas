"use server";

import { unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requestMeta } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { dataPlaneAdmin, isTenantOperational, resolveTenantBySlug } from "@/lib/tenancy/resolve";
import { IDEMPOTENCY_KEY_RE, upiClaimSchema } from "@/lib/validation/ordering";

export type ClaimState = { ok: boolean; message?: string; error?: string };

/**
 * Customer says "I've paid by UPI". This only records the claim and flags the
 * order for staff: it never marks the order paid. The order id plus the secret
 * checkout key from the customer's link authorize the call; the database checks
 * the key again.
 */
export async function claimUpiPaid(slug: string, orderId: string, key: string, _prev: ClaimState, fd: FormData): Promise<ClaimState> {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !IDEMPOTENCY_KEY_RE.test(key)) return { ok: false, message: "Order not found." };
    const parsed = upiClaimSchema.safeParse({ reference: String(fd.get("reference") ?? "") });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message };

    const { ip } = await requestMeta();
    const [ipOk, orderOk] = await Promise.all([
      rateLimit(`upi-claim:ip:${ip ?? "unknown"}`, 30, 600),
      rateLimit(`upi-claim:order:${orderId}`, 6, 600),
    ]);
    if (!ipOk || !orderOk) return { ok: false, message: "Too many tries. Please wait a few minutes or tell our staff." };

    const tenant = await resolveTenantBySlug(slug);
    if (!tenant || !isTenantOperational(tenant) || !tenant.dataPlane) return { ok: false, message: "Order not found." };
    const db = await dataPlaneAdmin(tenant.dataPlane);
    const { error } = await db.rpc("claim_upi_payment", {
      p_tenant: tenant.id, p_order_id: orderId, p_order_key: key, p_reference: parsed.data.reference || null,
    });
    if (error) {
      const hint = (error as { hint?: string }).hint;
      if (error.code === "P0002") return { ok: false, message: "Order not found." };
      if (hint === "upi_disabled") return { ok: false, message: "UPI payments aren't available right now. Please pay at the counter." };
      if (hint === "not_payable") return { ok: false, message: "This order isn't waiting for a payment." };
      console.error(JSON.stringify({ level: "error", msg: "claim_upi_payment failed", tenant: tenant.id, code: error.code }));
      return { ok: false, message: "Something went wrong. Please try again or tell our staff." };
    }
    revalidatePath(`/order/${slug}/o/${orderId}`);
    return { ok: true, message: "Thanks! Our staff will check the payment and confirm it here." };
  } catch (err) {
    unstable_rethrow(err);
    console.error(JSON.stringify({ level: "error", msg: "claimUpiPaid crashed", error: String(err) }));
    return { ok: false, message: "Something went wrong. Please try again or tell our staff." };
  }
}
