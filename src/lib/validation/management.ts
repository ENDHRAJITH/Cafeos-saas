import { z } from "zod";
import { parseMajorToMinor } from "@/domain/money";
import { VPA_RE } from "@/domain/payments/upi";
import { emailField } from "./tenant";
import { normalisePhone } from "./ordering";
import { INSTANCE_NAME_RE, MAX_MESSAGE_LENGTH, WHATSAPP_EVENTS, WHATSAPP_MODES } from "@/domain/notifications/whatsapp";

// ---------------------------------------------------------------------------
// Field helpers (form inputs arrive as strings). Optional fields treat a field
// that the form did not post at all the same as an empty one.
// ---------------------------------------------------------------------------
const blankIfMissing = (v: unknown) => (v === undefined || v === null ? "" : v);
const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => z.preprocess(blankIfMissing, z.string().trim().max(max).transform((s) => (s === "" ? null : s)));
export const uuid = z.uuid("Choose a valid option");
const optionalUuid = z.preprocess(blankIfMissing, z.string().trim().transform((s, ctx) => {
  if (s === "") return null;
  if (!z.uuid().safeParse(s).success) { ctx.addIssue({ code: "custom", message: "Choose a valid option" }); return z.NEVER; }
  return s;
}));

/** "149", "149.5", "149.50" → 14950 paise */
export const money = z.string().transform((s, ctx) => {
  const v = parseMajorToMinor(s);
  if (v === null) { ctx.addIssue({ code: "custom", message: "Enter an amount like 149 or 149.50" }); return z.NEVER; }
  return v;
});
export const optionalMoney = z.preprocess(blankIfMissing, z.string().transform((s, ctx) => {
  if (s.trim() === "") return null;
  const v = parseMajorToMinor(s);
  if (v === null) { ctx.addIssue({ code: "custom", message: "Enter an amount like 149 or 149.50" }); return z.NEVER; }
  return v;
}));
/** "5" or "2.5" (%) → basis points */
export const percentToBps = (max: number) => z.string().trim().transform((s, ctx) => {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s);
  const bps = m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : NaN;
  if (!m || bps > max) { ctx.addIssue({ code: "custom", message: `Enter a percentage between 0 and ${max / 100}` }); return z.NEVER; }
  return bps;
});
const int = (min: number, max: number) => z.coerce.number().int(`Whole number`).min(min).max(max);
const optionalInt = (min: number, max: number) => z.preprocess(blankIfMissing, z.string().trim().transform((s, ctx) => {
  if (s === "") return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < min || n > max) { ctx.addIssue({ code: "custom", message: `Enter a whole number from ${min} to ${max}` }); return z.NEVER; }
  return n;
}));
const phone = z.preprocess(blankIfMissing, z.string().trim().transform((s, ctx) => {
  if (s === "") return null;
  if (!/^\+[1-9][0-9]{6,14}$/.test(s)) { ctx.addIssue({ code: "custom", message: "Use international format, e.g. +919876543210" }); return z.NEVER; }
  return s;
}));
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");

export const FOOD_TYPES = ["veg", "non_veg", "egg", "vegan"] as const;
export const FOOD_TYPE_LABEL: Record<(typeof FOOD_TYPES)[number], string> = {
  veg: "Veg", non_veg: "Non-veg", egg: "Contains egg", vegan: "Vegan",
};

// ---------------------------------------------------------------------------
// Branches & settings
// ---------------------------------------------------------------------------
export const branchSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,16}$/, "2–16 letters, digits or dashes"),
  name: text(120).min(2, "Enter a name"),
  phone,
  address: optionalText(300),
  city: optionalText(80),
  timezone: optionalText(64).refine((tz) => {
    if (tz === null) return true;
    try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
  }, "Unknown time zone"),
  isActive: z.boolean(),
});

export const branchSettingsSchema = z.object({
  acceptsQrOrders: z.boolean(),
  acceptsTakeaway: z.boolean(),
  acceptsDelivery: z.boolean(),
  kitchenAutoAccept: z.boolean(),
  cashOrdersRequireStaff: z.boolean(),
  serviceChargePercent: percentToBps(3000),
  deliveryCharge: money,
  orderReadyMode: z.enum(["", "whatsapp", "counter", "table_delivery", "combined"]).transform((v) => (v === "" ? null : v)),
});

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** Reads day_<n>_open / day_<n>_from / day_<n>_to fields into business_hours rows. */
export function parseHours(fd: FormData): { ok: true; hours: { weekday: number; opens_at?: string; closes_at?: string; is_closed?: boolean }[] } | { ok: false; errors: Record<string, string[]> } {
  const hours: { weekday: number; opens_at?: string; closes_at?: string; is_closed?: boolean }[] = [];
  const errors: Record<string, string[]> = {};
  for (let d = 0; d < 7; d++) {
    const open = fd.get(`day_${d}_open`) === "on";
    if (!open) { hours.push({ weekday: d, is_closed: true }); continue; }
    const from = String(fd.get(`day_${d}_from`) ?? "");
    const to = String(fd.get(`day_${d}_to`) ?? "");
    if (!time.safeParse(from).success || !time.safeParse(to).success) { errors[`day_${d}`] = ["Enter opening and closing times"]; continue; }
    if (from === to) { errors[`day_${d}`] = ["Opening and closing times must differ"]; continue; }
    hours.push({ weekday: d, opens_at: from, closes_at: to });   // closes_at < opens_at = past midnight
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, hours };
}

export const taxSettingSchema = z.object({
  name: text(60).min(2, "Enter a name"),
  ratePercent: percentToBps(10000),
  split: z.enum(["none", "cgst_sgst"]),
  isDefault: z.boolean(),
  isActive: z.boolean(),
});

export const stationSchema = z.object({
  branchId: uuid,
  name: text(60).min(1, "Enter a name"),
  sortOrder: int(0, 9999).default(0),
  isActive: z.boolean(),
});

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------
export const categorySchema = z.object({
  name: text(80).min(1, "Enter a name"),
  description: optionalText(500),
  parentId: optionalUuid,
  sortOrder: int(0, 9999).default(0),
  isActive: z.boolean(),
});

const tagList = z.preprocess(blankIfMissing, z.string()).transform((s) =>
  [...new Set(s.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 20));

export const productSchema = z.object({
  name: text(120).min(1, "Enter a name"),
  description: optionalText(2000),
  categoryId: uuid,
  basePrice: money,
  foodType: z.enum(FOOD_TYPES),
  sku: optionalText(40),
  allergens: tagList,
  tags: tagList,
  prepTimeMinutes: optionalInt(0, 600),
  taxSettingId: optionalUuid,
  kitchenStationId: optionalUuid,
  sortOrder: int(0, 9999).default(0),
  isAvailable: z.boolean(),
  isFeatured: z.boolean(),
  isSeasonal: z.boolean(),
});

export const variantSchema = z.object({
  name: text(60).min(1, "Enter a name"),
  price: money,
  isDefault: z.boolean(),
  isActive: z.boolean(),
  sortOrder: int(0, 9999).default(0),
});

export const addonGroupSchema = z.object({
  name: text(80).min(1, "Enter a name"),
  minSelect: int(0, 20),
  maxSelect: int(1, 20),
  isActive: z.boolean(),
}).refine((v) => v.maxSelect >= v.minSelect, { path: ["maxSelect"], message: "Must be at least the minimum" });

export const addonSchema = z.object({
  name: text(80).min(1, "Enter a name"),
  price: money,
  foodType: z.enum(FOOD_TYPES),
  isAvailable: z.boolean(),
  sortOrder: int(0, 9999).default(0),
});

export const branchOverrideSchema = z.object({
  branchId: uuid,
  priceOverride: optionalMoney,
  isListed: z.boolean(),
  isAvailable: z.boolean(),
});

export const availabilitySchema = z.object({
  weekdays: z.array(z.coerce.number().int().min(0).max(6)).min(1, "Pick at least one day"),
  startTime: z.preprocess(blankIfMissing, z.string()).transform((s) => s || null).pipe(time.nullable()),
  endTime: z.preprocess(blankIfMissing, z.string()).transform((s) => s || null).pipe(time.nullable()),
  startDate: z.preprocess(blankIfMissing, z.string()).transform((s) => s || null).pipe(z.iso.date().nullable()),
  endDate: z.preprocess(blankIfMissing, z.string()).transform((s) => s || null).pipe(z.iso.date().nullable()),
  branchId: optionalUuid,
}).refine((v) => (v.startTime === null) === (v.endTime === null), { path: ["endTime"], message: "Set both times or neither" })
  .refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, { path: ["endDate"], message: "End date is before start date" });

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------
export const tableSchema = z.object({
  branchId: uuid,
  label: z.string().trim().regex(/^[A-Za-z0-9 -]{1,20}$/, "Up to 20 letters, digits, spaces or dashes"),
  capacity: int(1, 100),
  area: optionalText(40),
  isActive: z.boolean(),
});

export const bulkTablesSchema = z.object({
  branchId: uuid,
  prefix: z.string().trim().regex(/^[A-Za-z]{0,4}$/, "Up to 4 letters"),
  from: int(1, 999),
  to: int(1, 999),
  capacity: int(1, 100),
  area: optionalText(40),
}).refine((v) => v.to >= v.from && v.to - v.from < 100, { path: ["to"], message: "Up to 100 tables at a time" });

// ---------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------
export const staffInviteSchema = z.object({
  email: emailField(),
  displayName: text(80).min(2, "Enter a name"),
  roleId: uuid,
  allBranches: z.boolean(),
  branchIds: z.array(z.uuid()),
  employeeCode: optionalText(20),
}).refine((v) => v.allBranches || v.branchIds.length > 0, { path: ["branchIds"], message: "Pick at least one branch" });

export const staffUpdateSchema = z.object({
  displayName: text(80).min(2, "Enter a name"),
  roleId: uuid,
  allBranches: z.boolean(),
  branchIds: z.array(z.uuid()),
  employeeCode: optionalText(20),
  hourlyRate: optionalMoney,
}).refine((v) => v.allBranches || v.branchIds.length > 0, { path: ["branchIds"], message: "Pick at least one branch" });

export const pinSchema = z.object({
  pin: z.string().regex(/^\d{4,6}$/, "4 to 6 digits"),
  confirm: z.string(),
}).refine((v) => v.pin === v.confirm, { path: ["confirm"], message: "PINs do not match" })
  .refine((v) => !/^(\d)\1+$/.test(v.pin) && !"0123456789".includes(v.pin) && !"9876543210".includes(v.pin),
    { path: ["pin"], message: "Too easy to guess" });

export const roleSchema = z.object({
  name: text(60).min(2, "Enter a name"),
  description: optionalText(200),
});

// ---------------------------------------------------------------------------
// Payments (direct UPI)
// ---------------------------------------------------------------------------
export const paymentSettingsSchema = z.object({
  upiEnabled: z.boolean(),
  upiVpa: z.preprocess(blankIfMissing, z.string().trim().toLowerCase().max(130)),
  upiPayeeName: z.preprocess(blankIfMissing, z.string().trim().max(50)),
}).superRefine((v, ctx) => {
  if (v.upiVpa !== "" && !VPA_RE.test(v.upiVpa)) ctx.addIssue({ code: "custom", path: ["upiVpa"], message: "Enter a UPI ID like yourcafe@okaxis" });
  if (v.upiPayeeName !== "" && v.upiPayeeName.length < 2) ctx.addIssue({ code: "custom", path: ["upiPayeeName"], message: "At least 2 characters" });
  if (v.upiEnabled && v.upiVpa === "") ctx.addIssue({ code: "custom", path: ["upiVpa"], message: "Enter your UPI ID to turn on UPI payments" });
  if (v.upiEnabled && v.upiPayeeName === "") ctx.addIssue({ code: "custom", path: ["upiPayeeName"], message: "Enter the name customers should see" });
});

// ---------------------------------------------------------------------------
// Day close
// ---------------------------------------------------------------------------
export const dayCloseSchema = z.object({
  openingFloat: z.preprocess(blankIfMissing, z.string().transform((s, ctx) => {
    if (s.trim() === "") return 0;
    const v = parseMajorToMinor(s);
    if (v === null) { ctx.addIssue({ code: "custom", message: "Enter an amount like 500 or 500.50" }); return z.NEVER; }
    return v;
  })),
  countedCash: money,
  notes: optionalText(500),
});

// ---------------------------------------------------------------------------
// WhatsApp (Phase 6)
// ---------------------------------------------------------------------------
const waMessage = z.preprocess(blankIfMissing, z.string().trim().max(MAX_MESSAGE_LENGTH, `Keep it under ${MAX_MESSAGE_LENGTH} characters`));
export const whatsappSettingsSchema = z.object({
  mode: z.enum(WHATSAPP_MODES, "Choose how messages are sent"),
  gatewayProvider: z.preprocess((v) => (v === undefined || v === "" ? "openwa" : v), z.enum(["openwa", "evolution"], "Choose your gateway")),
  gatewayUrl: z.preprocess(blankIfMissing, z.string().trim().max(300)),
  instanceName: z.preprocess(blankIfMissing, z.string().trim().max(64)),
  /** Blank keeps the saved key. */
  apiKey: z.preprocess(blankIfMissing, z.string().trim().max(200)),
  events: z.array(z.enum(WHATSAPP_EVENTS)).max(WHATSAPP_EVENTS.length),
  msg_order_confirmed: waMessage,
  msg_order_ready: waMessage,
  msg_order_cancelled: waMessage,
}).superRefine((v, ctx) => {
  if (v.instanceName !== "" && !INSTANCE_NAME_RE.test(v.instanceName)) {
    ctx.addIssue({ code: "custom", path: ["instanceName"], message: "3–64 letters, numbers, - or _" });
  }
  if (v.apiKey !== "" && v.apiKey.length < 8) ctx.addIssue({ code: "custom", path: ["apiKey"], message: "That key looks too short" });
  if (v.mode === "gateway") {
    if (v.gatewayUrl === "") ctx.addIssue({ code: "custom", path: ["gatewayUrl"], message: "Enter your gateway URL" });
    if (v.instanceName === "") ctx.addIssue({ code: "custom", path: ["instanceName"], message: "Enter an instance name" });
  }
});
export const testMessageSchema = z.object({
  phone: z.string().max(20).transform((v, ctx) => {
    const p = normalisePhone(v);
    if (!p || p === "invalid") { ctx.addIssue({ code: "custom", message: "Enter a 10-digit mobile number" }); return z.NEVER; }
    return p;
  }),
});

// ---------------------------------------------------------------------------
// Offers, coupons and loyalty (Phase 7)
// ---------------------------------------------------------------------------
const optionalTime = z.preprocess(blankIfMissing, z.string().trim().transform((s, ctx) => {
  if (s === "") return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) { ctx.addIssue({ code: "custom", message: "Use HH:MM" }); return z.NEVER; }
  return s;
}));
const optionalDate = z.preprocess(blankIfMissing, z.string().trim().transform((s, ctx) => {
  if (s === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) { ctx.addIssue({ code: "custom", message: "Choose a date" }); return z.NEVER; }
  return s;
}));

export const couponSchema = z.object({
  type: z.enum(["offer", "code"]),
  name: text(80).min(2, "Enter a name customers will see"),
  code: z.preprocess(blankIfMissing, z.string().trim().toUpperCase().max(32)),
  description: optionalText(300),
  kind: z.enum(["percent", "flat"]),
  percent: z.preprocess(blankIfMissing, z.string()),
  amount: z.preprocess(blankIfMissing, z.string()),
  maxDiscount: optionalMoney,
  minOrder: optionalMoney,
  startsOn: optionalDate,
  endsOn: optionalDate,
  days: z.array(z.coerce.number().int().min(0).max(6)).max(7),
  fromTime: optionalTime,
  toTime: optionalTime,
  channels: z.array(z.enum(["qr", "pos"])).min(1, "Choose where it can be used"),
  branchIds: z.array(uuid).max(200),
  usageLimitTotal: optionalInt(1, 1_000_000),
  usageLimitPerCustomer: optionalInt(1, 1000),
  firstOrderOnly: z.boolean(),
  isActive: z.boolean(),
}).transform((v, ctx) => {
  let value = 0;
  if (v.kind === "percent") {
    const r = percentToBps(10000).safeParse(v.percent);
    if (!r.success || r.data <= 0) ctx.addIssue({ code: "custom", path: ["percent"], message: "Enter a percentage between 0.01 and 100" });
    else value = r.data;
  } else {
    const r = parseMajorToMinor(v.amount);
    if (r === null || r <= 0) ctx.addIssue({ code: "custom", path: ["amount"], message: "Enter an amount like 50" });
    else value = r;
  }
  if (v.type === "code" && !/^[A-Z0-9_-]{3,32}$/.test(v.code)) {
    ctx.addIssue({ code: "custom", path: ["code"], message: "3–32 letters, numbers, - or _" });
  }
  if (v.type === "code" && v.code.startsWith("AUTO-")) ctx.addIssue({ code: "custom", path: ["code"], message: "Codes can't start with AUTO-" });
  if ((v.fromTime === null) !== (v.toTime === null)) ctx.addIssue({ code: "custom", path: ["toTime"], message: "Set both times, or neither" });
  if (v.fromTime && v.fromTime === v.toTime) ctx.addIssue({ code: "custom", path: ["toTime"], message: "Start and end can't be the same" });
  if (v.startsOn && v.endsOn && v.endsOn < v.startsOn) ctx.addIssue({ code: "custom", path: ["endsOn"], message: "Ends before it starts" });
  return { ...v, value };
});
export type CouponInput = z.output<typeof couponSchema>;

export const loyaltySettingsSchema = z.object({
  isEnabled: z.boolean(),
  pointsPer100: z.string().trim().transform((s, ctx) => {
    const n = Number(s);
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(s) || n < 0 || n > 100) { ctx.addIssue({ code: "custom", message: "Enter 0 to 100" }); return z.NEVER; }
    return n;
  }),
  pointValue: money.refine((m) => m >= 1 && m <= 10000, "Between ₹0.01 and ₹100"),
  minRedeemPoints: int(0, 100000),
  maxRedeemPct: percentToBps(10000),
});

export const pointsAdjustSchema = z.object({
  points: z.coerce.number().int("Whole number").min(-100000).max(100000).refine((n) => n !== 0, "Can't be zero"),
  note: text(200).min(3, "Give a reason"),
});
export const customerNoteSchema = z.object({ body: text(2000).min(1, "Write a note") });
