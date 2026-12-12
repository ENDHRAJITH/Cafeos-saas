import { describe, expect, it } from "vitest";
import { dataPlaneStatusFor, escapeHtml, monthlyValue, renderBillingEmail } from "@/domain/billing/billing";

describe("billing", () => {
  it("data plane status follows admin suspension, then billing", () => {
    expect(dataPlaneStatusFor("active", "active")).toBe("active");
    expect(dataPlaneStatusFor("active", "past_due")).toBe("active");
    expect(dataPlaneStatusFor("active", "suspended")).toBe("read_only");
    expect(dataPlaneStatusFor("active", "cancelled")).toBe("read_only");
    expect(dataPlaneStatusFor("suspended", "active")).toBe("suspended");
    expect(dataPlaneStatusFor("active", null)).toBe("active");
  });
  it("MRR", () => {
    expect(monthlyValue(120000, "annual")).toBe(10000);
    expect(monthlyValue(999, "monthly")).toBe(999);
  });
  it("emails escape database values", () => {
    const e = renderBillingEmail("invoice_issued", {
      businessName: "<b>Evil</b> Cafe", ownerName: "A & B", sellerName: "CafeOS", billingUrl: "https://x.test/billing",
      invoice: { number: "INV-202603-0001", totalMinor: 118000, currency: "INR", dueAt: "2026-03-21T00:00:00Z", periodStart: "2026-03-14T00:00:00Z", periodEnd: "2026-04-14T00:00:00Z", planName: "Professional" },
      paymentInstructions: "UPI <script>",
    });
    expect(e.subject).toContain("INV-202603-0001");
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("A &amp; B");
    expect(e.text).toContain("How to pay: UPI <script>");
    expect(e.text).toContain("Please pay by");
    expect(escapeHtml(`"'`)).toBe("&quot;&#39;");
  });
  it("receipt has no payment instructions", () => {
    const e = renderBillingEmail("payment_received", { businessName: "C", ownerName: "O", sellerName: "S", billingUrl: "u", paymentInstructions: "PAYME",
      invoice: { number: "N", totalMinor: 100, currency: "INR", dueAt: null, periodStart: null, periodEnd: null, planName: null } });
    expect(e.text).not.toContain("PAYME");
  });
});
