import { allocate, applyBps, inclusiveTaxPortion, type Minor } from "@/domain/money";

/**
 * Server-side order pricing. Inputs are catalogue records loaded from the
 * database by id — never prices sent by the browser. The result maps 1:1 onto
 * orders / order_items columns, and the database re-checks the identity
 *
 *   total = subtotal - discount + (tax_inclusive ? 0 : tax) + service + delivery + round_off
 */
export type CatalogueLine = {
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  unitPrice: Minor;            // variant price if a variant is chosen, else product base price
  taxRateBps: number;
  quantity: number;
  addons: { addonId: string; name: string; price: Minor; quantity: number }[];
  notes?: string | null;
};

export type Coupon =
  | { kind: "percent"; valueBps: number; maxDiscount: Minor | null; minOrder: Minor }
  | { kind: "flat"; value: Minor; minOrder: Minor };

export type PricingInput = {
  lines: CatalogueLine[];
  pricesIncludeTax: boolean;
  serviceChargeBps: number;    // applied on the post-discount subtotal
  deliveryCharge: Minor;
  coupon?: Coupon | null;
  manualDiscount?: Minor;      // POS discount (permission-checked by the caller)
  loyaltyDiscount?: Minor;     // value of loyalty points redeemed (validated by the caller and the database)
  roundToRupee?: boolean;
};

export type PricedLine = CatalogueLine & {
  addonsTotal: Minor;          // per unit
  lineSubtotal: Minor;         // (unitPrice + addonsTotal) * quantity
  discount: Minor;
  tax: Minor;
  lineTotal: Minor;
};

export type PricingResult = {
  lines: PricedLine[];
  subtotal: Minor;
  discount: Minor;
  tax: Minor;
  taxInclusive: boolean;
  serviceCharge: Minor;
  deliveryCharge: Minor;
  roundOff: Minor;
  total: Minor;
  couponApplied: boolean;
  couponRejectedReason: string | null;
};

export class PricingError extends Error {}

export function couponDiscount(coupon: Coupon, subtotal: Minor): { amount: Minor; reason: string | null } {
  if (subtotal < coupon.minOrder) return { amount: 0, reason: "minimum_order_not_met" };
  if (coupon.kind === "flat") return { amount: Math.min(coupon.value, subtotal), reason: null };
  const raw = applyBps(subtotal, coupon.valueBps);
  return { amount: Math.min(coupon.maxDiscount ?? raw, raw, subtotal), reason: null };
}

export function priceOrder(input: PricingInput): PricingResult {
  if (input.lines.length === 0) throw new PricingError("order has no items");
  if (!Number.isSafeInteger(input.deliveryCharge) || input.deliveryCharge < 0) throw new PricingError("invalid delivery charge");

  const lines = input.lines.map((l) => {
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 999) throw new PricingError("invalid quantity");
    if (!Number.isSafeInteger(l.unitPrice) || l.unitPrice < 0) throw new PricingError("invalid unit price");
    const addonsTotal = l.addons.reduce((sum, a) => sum + a.price * a.quantity, 0);
    return { ...l, addonsTotal, lineSubtotal: (l.unitPrice + addonsTotal) * l.quantity };
  });
  const subtotal = lines.reduce((s, l) => s + l.lineSubtotal, 0);

  let discount = 0;
  let couponApplied = false;
  let couponRejectedReason: string | null = null;
  if (input.coupon) {
    const c = couponDiscount(input.coupon, subtotal);
    discount += c.amount;
    couponApplied = c.amount > 0;
    couponRejectedReason = c.reason;
  }
  if (input.loyaltyDiscount !== undefined && input.loyaltyDiscount !== 0) {
    if (!Number.isSafeInteger(input.loyaltyDiscount) || input.loyaltyDiscount < 0) throw new PricingError("invalid points discount");
    discount += input.loyaltyDiscount;
  }
  if (input.manualDiscount !== undefined && input.manualDiscount !== 0) {
    if (!Number.isSafeInteger(input.manualDiscount) || input.manualDiscount < 0) throw new PricingError("invalid discount");
    discount += input.manualDiscount;
  }
  discount = Math.min(discount, subtotal);

  // Spread the order-level discount over lines so tax is computed on discounted amounts.
  const lineDiscounts = allocate(discount, lines.map((l) => l.lineSubtotal));

  let tax = 0;
  const priced: PricedLine[] = lines.map((l, i) => {
    const net = l.lineSubtotal - lineDiscounts[i];
    const lineTax = input.pricesIncludeTax ? inclusiveTaxPortion(net, l.taxRateBps) : applyBps(net, l.taxRateBps);
    tax += lineTax;
    return { ...l, discount: lineDiscounts[i], tax: lineTax, lineTotal: input.pricesIncludeTax ? net : net + lineTax };
  });

  const serviceCharge = applyBps(subtotal - discount, input.serviceChargeBps);
  let total = subtotal - discount + (input.pricesIncludeTax ? 0 : tax) + serviceCharge + input.deliveryCharge;

  let roundOff = 0;
  if (input.roundToRupee) {
    const rem = total % 100;
    roundOff = rem >= 50 ? 100 - rem : -rem;
    total += roundOff;
  }

  return {
    lines: priced,
    subtotal,
    discount,
    tax,
    taxInclusive: input.pricesIncludeTax,
    serviceCharge,
    deliveryCharge: input.deliveryCharge,
    roundOff,
    total,
    couponApplied,
    couponRejectedReason,
  };
}
