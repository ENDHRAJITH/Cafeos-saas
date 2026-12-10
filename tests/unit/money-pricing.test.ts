import { describe, expect, it } from "vitest";
import { allocate, applyBps, inclusiveTaxPortion, parseMajorToMinor } from "@/domain/money";
import { priceOrder, PricingError, type CatalogueLine } from "@/domain/pricing/calculate";

const burger = (qty = 1, extra: Partial<CatalogueLine> = {}): CatalogueLine => ({
  productId: "p1", productName: "Classic Chicken Burger", variantId: "v1", variantName: "Large",
  unitPrice: 18000, taxRateBps: 500, quantity: qty, addons: [], ...extra,
});

/** The identity enforced by the orders table CHECK constraint. */
function dbIdentityHolds(r: ReturnType<typeof priceOrder>) {
  return r.total === r.subtotal - r.discount + (r.taxInclusive ? 0 : r.tax) + r.serviceCharge + r.deliveryCharge + r.roundOff;
}

describe("money", () => {
  it("applies basis points with half-up rounding in integers", () => {
    expect(applyBps(10000, 500)).toBe(500);
    expect(applyBps(999, 500)).toBe(50);   // 49.95 -> 50
    expect(applyBps(989, 500)).toBe(49);   // 49.45 -> 49
  });
  it("extracts inclusive tax", () => {
    expect(inclusiveTaxPortion(10500, 500)).toBe(500);
    expect(inclusiveTaxPortion(0, 500)).toBe(0);
  });
  it("allocates exactly without losing paise", () => {
    const parts = allocate(100, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b)).toBe(100);
    expect(parts).toEqual([34, 33, 33]);
  });
  it("parses user input without float error", () => {
    expect(parseMajorToMinor("149.5")).toBe(14950);
    expect(parseMajorToMinor("0.1")).toBe(10);
    expect(parseMajorToMinor("12.345")).toBeNull();
    expect(parseMajorToMinor("-5")).toBeNull();
  });
});

describe("priceOrder", () => {
  it("prices variants, add-ons and quantities", () => {
    const r = priceOrder({
      lines: [burger(2, { addons: [{ addonId: "a1", name: "Extra Cheese", price: 3000, quantity: 1 }] })],
      pricesIncludeTax: false, serviceChargeBps: 0, deliveryCharge: 0,
    });
    expect(r.subtotal).toBe(42000);          // (180 + 30) * 2
    expect(r.tax).toBe(2100);                // 5%
    expect(r.total).toBe(44100);
    expect(dbIdentityHolds(r)).toBe(true);
  });

  it("applies percent coupon with cap before tax, then service charge", () => {
    const r = priceOrder({
      lines: [burger(5)], pricesIncludeTax: false, serviceChargeBps: 1000, deliveryCharge: 0,
      coupon: { kind: "percent", valueBps: 2000, maxDiscount: 10000, minOrder: 0 },
    });
    expect(r.subtotal).toBe(90000);
    expect(r.discount).toBe(10000);          // 20% = 18000, capped at 10000
    expect(r.tax).toBe(4000);                // 5% of 80000
    expect(r.serviceCharge).toBe(8000);      // 10% of 80000
    expect(r.total).toBe(92000);
    expect(dbIdentityHolds(r)).toBe(true);
  });

  it("rejects coupon below minimum order", () => {
    const r = priceOrder({
      lines: [burger(1)], pricesIncludeTax: false, serviceChargeBps: 0, deliveryCharge: 0,
      coupon: { kind: "flat", value: 5000, minOrder: 50000 },
    });
    expect(r.discount).toBe(0);
    expect(r.couponRejectedReason).toBe("minimum_order_not_met");
  });

  it("never discounts below zero", () => {
    const r = priceOrder({ lines: [burger(1)], pricesIncludeTax: false, serviceChargeBps: 0, deliveryCharge: 0, manualDiscount: 999999 });
    expect(r.discount).toBe(18000);
    expect(r.total).toBe(0);
  });

  it("handles tax-inclusive menus without double counting", () => {
    const r = priceOrder({ lines: [burger(1, { unitPrice: 10500 })], pricesIncludeTax: true, serviceChargeBps: 0, deliveryCharge: 4000 });
    expect(r.tax).toBe(500);
    expect(r.total).toBe(14500);
    expect(dbIdentityHolds(r)).toBe(true);
  });

  it("rounds to the rupee and records the round-off", () => {
    const r = priceOrder({ lines: [burger(1, { unitPrice: 9990 })], pricesIncludeTax: false, serviceChargeBps: 0, deliveryCharge: 0, roundToRupee: true });
    expect(r.total % 100).toBe(0);
    expect(Math.abs(r.roundOff)).toBeLessThan(100);
    expect(dbIdentityHolds(r)).toBe(true);
  });

  it("line totals reconcile with the order", () => {
    const r = priceOrder({
      lines: [burger(3), burger(1, { productId: "p2", unitPrice: 7000, taxRateBps: 1800 })],
      pricesIncludeTax: false, serviceChargeBps: 0, deliveryCharge: 0, coupon: { kind: "flat", value: 1001, minOrder: 0 },
    });
    expect(r.lines.reduce((s, l) => s + l.discount, 0)).toBe(r.discount);
    expect(r.lines.reduce((s, l) => s + l.tax, 0)).toBe(r.tax);
  });

  it("rejects invalid input", () => {
    expect(() => priceOrder({ lines: [], pricesIncludeTax: false, serviceChargeBps: 0, deliveryCharge: 0 })).toThrow(PricingError);
    expect(() => priceOrder({ lines: [burger(0)], pricesIncludeTax: false, serviceChargeBps: 0, deliveryCharge: 0 })).toThrow(PricingError);
    expect(() => priceOrder({ lines: [burger(1, { unitPrice: 1.5 })], pricesIncludeTax: false, serviceChargeBps: 0, deliveryCharge: 0 })).toThrow(PricingError);
  });
});
