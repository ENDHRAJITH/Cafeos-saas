import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  RAZORPAY_KEY_ID_RE, capturable, razorpayEnvironment, razorpayMethod, razorpayRefundOutcome, razorpayWebhookTarget,
  resolveRazorpayOutcome, verifyRazorpaySignature,
} from "@/domain/payments/razorpay";
import { contentSecurityPolicy } from "@/lib/http/csp";

const sign = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("hex");

describe("razorpay keys", () => {
  it("accepts test and live key ids only", () => {
    expect(RAZORPAY_KEY_ID_RE.test("rzp_test_AbCdEf123456")).toBe(true);
    expect(RAZORPAY_KEY_ID_RE.test("rzp_live_AbCdEf123456")).toBe(true);
    expect(RAZORPAY_KEY_ID_RE.test("rzp_prod_AbCdEf123456")).toBe(false);
    expect(RAZORPAY_KEY_ID_RE.test("AbCdEf123456")).toBe(false);
  });
  it("derives the mode from the key id", () => {
    expect(razorpayEnvironment("rzp_live_AbCdEf123456")).toBe("production");
    expect(razorpayEnvironment("rzp_test_AbCdEf123456")).toBe("sandbox");
  });
});

describe("razorpay outcomes", () => {
  it("only a captured payment counts as paid", () => {
    const o = resolveRazorpayOutcome([
      { id: "pay_failed1", status: "failed", amount: 25000, currency: "INR" },
      { id: "pay_ok12345", status: "captured", amount: 25000, currency: "INR", method: "upi" },
    ], false);
    expect(o).toMatchObject({ outcome: "paid", amountMinor: 25000, currency: "INR", providerPaymentId: "pay_ok12345", method: "upi" });
  });
  it("stays pending while the customer may still pay", () => {
    expect(resolveRazorpayOutcome([], false).outcome).toBe("pending");
    expect(resolveRazorpayOutcome([{ id: "pay_f", status: "failed" }], false).outcome).toBe("pending");
    expect(resolveRazorpayOutcome([{ id: "pay_a", status: "authorized" }], true).outcome).toBe("pending");
  });
  it("fails an expired attempt with no money in flight", () => {
    expect(resolveRazorpayOutcome([{ id: "pay_f", status: "failed", error_code: "BAD_REQUEST_ERROR" }], true))
      .toMatchObject({ outcome: "failed", failure: "BAD_REQUEST_ERROR" });
    expect(resolveRazorpayOutcome([], true)).toMatchObject({ outcome: "failed", failure: "EXPIRED" });
  });
  it("captures only an authorized payment of exactly the expected amount", () => {
    const pays = [{ id: "pay_less", status: "authorized", amount: 100, currency: "INR" },
                  { id: "pay_good", status: "authorized", amount: 25000, currency: "INR" }];
    expect(capturable(pays, 25000, "INR")?.id).toBe("pay_good");
    expect(capturable(pays, 30000, "INR")).toBeNull();
    expect(capturable(pays, 25000, "USD")).toBeNull();
  });
  it("maps methods and refund states", () => {
    expect(razorpayMethod("emi")).toBe("card");
    expect(razorpayMethod("paylater")).toBe("wallet");
    expect(razorpayRefundOutcome({ status: "processed" })).toBe("processed");
    expect(razorpayRefundOutcome({ status: "pending" })).toBe("processing");
    expect(razorpayRefundOutcome({ status: "failed" })).toBe("failed");
  });
});

describe("razorpay webhooks", () => {
  const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { order_id: "order_ABCdef123456" } } } });
  it("checks the HMAC signature in constant time", () => {
    expect(verifyRazorpaySignature(body, sign(body, "whsec_123456"), "whsec_123456")).toBe(true);
    expect(verifyRazorpaySignature(body, sign(body, "other-secret"), "whsec_123456")).toBe(false);
    expect(verifyRazorpaySignature(body + " ", sign(body, "whsec_123456"), "whsec_123456")).toBe(false);
    expect(verifyRazorpaySignature(body, null, "whsec_123456")).toBe(false);
    expect(verifyRazorpaySignature(body, "not-hex", "whsec_123456")).toBe(false);
  });
  it("finds the order or refund and nothing else", () => {
    expect(razorpayWebhookTarget(JSON.parse(body))).toEqual({ kind: "payment", razorpayOrderId: "order_ABCdef123456" });
    expect(razorpayWebhookTarget({ event: "order.paid", payload: { order: { entity: { id: "order_ABCdef123456" } } } }))
      .toEqual({ kind: "payment", razorpayOrderId: "order_ABCdef123456" });
    expect(razorpayWebhookTarget({ event: "refund.processed", payload: { refund: { entity: {
      receipt: "rf_0123456789abcdef0123456789abcdef", payment_id: "pay_ABCdef123456" } } } }))
      .toEqual({ kind: "refund", paymentId: "pay_ABCdef123456", refundId: "rf_0123456789abcdef0123456789abcdef" });
    expect(razorpayWebhookTarget({ event: "refund.processed", payload: { refund: { entity: { receipt: "someone-else", payment_id: "pay_ABCdef123456" } } } }))
      .toEqual({ kind: "ignored" });
    expect(razorpayWebhookTarget({ event: "payment.captured", payload: { payment: { entity: { order_id: "x" } } } })).toEqual({ kind: "ignored" });
    expect(razorpayWebhookTarget(null)).toEqual({ kind: "ignored" });
  });
});

describe("content security policy", () => {
  it("allows Razorpay only on customer order pages", () => {
    expect(contentSecurityPolicy("/order/demo-cafe/o/123")).toContain("https://checkout.razorpay.com");
    expect(contentSecurityPolicy("/t/demo-cafe/orders")).not.toContain("razorpay");
  });
});
