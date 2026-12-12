import { z } from "zod";
import { parseMajorToMinor } from "@/domain/money";
import { ADJUSTMENT_KINDS, INGREDIENT_CATEGORIES, parseQty } from "@/domain/inventory/inventory";
import { normalisePhone } from "./ordering";
import { emailField } from "./tenant";

const blank = (v: unknown) => (v === undefined || v === null ? "" : v);
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => z.preprocess(blank, z.string().trim().max(max).transform((s) => (s === "" ? null : s)));
const uuid = z.uuid("Choose a valid option");
const optUuid = z.preprocess(blank, z.string().trim().transform((s, ctx) => {
  if (s === "") return null;
  if (!z.uuid().safeParse(s).success) { ctx.addIssue({ code: "custom", message: "Choose a valid option" }); return z.NEVER; }
  return s;
}));
const qty = (opts?: { allowNegative?: boolean; allowZero?: boolean }) => z.preprocess(blank, z.string().transform((s, ctx) => {
  const n = parseQty(s, opts);
  if (n === null) { ctx.addIssue({ code: "custom", message: opts?.allowNegative ? "Enter a number like 2.5 or -1" : "Enter a quantity like 2 or 0.5" }); return z.NEVER; }
  return n;
}));
const optQty = z.preprocess(blank, z.string().transform((s, ctx) => {
  if (s.trim() === "") return null;
  const n = parseQty(s, { allowZero: true });
  if (n === null) { ctx.addIssue({ code: "custom", message: "Enter a quantity like 2 or 0.5" }); return z.NEVER; }
  return n;
}));
const money = z.preprocess(blank, z.string().transform((s, ctx) => {
  const v = parseMajorToMinor(s);
  if (v === null) { ctx.addIssue({ code: "custom", message: "Enter an amount like 149 or 149.50" }); return z.NEVER; }
  return v;
}));
const optMoney = z.preprocess(blank, z.string().transform((s, ctx) => {
  if (s.trim() === "") return null;
  const v = parseMajorToMinor(s);
  if (v === null) { ctx.addIssue({ code: "custom", message: "Enter an amount like 149 or 149.50" }); return z.NEVER; }
  return v;
}));
const pctToBps = z.preprocess(blank, z.string().trim().transform((s, ctx) => {
  if (s === "") return 0;
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s);
  const bps = m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : NaN;
  if (!m || bps > 10000) { ctx.addIssue({ code: "custom", message: "0 to 100" }); return z.NEVER; }
  return bps;
}));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const optDate = z.preprocess(blank, z.string().trim().transform((s, ctx) => {
  if (s === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) { ctx.addIssue({ code: "custom", message: "Choose a date" }); return z.NEVER; }
  return s;
}));

export const ingredientSchema = z.object({
  name: text(80).min(2, "Enter a name"),
  sku: optText(40),
  category: z.enum(Object.keys(INGREDIENT_CATEGORIES) as [keyof typeof INGREDIENT_CATEGORIES]),
  unitId: uuid,
  minStock: qty({ allowZero: true }),
  reorderQty: optQty,
  cost: optMoney,
  defaultSupplierId: optUuid,
  isPerishable: z.boolean(),
  isActive: z.boolean(),
});

export const supplierSchema = z.object({
  name: text(120).min(2, "Enter the supplier's name"),
  contactName: optText(80),
  phone: z.preprocess(blank, z.string().trim().transform((s, ctx) => {
    if (s === "") return null;
    const p = normalisePhone(s);
    if (!p || p === "invalid") { ctx.addIssue({ code: "custom", message: "Enter a valid mobile number" }); return z.NEVER; }
    return p;
  })),
  email: z.preprocess(blank, z.union([z.literal(""), emailField()]).transform((s) => (s === "" ? null : s))),
  taxNo: optText(30),
  address: optText(300),
  paymentTermsDays: z.coerce.number().int("Whole number").min(0).max(365),
  notes: optText(500),
  isActive: z.boolean(),
});

/** Lines arrive as one JSON field built by the line editor. */
const jsonLines = <T extends z.ZodType>(line: T, max: number) => z.string().transform((s, ctx) => {
  try { return JSON.parse(s) as unknown; } catch { ctx.addIssue({ code: "custom", message: "Add at least one line" }); return z.NEVER; }
}).pipe(z.array(line).max(max, `Up to ${max} lines`));

const adjustLine = z.object({ ingredientId: uuid, qty: z.string(), reason: z.string().trim().max(120).optional() });
export const adjustmentSchema = z.object({
  branchId: uuid,
  kind: z.enum(Object.keys(ADJUSTMENT_KINDS) as [keyof typeof ADJUSTMENT_KINDS]),
  notes: optText(300),
  items: jsonLines(adjustLine, 300),
}).transform((v, ctx) => {
  // Lines left empty are skipped (a stock count lists every ingredient).
  const items = v.items.flatMap((l, i) => {
    if (l.qty.trim() === "") return [];
    const n = parseQty(l.qty, { allowNegative: v.kind === "correction", allowZero: v.kind === "stock_count" });
    if (n === null) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: enter a ${v.kind === "correction" ? "change like 2 or -1" : "quantity"}` });
    return [{ ingredient_id: l.ingredientId, quantity: n ?? 0, reason: l.reason || null }];
  });
  if (items.length === 0) ctx.addIssue({ code: "custom", path: ["items"], message: "Enter a quantity for at least one ingredient" });
  return { ...v, items };
});

const recipeLine = z.object({ ingredientId: uuid, qty: z.string(), unitId: uuid, wastage: z.string().optional() });
export const recipeSchema = z.object({
  variantId: optUuid,
  yieldQty: qty(),
  notes: optText(300),
  items: jsonLines(recipeLine, 100),
}).transform((v, ctx) => {
  const items = v.items.map((l, i) => {
    const n = parseQty(l.qty);
    const w = pctToBps.safeParse(l.wastage ?? "");
    if (n === null) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: enter a quantity` });
    if (!w.success || w.data > 9000) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: wastage 0–90%` });
    return { ingredient_id: l.ingredientId, quantity: n ?? 0, unit_id: l.unitId, wastage_bps: w.success ? w.data : 0 };
  });
  return { ...v, items };
});

const poLine = z.object({ ingredientId: uuid, qty: z.string(), unitId: uuid, cost: z.string(), tax: z.string().optional() });
export const purchaseOrderSchema = z.object({
  branchId: uuid,
  supplierId: uuid,
  expectedDate: optDate,
  notes: optText(500),
  items: jsonLines(poLine, 200),
}).transform((v, ctx) => {
  const items = v.items.map((l, i) => {
    const n = parseQty(l.qty);
    const c = parseMajorToMinor(l.cost);
    const t = pctToBps.safeParse(l.tax ?? "");
    if (n === null) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: enter a quantity` });
    if (c === null) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: enter a price per unit` });
    if (!t.success) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: tax 0–100%` });
    return { ingredient_id: l.ingredientId, quantity: n ?? 0, unit_id: l.unitId, unit_cost_minor: c ?? 0, tax_rate_bps: t.success ? t.data : 0 };
  });
  if (items.length === 0) ctx.addIssue({ code: "custom", path: ["items"], message: "Add at least one ingredient" });
  return { ...v, items };
});

const receiveLine = z.object({
  poItemId: z.string().optional(), ingredientId: uuid, qty: z.string(), unitId: uuid, cost: z.string(),
  batch: z.string().trim().max(40).optional(), expiry: z.string().optional(),
});
export const receiptSchema = z.object({
  branchId: uuid,
  supplierId: uuid,
  purchaseOrderId: optUuid,
  notes: optText(500),
  items: jsonLines(receiveLine, 200),
}).transform((v, ctx) => {
  const items = v.items.flatMap((l, i) => {
    if (v.purchaseOrderId && l.qty.trim() === "") return [];   // nothing of this line arrived
    const n = parseQty(l.qty);
    const c = parseMajorToMinor(l.cost);
    const exp = l.expiry && /^\d{4}-\d{2}-\d{2}$/.test(l.expiry) ? l.expiry : null;
    if (n === null) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: enter the quantity received` });
    if (c === null) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: enter the price per unit` });
    if (l.poItemId && !z.uuid().safeParse(l.poItemId).success) ctx.addIssue({ code: "custom", path: ["items"], message: `Line ${i + 1}: invalid line` });
    return [{ po_item_id: l.poItemId || null, ingredient_id: l.ingredientId, quantity: n ?? 0, unit_id: l.unitId, unit_cost_minor: c ?? 0,
      batch_code: l.batch || null, expires_on: exp }];
  });
  if (items.length === 0) ctx.addIssue({ code: "custom", path: ["items"], message: "Enter what was received" });
  return { ...v, items };
});

export const EXPENSE_METHODS = ["cash", "bank_transfer", "upi", "card", "cheque", "other"] as const;
export const expenseSchema = z.object({
  categoryId: uuid,
  branchId: optUuid,
  amount: money.refine((m) => m > 0, "Enter the amount"),
  tax: optMoney,
  expenseDate: date,
  payee: optText(120),
  description: optText(1000),
  reference: optText(60),
  paymentStatus: z.enum(["paid", "unpaid", "partially_paid"]),
  paymentMethod: z.preprocess(blank, z.union([z.literal(""), z.enum(EXPENSE_METHODS)]).transform((s) => (s === "" ? null : s))),
});

export const expenseCategorySchema = z.object({
  name: text(60).min(2, "Enter a name"),
  costClass: z.enum(["cogs", "operating", "payroll", "non_operating"]),
});

export const inventorySettingsSchema = z.object({
  stage: z.enum(["disabled", "on_confirmed", "on_completed"]),
  allowNegative: z.boolean(),
});
