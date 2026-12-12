import { describe, expect, it } from "vitest";
import { convertQty, foodCostBps, formatQty, parseQty, poTotals, recipeCost, stockValue, type Unit } from "@/domain/inventory/inventory";
import { adjustmentSchema, purchaseOrderSchema, receiptSchema, recipeSchema, supplierSchema } from "@/lib/validation/inventory";

const u = (code: string, dimension: Unit["dimension"], factor: number): Unit => ({ id: code, code, name: code, dimension, factor });
const g = u("g", "mass", 1), kg = u("kg", "mass", 1000), ml = u("ml", "volume", 1), l = u("l", "volume", 1000), pc = u("pc", "count", 1), dz = u("dz", "count", 12);
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e", ID2 = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

describe("units and quantities", () => {
  it("converts within a dimension like app.convert_qty", () => {
    expect(convertQty(250, ml, l)).toBe(0.25);
    expect(convertQty(2, dz, pc)).toBe(24);
    expect(convertQty(1.5, kg, g)).toBe(1500);
    expect(() => convertQty(1, g, ml)).toThrow();
  });
  it("parses quantities strictly", () => {
    expect(parseQty("2.5")).toBe(2.5);
    expect(parseQty("1,000")).toBe(1000);
    expect(parseQty("0")).toBeNull();
    expect(parseQty("0", { allowZero: true })).toBe(0);
    expect(parseQty("-1")).toBeNull();
    expect(parseQty("-1", { allowNegative: true })).toBe(-1);
    expect(parseQty("1e5")).toBeNull();
    expect(parseQty("1.23456")).toBeNull();
    expect(formatQty(0.25, "l")).toBe("0.25 l");
  });
});

describe("costs", () => {
  it("prices a recipe portion like the recipe_costs view", () => {
    // 1 bun (₹8.33/pc) + 250 ml milk (₹62/l) + 18 g coffee with 10% wastage (₹1,200/kg)
    const r = recipeCost([
      { qty: 1, unit: pc, stockUnit: pc, wastageBps: 0, costPerStockUnit: 833 },
      { qty: 250, unit: ml, stockUnit: l, wastageBps: 0, costPerStockUnit: 6200 },
      { qty: 18, unit: g, stockUnit: kg, wastageBps: 1000, costPerStockUnit: 120000 },
    ], 1);
    expect(r).toEqual({ cost: 833 + 1550 + 2376, missingCosts: false });
    expect(recipeCost([{ qty: 1, unit: pc, stockUnit: pc, wastageBps: 0, costPerStockUnit: null }], 1).missingCosts).toBe(true);
    expect(recipeCost([{ qty: 1, unit: l, stockUnit: l, wastageBps: 0, costPerStockUnit: 2000 }], 20).cost).toBe(100);
  });
  it("food cost %, stock value and PO totals", () => {
    expect(foodCostBps(4759, 18000)).toBe(2644);
    expect(foodCostBps(100, 0)).toBeNull();
    expect(stockValue(1.5, 6200)).toBe(9300);
    expect(stockValue(-2, 6200)).toBe(0);
    // same numbers as the SQL test: 10 l × ₹60 @5% + 2 dz × ₹100
    expect(poTotals([{ qty: 10, unitCostMinor: 6000, taxBps: 500 }, { qty: 2, unitCostMinor: 10000, taxBps: 0 }])).toEqual({ subtotal: 80000, tax: 3000, total: 83000 });
  });
});

describe("inventory forms", () => {
  it("stock count skips empty lines and allows zero", () => {
    const r = adjustmentSchema.safeParse({ branchId: ID, kind: "stock_count", items: JSON.stringify([
      { ingredientId: ID, qty: "0", unitId: ID }, { ingredientId: ID2, qty: "", unitId: ID }]) });
    expect(r.success && r.data.items).toEqual([{ ingredient_id: ID, quantity: 0, reason: null }]);
  });
  it("wastage needs positive quantities, corrections may be negative", () => {
    expect(adjustmentSchema.safeParse({ branchId: ID, kind: "wastage", items: JSON.stringify([{ ingredientId: ID, qty: "-2" }]) }).success).toBe(false);
    expect(adjustmentSchema.safeParse({ branchId: ID, kind: "correction", items: JSON.stringify([{ ingredientId: ID, qty: "-2" }]) }).success).toBe(true);
    expect(adjustmentSchema.safeParse({ branchId: ID, kind: "wastage", items: "not json" }).success).toBe(false);
    expect(adjustmentSchema.safeParse({ branchId: ID, kind: "wastage", items: "[]" }).success).toBe(false);
  });
  it("PO lines become paise and basis points; the browser sends no totals", () => {
    const r = purchaseOrderSchema.safeParse({ branchId: ID, supplierId: ID2, items: JSON.stringify([{ ingredientId: ID, qty: "10", unitId: ID2, cost: "60", tax: "5", total: "1" }]) });
    expect(r.success && r.data.items).toEqual([{ ingredient_id: ID, quantity: 10, unit_id: ID2, unit_cost_minor: 6000, tax_rate_bps: 500 }]);
    expect(purchaseOrderSchema.safeParse({ branchId: ID, supplierId: ID2, items: JSON.stringify([{ ingredientId: ID, qty: "10", unitId: ID2, cost: "abc" }]) }).success).toBe(false);
  });
  it("receipts against a PO skip lines that didn't arrive", () => {
    const r = receiptSchema.safeParse({ branchId: ID, supplierId: ID2, purchaseOrderId: ID, items: JSON.stringify([
      { poItemId: ID2, ingredientId: ID, qty: "4", unitId: ID, cost: "62", batch: "M1", expiry: "2030-01-01" },
      { poItemId: ID, ingredientId: ID2, qty: "", unitId: ID, cost: "10" }]) });
    expect(r.success && r.data.items).toEqual([{ po_item_id: ID2, ingredient_id: ID, quantity: 4, unit_id: ID, unit_cost_minor: 6200, batch_code: "M1", expires_on: "2030-01-01" }]);
  });
  it("recipe wastage and supplier phone", () => {
    const r = recipeSchema.safeParse({ yieldQty: "1", items: JSON.stringify([{ ingredientId: ID, qty: "18", unitId: ID2, wastage: "10" }]) });
    expect(r.success && r.data.items[0].wastage_bps).toBe(1000);
    expect(recipeSchema.safeParse({ yieldQty: "0", items: "[]" }).success).toBe(false);
    const s = supplierSchema.safeParse({ name: "Fresh Farms", phone: "98765 43210", email: "", paymentTermsDays: "15", isActive: true });
    expect(s.success && s.data).toMatchObject({ phone: "+919876543210", email: null, paymentTermsDays: 15 });
  });
});
