import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  cashfreeCustomerId, cashfreePhone, refundIdFor, refundOutcome, refundUuidFrom, resolveOutcome,
  toMajor, toMinor, verifyCashfreeSignature, webhookTarget,
} from "@/domain/payments/cashfree";
import { contentSecurityPolicy } from "@/lib/http/csp";

const sign = (ts: string, body: string, secret: string) => createHmac("sha256", secret).update(ts + body).digest("base64");
const OID = "cafeos_0123456789abcdef0123456789abcdef";

describe("cashfree amounts", () => {
  it("converts paise to rupees and back without float drift", () => {
    expect(toMajor(31500)).toBe(315);
    expect(toMajor(1999)).toBe(19.99);
    expect(toMinor(19.99)).toBe(1999);
    expect(toMinor("315.00")).toBe(31500);
    expect(toMinor(0.1 + 0.2)).toBe(30);
  });
  it("rejects bad amounts", () => {
    expect(() => toMajor(-1)).toThrow();
    expect(() => toMajor(1.5)).toThrow();
    expect(toMinor("abc")).toBeNull();
    expect(toMinor(-5)).toBeNull();
    expect(toMinor(undefined)).toBeNull();
  });
});

describe("cashfree customer details", () => {
  it("normalises Indian numbers to 10 digits and keeps other countries in E.164", () => {
    expect(cashfreePhone("+919876543210")).toBe("9876543210");
    expect(cashfreePhone("98765 43210")).toBe("9876543210");
    expect(cashfreePhone("09876543210")).toBe("9876543210");
    expect(cashfreePhone("+447700900123")).toBe("+447700900123");
    expect(cashfreePhone("12345")).toBeNull();
    expect(cashfreePhone(null)).toBeNull();
  });
  it("builds alphanumeric customer ids", () => {
    expect(cashfreeCustomerId("1b2c3d4e-0000-4000-8000-000000000001", "9876543210")).toMatch(/^c[0-9a-f]+$/);
    expect(cashfreeCustomerId(null, "+447700900123")).toBe("g447700900123");
  });
});

describe("cashfree outcome", () => {
  it("is paid only with a SUCCESS payment, using that payment's amount", () => {
    const o = resolveOutcome({ order_status: "PAID", order_currency: "INR" },
      [{ payment_status: "FAILED", payment_amount: 315 }, { payment_status: "SUCCESS", payment_amount: 315, cf_payment_id: 5114910, payment_group: "upi" }]);
    expect(o).toMatchObject({ outcome: "paid", amountMinor: 31500, currency: "INR", providerPaymentId: "5114910", method: "upi" });
  });
  it("keeps an ACTIVE order with failed attempts pending (customer may retry)", () => {
    expect(resolveOutcome({ order_status: "ACTIVE" }, [{ payment_status: "FAILED" }, { payment_status: "USER_DROPPED" }]).outcome).toBe("pending");
  });
  it("does not trust order_status PAID without a successful payment record", () => {
    expect(resolveOutcome({ order_status: "PAID" }, []).outcome).toBe("pending");
  });
  it("fails expired and terminated orders", () => {
    expect(resolveOutcome({ order_status: "EXPIRED" }, []).outcome).toBe("failed");
    expect(resolveOutcome({ order_status: "TERMINATED" }, []).failure).toBe("TERMINATED");
  });
  it("maps refund statuses", () => {
    expect(refundOutcome({ refund_status: "SUCCESS" })).toBe("processed");
    expect(refundOutcome({ refund_status: "PENDING" })).toBe("processing");
    expect(refundOutcome({ refund_status: "ONHOLD" })).toBe("processing");
    expect(refundOutcome({ refund_status: "CANCELLED" })).toBe("failed");
  });
  it("round-trips refund ids", () => {
    const u = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(refundIdFor(u)).toBe("rf_0f8fad5bd9cb469fa16570867728950e");
    expect(refundUuidFrom(refundIdFor(u))).toBe(u);
    expect(refundUuidFrom("rf_nothex")).toBeNull();
  });
});

describe("cashfree webhook signature", () => {
  const body = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: OID, order_amount: 1 } } });
  it("accepts the right signature", () => {
    expect(verifyCashfreeSignature(body, "1700000000000", sign("1700000000000", body, "s3cret"), "s3cret")).toBe(true);
  });
  it("rejects a tampered body, timestamp or wrong secret", () => {
    const sig = sign("1700000000000", body, "s3cret");
    expect(verifyCashfreeSignature(body.replace('"order_amount":1', '"order_amount":9'), "1700000000000", sig, "s3cret")).toBe(false);
    expect(verifyCashfreeSignature(body, "1700000000001", sig, "s3cret")).toBe(false);
    expect(verifyCashfreeSignature(body, "1700000000000", sign("1700000000000", body, "other"), "s3cret")).toBe(false);
    expect(verifyCashfreeSignature(body, null, sig, "s3cret")).toBe(false);
    expect(verifyCashfreeSignature(body, "1700000000000", "", "s3cret")).toBe(false);
    expect(verifyCashfreeSignature(body, "1700000000000", "not base64 at all !!", "s3cret")).toBe(false);
  });
});

describe("cashfree webhook target", () => {
  it("finds payment and refund events by our own ids only", () => {
    expect(webhookTarget({ data: { order: { order_id: OID } } })).toEqual({ kind: "payment", providerOrderId: OID });
    expect(webhookTarget({ data: { refund: { order_id: OID, refund_id: "rf_0f8fad5bd9cb469fa16570867728950e" } } }))
      .toEqual({ kind: "refund", providerOrderId: OID, refundId: "rf_0f8fad5bd9cb469fa16570867728950e" });
    expect(webhookTarget({ data: { order: { order_id: "someone_elses_order" } } })).toEqual({ kind: "ignored" });
    expect(webhookTarget({ data: { refund: { order_id: OID, refund_id: "x" } } })).toEqual({ kind: "ignored" });
    expect(webhookTarget(null)).toEqual({ kind: "ignored" });
  });
});

describe("content security policy", () => {
  it("allows Cashfree only on customer order pages", () => {
    const order = contentSecurityPolicy("/order/demo-cafe/o/123");
    expect(order).toContain("script-src 'self' 'unsafe-inline'");
    expect(order).toContain("https://sdk.cashfree.com");
    expect(order).toMatch(/form-action 'self' https:\/\/\*\.cashfree\.com/);
    const staff = contentSecurityPolicy("/t/demo-cafe/orders");
    expect(staff).not.toContain("cashfree");
    expect(staff).toContain("frame-src 'none'");
    expect(contentSecurityPolicy()).not.toContain("cashfree");
  });
});
