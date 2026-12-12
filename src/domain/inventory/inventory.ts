import type { Minor } from "@/domain/money";

/**
 * Inventory arithmetic shown on screens. The database does the real stock
 * moves (app.convert_qty, the stock ledger); these mirror its formulas for
 * previews, so they must stay identical.
 */
export type Dimension = "mass" | "volume" | "count" | "length";
export type Unit = { id: string; code: string; name: string; dimension: Dimension; factor: number };

/** Same rule as app.convert_qty: only within one dimension. */
export function convertQty(qty: number, from: Unit, to: Unit): number {
  if (from.id === to.id) return qty;
  if (from.dimension !== to.dimension) throw new Error(`cannot convert ${from.code} to ${to.code}`);
  return (qty * from.factor) / to.factor;
}

export const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** "1.5 kg", "12 pc", "0.25 l" — trims trailing zeros. */
export function formatQty(n: number, unitCode?: string): string {
  const s = round4(n).toLocaleString("en-IN", { maximumFractionDigits: 4 });
  return unitCode ? `${s} ${unitCode}` : s;
}

/** Strict quantity input: up to 4 decimals, no exponent or sign tricks. */
export function parseQty(input: string, { allowNegative = false, allowZero = false } = {}): number | null {
  const s = input.trim().replace(/,/g, "");
  if (!(allowNegative ? /^-?\d{1,9}(\.\d{1,4})?$/ : /^\d{1,9}(\.\d{1,4})?$/).test(s)) return null;
  const n = Number(s);
  if (!allowZero && n === 0) return null;
  return n;
}

/** Value of stock at the last purchase cost (cost is per stock unit). */
export const stockValue = (qty: number, lastCostMinor: Minor | null): Minor => (lastCostMinor ? Math.round(Math.max(0, qty) * lastCostMinor) : 0);

export type RecipeLine = { qty: number; unit: Unit; stockUnit: Unit; wastageBps: number; costPerStockUnit: Minor | null };

/** Food cost of one portion — same formula as the recipe_costs view. */
export function recipeCost(lines: RecipeLine[], yieldQty: number): { cost: Minor; missingCosts: boolean } {
  let total = 0; let missing = false;
  for (const l of lines) {
    if (l.costPerStockUnit === null) { missing = true; continue; }
    total += convertQty(l.qty, l.unit, l.stockUnit) * (1 + l.wastageBps / 10000) * l.costPerStockUnit;
  }
  return { cost: Math.round(total / (yieldQty > 0 ? yieldQty : 1)), missingCosts: missing };
}

/** Food cost as a share of the selling price, in basis points (3000 = 30%). */
export const foodCostBps = (cost: Minor, price: Minor): number | null => (price > 0 ? Math.round((cost * 10000) / price) : null);

/** PO line maths, mirroring save_purchase_order. */
export function poTotals(lines: { qty: number; unitCostMinor: Minor; taxBps: number }[]): { subtotal: Minor; tax: Minor; total: Minor } {
  let subtotal = 0; let tax = 0;
  for (const l of lines) {
    const line = Math.round(round4(l.qty) * l.unitCostMinor);
    subtotal += line;
    tax += Math.floor((line * l.taxBps + 5000) / 10000);
  }
  return { subtotal, tax, total: subtotal + tax };
}

export const ADJUSTMENT_KINDS = {
  stock_count: "Stock count",
  wastage: "Wastage",
  damage: "Damaged",
  expiry: "Expired",
  correction: "Correction",
} as const;
export type AdjustmentKind = keyof typeof ADJUSTMENT_KINDS;

export const MOVEMENT_LABEL: Record<string, string> = {
  opening: "Opening stock", purchase_receipt: "Received", sale_deduction: "Used in orders", sale_reversal: "Order cancelled",
  adjustment: "Adjustment", wastage: "Wastage", transfer_in: "Transfer in", transfer_out: "Transfer out",
};

export const PO_STATUS_LABEL: Record<string, string> = {
  draft: "Draft", pending_approval: "Waiting for approval", approved: "Approved", partially_received: "Partly received",
  received: "Received", cancelled: "Cancelled", closed: "Closed",
};

export const INGREDIENT_CATEGORIES = { ingredient: "Ingredient", raw_material: "Raw material", packaging: "Packaging", consumable: "Consumable" } as const;
