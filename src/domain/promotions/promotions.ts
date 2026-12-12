import { formatMoney, type Minor } from "@/domain/money";

/**
 * Offers, coupons and loyalty points (pure helpers). Whether a coupon can be
 * used is decided by the database (app.coupon_problem) both when quoting and
 * again inside the order transaction; these helpers only shape what the
 * screens show and the points arithmetic, which the database re-checks.
 */
export type LoyaltyRules = {
  pointValueMinor: number;     // 1 point is worth this many paise when used
  minRedeemPoints: number;
  maxRedeemPctBps: number;     // points can pay at most this share of the bill (after coupon)
  pointsPer100Minor: number;   // points earned per ₹1 (stored per 100 paise)
};

/** Points the customer may use on a bill: limited by balance, minimum and the share of the bill. */
export function maxRedeemablePoints(rules: LoyaltyRules, balance: number, subtotal: Minor, couponDiscount: Minor): number {
  if (rules.pointValueMinor <= 0 || balance <= 0) return 0;
  const capMinor = Math.floor(((subtotal - couponDiscount) * rules.maxRedeemPctBps) / 10000);
  const byCap = Math.floor(capMinor / rules.pointValueMinor);
  const n = Math.max(0, Math.min(balance, byCap));
  return n >= rules.minRedeemPoints ? n : 0;
}

export const pointsValue = (rules: Pick<LoyaltyRules, "pointValueMinor">, points: number): Minor => points * rules.pointValueMinor;

/** Points earned on a paid, completed bill (same formula as app.orders_loyalty_hook). */
export function pointsEarned(rules: Pick<LoyaltyRules, "pointsPer100Minor">, totalMinor: Minor): number {
  return Math.max(0, Math.floor((totalMinor * rules.pointsPer100Minor) / 100 + 1e-9));
}

export type OfferInfo = {
  name: string; description: string | null; kind: "percent" | "flat"; value: number;
  maxDiscountMinor: number | null; minOrderMinor: number; needsPhone: boolean; firstOrderOnly: boolean;
};

/** "10% off (up to ₹50) on ₹200+" */
export function offerSummary(o: Pick<OfferInfo, "kind" | "value" | "maxDiscountMinor" | "minOrderMinor">, currency = "INR"): string {
  const m = (x: Minor) => formatMoney(x, currency).replace(/\.00$/, "");
  const off = o.kind === "percent" ? `${o.value / 100}% off` : `${m(o.value)} off`;
  const cap = o.kind === "percent" && o.maxDiscountMinor ? ` (up to ${m(o.maxDiscountMinor)})` : "";
  const min = o.minOrderMinor > 0 ? ` on ${m(o.minOrderMinor)}+` : "";
  return `${off}${cap}${min}`;
}

/** Customer-facing message for a coupon the database refused. */
export function couponProblemMessage(problem: string | null | undefined, currency = "INR"): string | null {
  if (!problem) return null;
  if (problem.startsWith("min_order:")) {
    return `Add items worth ${formatMoney(Number(problem.slice(10)), currency)} or more to use this code.`;
  }
  switch (problem) {
    case "not_found": return "That code isn't valid.";
    case "inactive": case "expired": return "This code has expired.";
    case "not_started": return "This code isn't active yet.";
    case "wrong_branch": return "This code can't be used at this branch.";
    case "wrong_channel": return "This code can't be used here.";
    case "not_today": case "not_now": return "This code can't be used at this time.";
    case "used_up": return "This code has been fully used.";
    case "already_used": return "You've already used this code.";
    case "needs_phone": return "Add your mobile number to use this code.";
    case "not_first_order": return "This code is for first orders only.";
    default: return "This code can't be used.";
  }
}

/** Database hints raised while placing an order → message. */
export function promotionErrorMessage(hint: string | undefined): string | null {
  if (!hint) return null;
  if (hint.startsWith("coupon_")) return couponProblemMessage(hint.slice(7)) ?? "That code can't be used.";
  switch (hint) {
    case "points_insufficient": return "The customer doesn't have that many points any more.";
    case "points_over_cap": return "Points can't pay that much of this bill.";
    case "points_below_min": return "That's below the minimum points that can be used.";
    case "points_need_customer": return "Add the customer's mobile number to use points.";
    case "loyalty_off": return "Loyalty points are switched off.";
    case "promotion_mismatch": return "The discount changed. Please check the bill again.";
    default: return null;
  }
}

/** Auto-offer codes are generated (customers never type them). */
export const OFFER_CODE_PREFIX = "AUTO-";
export const COUPON_CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;
