import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LoyaltyRules, OfferInfo } from "@/domain/promotions/promotions";

export type PromoQuote = {
  coupon: { id: string; code: string; name: string; auto: boolean; discountMinor: number } | null;
  codeProblem: string | null;
  offers: OfferInfo[];
  customer: { id: string; name: string | null; totalOrders: number; totalSpentMinor: number; lastOrderAt: string | null; pointsBalance: number } | null;
  loyalty: LoyaltyRules | null;
};

type Raw = {
  coupon: { id: string; code: string; name: string; auto: boolean; discount_minor: number } | null;
  code_problem: string | null;
  offers: { name: string; description: string | null; kind: "percent" | "flat"; value: number; max_discount_minor: number | null;
    min_order_minor: number; needs_phone: boolean; first_order_only: boolean }[];
  customer: { id: string; name: string | null; total_orders: number; total_spent_minor: number; last_order_at: string | null; points_balance: number } | null;
  loyalty: { point_value_minor: number; min_redeem_points: number; max_redeem_pct_bps: number; points_per_100_minor: number } | null;
};

/**
 * Asks the database which coupon / offer applies and the customer's points.
 * `admin` is a data-plane service client: call only after the caller was
 * authorized (staff) or the QR code resolved (customer).
 */
export async function quotePromotions(admin: SupabaseClient, a: {
  tenantId: string; branchId: string; channel: "qr" | "pos"; subtotal: number; code?: string | null; phone?: string | null;
}): Promise<PromoQuote> {
  const { data, error } = await admin.rpc("quote_promotions", {
    p_tenant: a.tenantId, p_branch: a.branchId, p_channel: a.channel, p_subtotal: a.subtotal,
    p_code: a.code?.trim() || null, p_phone: a.phone || null,
  });
  if (error) throw new Error(`promotion quote failed: ${error.message}`);
  const r = data as Raw;
  return {
    coupon: r.coupon ? { id: r.coupon.id, code: r.coupon.code, name: r.coupon.name, auto: r.coupon.auto, discountMinor: Number(r.coupon.discount_minor) } : null,
    codeProblem: r.code_problem,
    offers: (r.offers ?? []).map((o) => ({
      name: o.name, description: o.description, kind: o.kind, value: o.value, maxDiscountMinor: o.max_discount_minor,
      minOrderMinor: Number(o.min_order_minor), needsPhone: o.needs_phone, firstOrderOnly: o.first_order_only,
    })),
    customer: r.customer ? {
      id: r.customer.id, name: r.customer.name, totalOrders: r.customer.total_orders, totalSpentMinor: Number(r.customer.total_spent_minor),
      lastOrderAt: r.customer.last_order_at, pointsBalance: r.customer.points_balance,
    } : null,
    loyalty: r.loyalty ? {
      pointValueMinor: r.loyalty.point_value_minor, minRedeemPoints: r.loyalty.min_redeem_points,
      maxRedeemPctBps: r.loyalty.max_redeem_pct_bps, pointsPer100Minor: Number(r.loyalty.points_per_100_minor),
    } : null,
  };
}
