import { z } from "zod";
import { UPI_REFERENCE_RE } from "@/domain/payments/upi";
import { MAX_LINE_NOTE, MAX_LINES, MAX_QTY } from "@/domain/ordering/cart";

/**
 * Normalises a phone number typed by a customer to E.164. Ten-digit Indian
 * mobile numbers (with or without 0 / 91 in front) get +91; anything else
 * must already be in international format.
 */
export function normalisePhone(input: string): string | null {
  const s = input.replace(/[\s()-]/g, "");
  if (s === "") return null;
  if (/^[6-9]\d{9}$/.test(s)) return `+91${s}`;
  if (/^0[6-9]\d{9}$/.test(s)) return `+91${s.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(s)) return `+${s}`;
  if (/^\+[1-9]\d{6,14}$/.test(s)) return s;
  return "invalid";
}

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{20,64}$/;

export const cartLinesSchema = z.array(z.object({
  productId: z.uuid(),
  variantId: z.uuid().nullable(),
  addonIds: z.array(z.uuid()).max(30),
  quantity: z.number().int().min(1).max(MAX_QTY),
  notes: z.string().max(MAX_LINE_NOTE).nullable().optional(),
})).min(1, "Your cart is empty.").max(MAX_LINES);

export const phoneField = z.string().max(20).transform((v, ctx) => {
  const p = normalisePhone(v);
  if (p === "invalid") { ctx.addIssue({ code: "custom", message: "Enter a 10-digit mobile number" }); return z.NEVER; }
  return p;
});

/** Optional coupon code typed by a customer or cashier. "" = none. */
export const couponCodeField = z.string().trim().max(32).default("")
  .refine((v) => v === "" || /^[A-Za-z0-9_-]{3,32}$/.test(v), "That code isn't valid.");

export const checkoutSchema = z.object({
  idempotencyKey: z.string().regex(IDEMPOTENCY_KEY_RE),
  expectedTotal: z.number().int().nonnegative(),
  lines: cartLinesSchema,
  customerName: z.string().trim().min(1, "Please tell us your name").max(60, "Keep your name under 60 characters"),
  customerPhone: phoneField,
  notes: z.string().trim().max(300, "Keep the note under 300 characters").default(""),
  updatesConsent: z.boolean(),
  offersConsent: z.boolean(),
  couponCode: couponCodeField,
}).refine((v) => v.customerPhone !== null || (!v.updatesConsent && !v.offersConsent), {
  path: ["customerPhone"], message: "Add your mobile number to get messages",
});

export type CheckoutInput = z.input<typeof checkoutSchema>;

/** Wording stored with consent records as evidence of what the customer agreed to. */
export const CONSENT_WORDING = {
  updates: "Send me updates about this order on WhatsApp.",
  offers: "Send me offers and news from this business on WhatsApp. I can opt out at any time.",
} as const;

/** Customer's "I've paid" claim: the UPI reference (UTR) is optional but helps staff find the payment. */
export const upiClaimSchema = z.object({
  reference: z.string().max(60).transform((s) => s.replace(/\s+/g, "").toUpperCase()).refine((s) => s === "" || UPI_REFERENCE_RE.test(s), "Enter the 12-digit UPI reference (UTR) or leave it blank"),
});

/** POS bill as the cashier's screen sends it: identifiers, quantities and how it was paid. Never prices. */
export const POS_METHODS = ["cash", "upi", "card"] as const;
export const posOrderSchema = z.object({
  branchId: z.uuid(),
  idempotencyKey: z.string().regex(IDEMPOTENCY_KEY_RE),
  expectedTotal: z.number().int().nonnegative(),
  orderType: z.enum(["dine_in", "takeaway", "counter"]),
  tableId: z.uuid().nullable(),
  lines: cartLinesSchema,
  customerName: z.string().trim().max(60, "Keep the name under 60 characters").default(""),
  customerPhone: phoneField,
  notes: z.string().trim().max(300, "Keep the note under 300 characters").default(""),
  /** Customer agreed (asked by the cashier) to WhatsApp updates about this order. */
  whatsappConsent: z.boolean().default(false),
  couponCode: couponCodeField,
  /** Loyalty points to use on this bill (0 = none). Re-checked on the server and in the database. */
  redeemPoints: z.number().int().min(0).max(1_000_000).default(0),
  payments: z.array(z.object({
    method: z.enum(POS_METHODS),
    amountMinor: z.number().int().positive().max(10_000_000_00),
  })).max(4, "Split across at most 4 payments"),
}).refine((v) => v.orderType === "dine_in" || v.tableId === null, { path: ["tableId"], message: "Only dine-in orders have a table" });

export type PosOrderInput = z.input<typeof posOrderSchema>;
