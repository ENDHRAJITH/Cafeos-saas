"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { assertStaff } from "@/lib/auth/tenant";
import { AuthorizationError } from "@/lib/auth/platform";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { loadBranchCatalogue } from "@/lib/ordering/catalogue";
import { priceCart } from "@/domain/ordering/cart";
import { checkTender } from "@/domain/payments/tender";
import { cartLinesSchema, couponCodeField, phoneField, posOrderSchema, type PosOrderInput } from "@/lib/validation/ordering";
import { quotePromotions, type PromoQuote } from "@/lib/promotions/quote";
import { couponProblemMessage, maxRedeemablePoints, pointsValue, promotionErrorMessage } from "@/domain/promotions/promotions";
import { notifyAfterOrderChange } from "@/lib/whatsapp/worker";

export type PosResult =
  | { ok: true; orderId: string; orderNumber: number; paid: boolean }
  | { ok: false; message: string; fieldErrors?: Record<string, string>; problems?: { productId: string; message: string }[];
      newTotal?: number; retryable?: boolean };

const fail = (message: string, extra: Omit<Extract<PosResult, { ok: false }>, "ok" | "message"> = {}): PosResult => ({ ok: false, message, ...extra });

/**
 * Creates a bill from the POS. The cashier's screen sends identifiers,
 * quantities and how the bill was paid; prices, tax and service charge are
 * worked out here from the branch catalogue. The database function re-checks
 * the cashier's permissions, the lines and that payments equal the total.
 */
export async function createPosOrder(slug: string, input: PosOrderInput): Promise<PosResult> {
  try {
    const parsed = posOrderSchema.safeParse(input);
    if (!parsed.success) {
      const flat = z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>;
      const fieldErrors = Object.fromEntries(Object.entries(flat).flatMap(([k, v]) => (v?.[0] ? [[k, v[0]]] : [])));
      return fail("Please check the bill.", { fieldErrors });
    }
    const v = parsed.data;

    const ctx = await assertStaff(slug, "pos.use");
    if (!ctx.can("orders.create")) return fail("You don't have permission to create orders.");
    if (v.payments.length > 0 && !ctx.can("payments.record_manual")) return fail("You don't have permission to take payments. Send it to the kitchen as pay later.");
    if (!ctx.tenant.dataPlane) return fail("Billing is unavailable right now.");

    // The branch must be visible to this staff member (RLS applies branch access).
    const { data: branch } = await ctx.db.from("branches").select("id, timezone")
      .eq("tenant_id", ctx.tenant.id).eq("id", v.branchId).eq("is_active", true).is("deleted_at", null).maybeSingle();
    if (!branch) return fail("You don't have access to this branch.");

    // Service role only after the checks above, and scoped to this tenant + branch.
    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
    const cat = await loadBranchCatalogue(admin, ctx.tenant.id, branch.id, branch.timezone);
    const base = priceCart(cat.menu.products, v.lines, cat.settings);
    if (!base.ok) return fail("Some items need attention.", { problems: base.problems.map(({ productId, message }) => ({ productId, message })) });
    // Coupon / offer and points: decided again here (and once more in the database).
    const quote = await quotePromotions(admin, {
      tenantId: ctx.tenant.id, branchId: branch.id, channel: "pos", subtotal: base.pricing.subtotal, code: v.couponCode, phone: v.customerPhone,
    });
    if (v.couponCode && quote.codeProblem) return fail(couponProblemMessage(quote.codeProblem, cat.currency) ?? "That code can't be used.");
    const couponDiscount = quote.coupon?.discountMinor ?? 0;
    let loyaltyDiscount = 0;
    if (v.redeemPoints > 0) {
      if (!quote.customer || !quote.loyalty) return fail("Points can't be used for this customer.");
      const max = maxRedeemablePoints(quote.loyalty, quote.customer.pointsBalance, base.pricing.subtotal, couponDiscount);
      if (v.redeemPoints > max) return fail(`At most ${max} points can be used on this bill.`);
      loyaltyDiscount = pointsValue(quote.loyalty, v.redeemPoints);
    }
    const priced = couponDiscount || loyaltyDiscount
      ? priceCart(cat.menu.products, v.lines, cat.settings, { couponDiscount, loyaltyDiscount }) : base;
    if (!priced.ok) return fail("Some items need attention.");
    const p = priced.pricing;
    if (p.total !== v.expectedTotal) return fail("Prices have changed. Please check the new total.", { newTotal: p.total });
    if (v.payments.length > 0) {
      const t = checkTender(p.total, v.payments.map((x) => ({ method: x.method, amountMinor: x.amountMinor })));
      if (!t.ok) return fail(t.message);
    }

    const order = {
      order_type: v.orderType, table_id: v.tableId,
      subtotal_minor: p.subtotal, tax_minor: p.tax, tax_inclusive: p.taxInclusive,
      service_charge_minor: p.serviceCharge, round_off_minor: p.roundOff, total_minor: p.total, discount_minor: p.discount,
      customer_name: v.customerName || null, customer_phone: v.customerPhone, notes: v.notes || null,
      // The cashier ticked "customer agreed to WhatsApp updates" (recorded in the consent ledger).
      whatsapp_consent: Boolean(v.whatsappConsent && v.customerPhone),
    };
    const items = p.lines.map((l, i) => ({
      product_id: l.productId, variant_id: l.variantId, product_name: l.productName, variant_name: l.variantName,
      unit_price_minor: l.unitPrice, quantity: l.quantity, addons_total_minor: l.addonsTotal,
      line_subtotal_minor: l.lineSubtotal, discount_minor: l.discount, tax_rate_bps: l.taxRateBps, tax_minor: l.tax,
      line_total_minor: l.lineTotal, notes: l.notes ?? null, kitchen_station_id: priced.lines[i].kitchenStationId,
      addons: l.addons.map((a) => ({ addon_id: a.addonId, addon_name: a.name, price_minor: a.price, quantity: a.quantity })),
    }));
    const payments = v.payments.map((x) => ({ method: x.method, amount_minor: x.amountMinor }));

    const { data, error } = await admin.rpc("create_pos_order_v2", {
      p_tenant: ctx.tenant.id, p_actor: ctx.userId, p_branch: branch.id, p_idempotency_key: v.idempotencyKey,
      p_order: order, p_items: items, p_payments: payments, p_coupon: quote.coupon?.id ?? null, p_points: v.redeemPoints,
    });
    if (error) {
      const hint = (error as { hint?: string }).hint;
      if (error.code === "42501") return fail("You don't have permission to do that.");
      if (hint === "product_unavailable") return fail("Something on the bill just sold out. Please check the items.");
      if (hint === "table_invalid") return fail("That table isn't available in this branch.");
      if (hint === "payment_mismatch") return fail("The payments must add up to the bill total.");
      const promo = promotionErrorMessage(hint);
      if (promo) return fail(promo);
      console.error(JSON.stringify({ level: "error", msg: "create_pos_order failed", tenant: ctx.tenant.id, code: error.code }));
      return fail("The bill could not be saved. Please try again.", { retryable: true });
    }
    const r = data as { order_id: string; order_number: number; payment_status: string };
    revalidatePath(`/t/${slug}`, "layout");
    notifyAfterOrderChange(ctx.tenant.dataPlane);
    return { ok: true, orderId: r.order_id, orderNumber: r.order_number, paid: r.payment_status === "paid" };
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof AuthorizationError) return fail("You don't have permission to use the POS.");
    console.error(JSON.stringify({ level: "error", msg: "createPosOrder crashed", error: String(err) }));
    return fail("The bill could not be saved. Please try again.", { retryable: true });
  }
}

export type PosQuote =
  | { ok: true; quote: PromoQuote; codeMessage: string | null }
  | { ok: false; message: string };

const posQuoteSchema = z.object({ branchId: z.uuid(), lines: cartLinesSchema, couponCode: couponCodeField, customerPhone: phoneField });

/** Live preview for the bill: offer / coupon, and the customer's visits and points (looked up by mobile number). */
export async function quotePosBill(slug: string, input: z.input<typeof posQuoteSchema>): Promise<PosQuote> {
  try {
    const parsed = posQuoteSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { ok: false, message: issue?.path[0] === "customerPhone" ? "Enter a 10-digit mobile number." : issue?.message ?? "Check the bill." };
    }
    const v = parsed.data;
    const ctx = await assertStaff(slug, "pos.use");
    if (!ctx.tenant.dataPlane) return { ok: false, message: "Billing is unavailable right now." };
    const { data: branch } = await ctx.db.from("branches").select("id, timezone")
      .eq("tenant_id", ctx.tenant.id).eq("id", v.branchId).eq("is_active", true).is("deleted_at", null).maybeSingle();
    if (!branch) return { ok: false, message: "You don't have access to this branch." };
    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
    const cat = await loadBranchCatalogue(admin, ctx.tenant.id, branch.id, branch.timezone);
    const base = priceCart(cat.menu.products, v.lines, cat.settings);
    if (!base.ok) return { ok: false, message: "Some items need attention." };
    const quote = await quotePromotions(admin, {
      tenantId: ctx.tenant.id, branchId: branch.id, channel: "pos", subtotal: base.pricing.subtotal, code: v.couponCode, phone: v.customerPhone,
    });
    return { ok: true, quote, codeMessage: v.couponCode ? couponProblemMessage(quote.codeProblem, cat.currency) : null };
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof AuthorizationError) return { ok: false, message: "You don't have permission to use the POS." };
    console.error(JSON.stringify({ level: "error", msg: "quotePosBill failed", error: String(err) }));
    return { ok: false, message: "Couldn't check offers right now." };
  }
}
