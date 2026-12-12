import { describe, expect, it } from "vitest";
import {
  COUPON_CODE_RE, couponProblemMessage, maxRedeemablePoints, offerSummary, pointsEarned, pointsValue, promotionErrorMessage,
} from "@/domain/promotions/promotions";

const rules = { pointValueMinor: 100, minRedeemPoints: 50, maxRedeemPctBps: 5000, pointsPer100Minor: 0.05 };

describe("loyalty points", () => {
  it("earns 5 points per ₹100 by default, rounding down", () => {
    expect(pointsEarned(rules, 28350)).toBe(14);
    expect(pointsEarned(rules, 1999)).toBe(0);
    expect(pointsEarned(rules, 0)).toBe(0);
    expect(pointsEarned({ pointsPer100Minor: 0.07 }, 10000)).toBe(7); // no float drift (0.07*100 = 7.000000000000001)
  });
  it("caps redemption by balance, bill share and minimum", () => {
    // ₹400 bill, 50% cap → ₹200 → 200 points at ₹1 each
    expect(maxRedeemablePoints(rules, 500, 40000, 0)).toBe(200);
    expect(maxRedeemablePoints(rules, 120, 40000, 0)).toBe(120);
    // the coupon is taken off first: (400-100)*50% = 150
    expect(maxRedeemablePoints(rules, 500, 40000, 10000)).toBe(150);
    expect(maxRedeemablePoints(rules, 49, 40000, 0)).toBe(0);           // below minimum
    expect(maxRedeemablePoints(rules, 500, 8000, 0)).toBe(0);           // cap 40 < minimum 50
    expect(maxRedeemablePoints({ ...rules, pointValueMinor: 0 }, 500, 40000, 0)).toBe(0);
    expect(pointsValue(rules, 120)).toBe(12000);
  });
});

describe("offers and coupon messages", () => {
  it("summarises an offer", () => {
    expect(offerSummary({ kind: "percent", value: 1000, maxDiscountMinor: 5000, minOrderMinor: 20000 })).toMatch(/^10% off \(up to ₹50\) on ₹200\+$/);
    expect(offerSummary({ kind: "flat", value: 5000, maxDiscountMinor: null, minOrderMinor: 0 })).toBe("₹50 off");
  });
  it("explains why a code was refused", () => {
    expect(couponProblemMessage("min_order:30000")).toMatch(/₹300/);
    expect(couponProblemMessage("used_up")).toMatch(/fully used/);
    expect(couponProblemMessage("something_new")).toMatch(/can't be used/);
    expect(couponProblemMessage(null)).toBeNull();
    expect(promotionErrorMessage("coupon_already_used")).toMatch(/already used/);
    expect(promotionErrorMessage("points_insufficient")).toMatch(/points/);
    expect(promotionErrorMessage("unrelated")).toBeNull();
  });
  it("accepts only plain coupon codes", () => {
    expect(COUPON_CODE_RE.test("SAVE10")).toBe(true);
    expect(COUPON_CODE_RE.test("ab")).toBe(false);
    expect(COUPON_CODE_RE.test("SAVE 10")).toBe(false);
    expect(COUPON_CODE_RE.test("x,y")).toBe(false);
  });
});

describe("offer form validation", async () => {
  const { couponSchema, loyaltySettingsSchema, pointsAdjustSchema } = await import("@/lib/validation/management");
  const base = {
    type: "code", name: "Ten off", code: "save10", kind: "percent", percent: "10", amount: "", days: [], channels: ["qr", "pos"],
    branchIds: [], firstOrderOnly: false, isActive: true,
  };
  it("turns a percent coupon into basis points and upper-cases the code", () => {
    const r = couponSchema.safeParse(base);
    expect(r.success && r.data).toMatchObject({ code: "SAVE10", value: 1000 });
  });
  it("rejects bad codes, reserved prefixes, half time windows and empty channels", () => {
    expect(couponSchema.safeParse({ ...base, code: "a b" }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, code: "AUTO-X1" }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, fromTime: "15:00" }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, channels: [] }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, percent: "0" }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, kind: "flat", amount: "50" }).success).toBe(true);
    expect(couponSchema.safeParse({ ...base, type: "offer", code: "" }).success).toBe(true);
  });
  it("validates loyalty rules and manual adjustments", () => {
    const r = loyaltySettingsSchema.safeParse({ isEnabled: true, pointsPer100: "5", pointValue: "1", minRedeemPoints: "50", maxRedeemPct: "50" });
    expect(r.success && r.data).toMatchObject({ pointsPer100: 5, pointValue: 100, minRedeemPoints: 50, maxRedeemPct: 5000 });
    expect(loyaltySettingsSchema.safeParse({ isEnabled: true, pointsPer100: "500", pointValue: "1", minRedeemPoints: "0", maxRedeemPct: "50" }).success).toBe(false);
    expect(pointsAdjustSchema.safeParse({ points: "0", note: "test" }).success).toBe(false);
    expect(pointsAdjustSchema.safeParse({ points: "-20", note: "ok" }).success).toBe(false);
    expect(pointsAdjustSchema.safeParse({ points: "-20", note: "goodwill" }).success).toBe(true);
  });
});
