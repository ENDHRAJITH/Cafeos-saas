import { z } from "zod";
import { SLUG_PATTERN } from "@/domain/tenancy/host";

/** Trims and lowercases BEFORE validating, so pasted addresses with spaces are accepted. */
export const emailField = (message = "Enter a valid email") => z.string().trim().toLowerCase().pipe(z.email(message));

const phone = z.string().trim().regex(/^\+[1-9][0-9]{6,14}$/, "Use international format, e.g. +919876543210");

export const registrationSchema = z.object({
  businessName: z.string().trim().min(2, "Enter your business name").max(120),
  slug: z.string().trim().toLowerCase().regex(SLUG_PATTERN, "3–48 characters: lowercase letters, numbers and hyphens"),
  businessType: z.enum(["cafe", "restaurant", "bakery", "juice_shop", "cloud_kitchen", "food_truck", "other"]),
  city: z.string().trim().min(2, "Enter your city").max(80),
  ownerName: z.string().trim().min(2, "Enter your name").max(120),
  ownerEmail: emailField().pipe(z.string().max(200)),
  ownerPhone: phone,
  planCode: z.string().trim().min(2).max(40),
  billingCycle: z.enum(["monthly", "annual"]),
  acceptTerms: z.literal("on", { error: "You must accept the terms to continue" }),
  // Honeypot: real users never fill this hidden field.
  website: z.string().max(0).optional().or(z.literal("")),
});
export type RegistrationInput = z.infer<typeof registrationSchema>;

export const rejectSchema = z.object({
  tenantId: z.uuid(),
  reason: z.string().trim().min(5, "Give the applicant a reason (min 5 characters)").max(500),
});

export const suspendSchema = z.object({
  tenantId: z.uuid(),
  reason: z.string().trim().min(5, "Give a reason (min 5 characters)").max(500),
});

const money = z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount like 1499 or 1499.00");
const optionalLimit = z.string().trim().regex(/^\d{0,7}$/, "Whole number, or blank for unlimited");

export const planSchema = z.object({
  id: z.uuid().optional(),
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{2,40}$/, "2–40 characters: a–z, 0–9, _ or -"),
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).optional(),
  tier: z.enum(["starter", "professional", "enterprise"]),
  infrastructureModel: z.enum(["shared", "dedicated_db", "dedicated_deployment"]),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  priceMonthly: money.optional().or(z.literal("")),
  priceAnnual: money.optional().or(z.literal("")),
  trialDays: z.coerce.number().int().min(0).max(90),
  gracePeriodDays: z.coerce.number().int().min(0).max(60),
  features: z.array(z.string()).default([]),
  limitBranches: optionalLimit,
  limitStaff: optionalLimit,
  limitProducts: optionalLimit,
  limitTables: optionalLimit,
  sortOrder: z.coerce.number().int().min(0).max(1000),
  isPublic: z.boolean(),
  isActive: z.boolean(),
}).refine((v) => v.priceMonthly || v.priceAnnual, { message: "Set a monthly or an annual price", path: ["priceMonthly"] });

export const dataPlaneSchema = z.object({
  name: z.string().trim().min(3).max(60),
  apiUrl: z.url("Enter the project URL, e.g. https://abcd.supabase.co").refine((u) => u.startsWith("https://") || u.startsWith("http://localhost") || u.startsWith("http://127.0.0.1"), "Must be https"),
  anonKey: z.string().trim().min(20, "Paste the project's anon (public) key"),
  serviceRoleKey: z.string().trim().min(20, "Paste the project's service_role key"),
  region: z.string().trim().max(40).optional(),
  maxTenants: z.coerce.number().int().min(1).max(100000),
});

export const businessProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(120),
  legalName: z.string().trim().max(160).optional(),
  taxRegistrationNo: z.string().trim().toUpperCase().max(20).regex(/^[0-9A-Z]*$/, "Letters and digits only").optional(),
  email: z.string().trim().pipe(z.union([z.literal(""), z.email("Enter a valid email")])).optional(),
  phone: phone.optional().or(z.literal("")),
  addressLine1: z.string().trim().max(200).optional(),
  addressLine2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  postalCode: z.string().trim().max(12).optional(),
  timezone: z.string().trim().refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown time zone"),
  orderReadyMode: z.enum(["whatsapp", "counter", "table_delivery", "combined"]),
  inventoryDeductionStage: z.enum(["disabled", "on_confirmed", "on_completed"]),
  pricesIncludeTax: z.boolean(),
  allowNegativeStock: z.boolean(),
  receiptFooter: z.string().trim().max(300).optional(),
});

/** Turns FormData into a plain object; repeated keys become arrays, checkboxes become booleans. */
export function formToObject(fd: FormData, opts: { arrays?: string[]; booleans?: string[] } = {}) {
  const out: Record<string, unknown> = {};
  for (const key of new Set(fd.keys())) {
    if (key.startsWith("$ACTION")) continue;
    out[key] = opts.arrays?.includes(key) ? fd.getAll(key).map(String) : String(fd.get(key) ?? "");
  }
  for (const a of opts.arrays ?? []) out[a] ??= [];
  for (const b of opts.booleans ?? []) out[b] = fd.get(b) === "on";
  return out;
}

export type FormState = { ok: boolean; message?: string; errors?: Record<string, string[]>; values?: Record<string, unknown> };

export function fieldErrors(error: z.ZodError): Record<string, string[]> {
  return z.flattenError(error).fieldErrors as Record<string, string[]>;
}
