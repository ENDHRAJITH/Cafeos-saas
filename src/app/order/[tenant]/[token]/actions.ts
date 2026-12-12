"use server";

import { createHash } from "node:crypto";
import { z } from "zod";
import { unstable_rethrow } from "next/navigation";
import { requestMeta } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { loadStoreFront, resolveQr } from "@/lib/ordering/catalogue";
import { priceCart } from "@/domain/ordering/cart";
import { checkoutSchema, CONSENT_WORDING, type CheckoutInput } from "@/lib/validation/ordering";

export type CheckoutResult =
  | { ok: true; orderUrl: string }
  | {
      ok: false;
      message: string;
      fieldErrors?: Record<string, string>;
      problems?: { productId: string; message: string }[];
      newTotal?: number;          // set when prices changed since the customer looked
      retryable?: boolean;        // same idempotency key may be retried
    };

const fail = (message: string, extra: Omit<Extract<CheckoutResult, { ok: false }>, "ok" | "message"> = {}): CheckoutResult =>
  ({ ok: false, message, ...extra });

/**
 * Places a QR order. Trusts only: the tenant slug and QR token from the URL,
 * product / size / extra identifiers and quantities. Everything else (names,
 * prices, tax, service charge, totals, table) is derived on the server. The
 * browser's total is used only to make sure the customer saw the price they
 * are agreeing to; it is never written.
 */
export async function placeQrOrder(slug: string, token: string, input: CheckoutInput): Promise<CheckoutResult> {
  try {
    const parsed = checkoutSchema.safeParse(input);
    if (!parsed.success) {
      const flat = z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>;
      const fieldErrors = Object.fromEntries(Object.entries(flat).flatMap(([k, v]) => (v?.[0] ? [[k, v[0]]] : [])));
      return fail("Please check the highlighted details.", { fieldErrors });
    }
    const v = parsed.data;

    const { ip, userAgent } = await requestMeta();
    const tokenKey = createHash("sha256").update(token).digest("base64url").slice(0, 16);
    const [ipOk, qrOk] = await Promise.all([
      rateLimit(`qr-order:ip:${ip ?? "unknown"}`, 20, 600),
      rateLimit(`qr-order:qr:${tokenKey}`, 60, 600),
    ]);
    if (!ipOk || !qrOk) return fail("Too many orders from here in a short time. Please wait a few minutes or ask our staff.");

    const r = await resolveQr(slug, token);
    if (r.kind === "invalid") return fail("This QR code isn't recognised. Please ask a member of staff.");
    if (r.kind !== "ok") return fail("Ordering from this QR code isn't available right now. Please ask a member of staff.");

    const store = await loadStoreFront(r.db, r.tenant.id, r.qr);
    if (!store.acceptsOrders) return fail("We're not taking orders from QR codes at the moment. Please order with our staff.");
    if (!store.menu.open) return fail("We're closed right now, so we can't take your order.");

    const priced = priceCart(store.menu.products, v.lines, store.settings);
    if (!priced.ok) return fail("Some items in your cart need attention.", { problems: priced.problems.map(({ productId, message }) => ({ productId, message })) });
    const p = priced.pricing;
    if (p.total !== v.expectedTotal) {
      return fail("Prices have changed since you opened the menu. Please check your order total.", { newTotal: p.total });
    }

    const order = {
      subtotal_minor: p.subtotal, discount_minor: p.discount, tax_minor: p.tax, tax_inclusive: p.taxInclusive,
      service_charge_minor: p.serviceCharge, round_off_minor: p.roundOff, total_minor: p.total,
      customer_name: v.customerName, customer_phone: v.customerPhone, notes: v.notes || null,
    };
    const items = p.lines.map((l, i) => ({
      product_id: l.productId, variant_id: l.variantId, product_name: l.productName, variant_name: l.variantName,
      unit_price_minor: l.unitPrice, quantity: l.quantity, addons_total_minor: l.addonsTotal,
      line_subtotal_minor: l.lineSubtotal, discount_minor: l.discount, tax_rate_bps: l.taxRateBps, tax_minor: l.tax,
      line_total_minor: l.lineTotal, notes: l.notes ?? null, kitchen_station_id: priced.lines[i].kitchenStationId,
      addons: l.addons.map((a) => ({ addon_id: a.addonId, addon_name: a.name, price_minor: a.price, quantity: a.quantity })),
    }));
    const consent = {
      whatsapp_transactional: v.customerPhone ? v.updatesConsent : false,
      whatsapp_marketing: v.customerPhone ? v.offersConsent : false,
      evidence: {
        wording: [v.updatesConsent && CONSENT_WORDING.updates, v.offersConsent && CONSENT_WORDING.offers].filter(Boolean),
        ip, user_agent: userAgent, qr_code_id: r.qr.id,
      },
    };

    const { data, error } = await r.db.rpc("create_qr_order", {
      p_tenant: r.tenant.id, p_qr_token: token, p_idempotency_key: v.idempotencyKey,
      p_order: order, p_items: items, p_consent: consent,
    });
    if (error) {
      const hint = (error as { hint?: string }).hint;
      if (hint === "product_unavailable") return fail("Something in your cart just sold out. Please check your cart.");
      if (hint === "not_accepting" || hint === "qr_inactive" || hint === "tenant_inactive") {
        return fail("Ordering from this QR code isn't available right now. Please ask a member of staff.");
      }
      console.error(JSON.stringify({ level: "error", msg: "create_qr_order failed", tenant: r.tenant.id, code: error.code }));
      return fail("We couldn't place your order. Please try again.", { retryable: true });
    }
    const result = data as { order_id: string };
    return { ok: true, orderUrl: `/order/${slug}/o/${result.order_id}?k=${encodeURIComponent(v.idempotencyKey)}` };
  } catch (err) {
    unstable_rethrow(err);
    console.error(JSON.stringify({ level: "error", msg: "placeQrOrder crashed", error: String(err) }));
    return fail("We couldn't place your order. Please try again.", { retryable: true });
  }
}
