import { describe, expect, it } from "vitest";
import { cashChange, checkTender, remaining } from "@/domain/payments/tender";
import { splitTax } from "@/domain/pricing/tax-split";
import { itemsForStation, KITCHEN_NEXT, ticketAge, type TicketItem } from "@/domain/kitchen/tickets";
import { posOrderSchema } from "@/lib/validation/ordering";

describe("POS tender", () => {
  it("needs payments that add up to the bill exactly", () => {
    expect(checkTender(31500, [{ method: "cash", amountMinor: 31500 }])).toEqual({ ok: true });
    expect(checkTender(31500, [{ method: "cash", amountMinor: 20000 }, { method: "upi", amountMinor: 11500 }])).toEqual({ ok: true });
    expect(checkTender(31500, [{ method: "cash", amountMinor: 20000 }]).ok).toBe(false);
    expect(checkTender(31500, [{ method: "cash", amountMinor: 40000 }]).ok).toBe(false);
    expect(checkTender(31500, []).ok).toBe(false);
    expect(checkTender(100, [{ method: "cash", amountMinor: 0 }, { method: "upi", amountMinor: 100 }]).ok).toBe(false);
    expect(checkTender(100, Array.from({ length: 5 }, () => ({ method: "cash" as const, amountMinor: 20 }))).ok).toBe(false);
  });
  it("works out what is left and the change for cash", () => {
    expect(remaining(31500, [{ method: "cash", amountMinor: 20000 }])).toBe(11500);
    expect(remaining(31500, [{ method: "cash", amountMinor: 40000 }])).toBe(0);
    expect(cashChange(31500, 50000)).toBe(18500);
    expect(cashChange(31500, 31500)).toBe(0);
    expect(cashChange(31500, 30000)).toBeNull();
  });
});

describe("receipt tax split", () => {
  it("splits GST into CGST + SGST that add up to the tax collected", () => {
    expect(splitTax(1501, 500, [{ name: "CGST", rate_bps: 250 }, { name: "SGST", rate_bps: 250 }]))
      .toEqual([{ label: "CGST @ 2.5%", amount: 750 }, { label: "SGST @ 2.5%", amount: 751 }]);
  });
  it("shows one line when the rate has no components", () => {
    expect(splitTax(900, 1800, [])).toEqual([{ label: "Tax @ 18%", amount: 900 }]);
  });
});

describe("kitchen display", () => {
  const item = (id: string, station: string | null): TicketItem => ({ id, name: id, variant: null, qty: 1, notes: null, station_id: station, addons: [] });
  it("shows a station its own items plus unassigned ones", () => {
    const items = [item("tea", "bar"), item("burger", "grill"), item("water", null)];
    expect(itemsForStation(items, null).map((i) => i.id)).toEqual(["tea", "burger", "water"]);
    expect(itemsForStation(items, "grill").map((i) => i.id)).toEqual(["burger", "water"]);
  });
  it("flags late tickets", () => {
    const now = Date.parse("2026-12-12T10:30:00Z");
    expect(ticketAge("2026-12-12T10:25:00Z", now)).toEqual({ minutes: 5, level: "ok" });
    expect(ticketAge("2026-12-12T10:18:00Z", now)).toEqual({ minutes: 12, level: "warn" });
    expect(ticketAge("2026-12-12T10:05:00Z", now)).toEqual({ minutes: 25, level: "late" });
    expect(ticketAge(null, now).minutes).toBe(0);
  });
  it("moves tickets forward one step at a time", () => {
    expect(KITCHEN_NEXT.confirmed.to).toBe("accepted");
    expect(KITCHEN_NEXT.accepted.to).toBe("preparing");
    expect(KITCHEN_NEXT.preparing.to).toBe("ready");
    expect(KITCHEN_NEXT.ready.to).toBe("completed");
  });
});

describe("POS bill validation", () => {
  const base = {
    branchId: "11111111-1111-4111-8111-111111111111", idempotencyKey: "pos_0123456789abcdef0123456789abcdef", expectedTotal: 4500,
    orderType: "takeaway" as const, tableId: null, customerName: "", customerPhone: "", notes: "",
    lines: [{ productId: "22222222-2222-4222-8222-000000000001", variantId: null, addonIds: [], quantity: 1 }], payments: [],
  };
  it("accepts a walk-in bill without customer details", () => {
    const r = posOrderSchema.parse(base);
    expect(r.customerPhone).toBeNull();
  });
  it("refuses a table on a takeaway bill, unknown methods and too many splits", () => {
    expect(posOrderSchema.safeParse({ ...base, tableId: "33333333-3333-4333-8333-000000000001" }).success).toBe(false);
    expect(posOrderSchema.safeParse({ ...base, payments: [{ method: "wallet", amountMinor: 4500 }] }).success).toBe(false);
    expect(posOrderSchema.safeParse({ ...base, payments: Array.from({ length: 5 }, () => ({ method: "cash", amountMinor: 900 })) }).success).toBe(false);
  });
  it("never accepts prices from the screen", () => {
    const r = posOrderSchema.parse({ ...base, lines: [{ ...base.lines[0], unitPrice: 1 }] });
    expect(r.lines[0]).not.toHaveProperty("unitPrice");
  });
});
