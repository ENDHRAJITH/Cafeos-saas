import { describe, expect, it } from "vitest";
import {
  availabilitySchema, branchSettingsSchema, bulkTablesSchema, categorySchema, parseHours, percentToBps, pinSchema,
  productSchema, staffInviteSchema, tableSchema,
} from "@/lib/validation/management";
import { hashPin, verifyPin } from "@/lib/crypto/pin";
import { sniffImage } from "@/lib/media";
import { describeDbError } from "@/lib/tenant-action";

describe("percentToBps", () => {
  const p = percentToBps(10000);
  it("converts percentages to basis points exactly", () => {
    expect(p.parse("5")).toBe(500);
    expect(p.parse("2.5")).toBe(250);
    expect(p.parse("12.25")).toBe(1225);
    expect(p.parse("0")).toBe(0);
  });
  it("rejects bad input and values above the cap", () => {
    expect(p.safeParse("5.555").success).toBe(false);
    expect(p.safeParse("-1").success).toBe(false);
    expect(p.safeParse("abc").success).toBe(false);
    expect(percentToBps(3000).safeParse("30.01").success).toBe(false);
  });
});

describe("product schema", () => {
  const base = {
    name: " Masala Chai ", description: "", categoryId: "3f1d2c1e-8a3b-4c5d-9e6f-0a1b2c3d4e5f", basePrice: "49.5", foodType: "veg",
    sku: "", allergens: "Dairy, dairy , ", tags: "", prepTimeMinutes: "", taxSettingId: "", kitchenStationId: "", sortOrder: "0",
    isAvailable: true, isFeatured: false, isSeasonal: false,
  };
  it("parses money to paise, trims, dedupes tags and nulls blanks", () => {
    const v = productSchema.parse(base);
    expect(v.name).toBe("Masala Chai");
    expect(v.basePrice).toBe(4950);
    expect(v.allergens).toEqual(["dairy"]);
    expect(v.sku).toBeNull();
    expect(v.taxSettingId).toBeNull();
    expect(v.prepTimeMinutes).toBeNull();
  });
  it("rejects a negative or malformed price and an unknown food type", () => {
    expect(productSchema.safeParse({ ...base, basePrice: "-5" }).success).toBe(false);
    expect(productSchema.safeParse({ ...base, basePrice: "12.345" }).success).toBe(false);
    expect(productSchema.safeParse({ ...base, foodType: "meat" }).success).toBe(false);
  });
});

describe("other schemas", () => {
  it("category parent must be a uuid or empty", () => {
    expect(categorySchema.parse({ name: "Coffee", description: "", parentId: "", sortOrder: "1", isActive: true }).parentId).toBeNull();
    expect(categorySchema.safeParse({ name: "Coffee", description: "", parentId: "x", sortOrder: "1", isActive: true }).success).toBe(false);
  });
  it("branch settings: empty ready mode means business default", () => {
    const v = branchSettingsSchema.parse({
      acceptsQrOrders: true, acceptsTakeaway: true, acceptsDelivery: false, kitchenAutoAccept: false, cashOrdersRequireStaff: true,
      serviceChargePercent: "10", deliveryCharge: "40", orderReadyMode: "",
    });
    expect(v.orderReadyMode).toBeNull();
    expect(v.serviceChargePercent).toBe(1000);
    expect(v.deliveryCharge).toBe(4000);
  });
  it("table labels are restricted", () => {
    const ok = { branchId: "3f1d2c1e-8a3b-4c5d-9e6f-0a1b2c3d4e5f", label: "T 05", capacity: "4", area: "", isActive: true };
    expect(tableSchema.safeParse(ok).success).toBe(true);
    expect(tableSchema.safeParse({ ...ok, label: "<script>" }).success).toBe(false);
  });
  it("bulk tables are capped at 100", () => {
    const b = { branchId: "3f1d2c1e-8a3b-4c5d-9e6f-0a1b2c3d4e5f", prefix: "T", from: "1", to: "100", capacity: "4", area: "" };
    expect(bulkTablesSchema.safeParse(b).success).toBe(true);
    expect(bulkTablesSchema.safeParse({ ...b, to: "101" }).success).toBe(false);
    expect(bulkTablesSchema.safeParse({ ...b, from: "5", to: "4" }).success).toBe(false);
  });
  it("availability windows need both times and ordered dates", () => {
    const w = { weekdays: ["1", "2"], startTime: "07:00", endTime: "11:00", startDate: "", endDate: "", branchId: "" };
    expect(availabilitySchema.parse(w).weekdays).toEqual([1, 2]);
    expect(availabilitySchema.safeParse({ ...w, endTime: "" }).success).toBe(false);
    expect(availabilitySchema.safeParse({ ...w, startDate: "2026-12-10", endDate: "2026-12-01" }).success).toBe(false);
    expect(availabilitySchema.safeParse({ ...w, weekdays: [] }).success).toBe(false);
  });
  it("staff invite needs branches unless all branches", () => {
    const i = { email: "A@B.co ", displayName: "Asha", roleId: "3f1d2c1e-8a3b-4c5d-9e6f-0a1b2c3d4e5f", allBranches: false, branchIds: [], employeeCode: "" };
    expect(staffInviteSchema.safeParse(i).success).toBe(false);
    expect(staffInviteSchema.parse({ ...i, allBranches: true }).email).toBe("a@b.co");
  });
});

describe("POS PIN", () => {
  it("rejects guessable PINs and mismatches", () => {
    expect(pinSchema.safeParse({ pin: "1111", confirm: "1111" }).success).toBe(false);
    expect(pinSchema.safeParse({ pin: "1234", confirm: "1234" }).success).toBe(false);
    expect(pinSchema.safeParse({ pin: "9876", confirm: "9876" }).success).toBe(false);
    expect(pinSchema.safeParse({ pin: "4821", confirm: "4822" }).success).toBe(false);
    expect(pinSchema.safeParse({ pin: "48a1", confirm: "48a1" }).success).toBe(false);
    expect(pinSchema.safeParse({ pin: "4821", confirm: "4821" }).success).toBe(true);
  });
  it("hashes with a random salt in the format the database accepts, and verifies", async () => {
    const a = await hashPin("4821");
    const b = await hashPin("4821");
    expect(a).not.toBe(b);
    expect(a).toMatch(/^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(await verifyPin("4821", a)).toBe(true);
    expect(await verifyPin("4822", a)).toBe(false);
    expect(await verifyPin("4821", "garbage")).toBe(false);
  });
});

describe("opening hours", () => {
  const fd = (entries: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(entries)) f.append(k, v); return f; };
  it("closed days and past-midnight closing", () => {
    const r = parseHours(fd({ day_1_open: "on", day_1_from: "18:00", day_1_to: "02:00" }));
    expect(r.ok && r.hours.find((h) => h.weekday === 1)).toEqual({ weekday: 1, opens_at: "18:00", closes_at: "02:00" });
    expect(r.ok && r.hours.filter((h) => h.is_closed)).toHaveLength(6);
  });
  it("flags missing or equal times", () => {
    const r = parseHours(fd({ day_2_open: "on", day_2_from: "09:00", day_2_to: "09:00", day_3_open: "on", day_3_from: "", day_3_to: "10:00" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["day_2", "day_3"]);
  });
});

describe("image sniffing", () => {
  it("detects by magic bytes, not by name", () => {
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.ext).toBe("jpg");
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.ext).toBe("png");
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))?.ext).toBe("webp");
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("GIF89a"))).toBeNull();
  });
});

describe("database error messages", () => {
  it("explains plan limits and never echoes SQL", () => {
    expect(describeDbError({ code: "PL001", message: "plan_limit:tables (limit 10)" })).toMatch(/limit for tables/);
    const msg = describeDbError({ code: "XX000", message: "relation \"secret_table\" does not exist" });
    expect(msg).not.toMatch(/secret_table/);
    expect(describeDbError({ code: "23505", message: "dup" }, "Taken.")).toBe("Taken.");
  });
});

describe("forms that omit optional fields", () => {
  it("branch quick-add posts only name, code and city", async () => {
    const { branchSchema } = await import("@/lib/validation/management");
    const v = branchSchema.parse({ name: "Indiranagar", code: "ind", city: "", isActive: true });
    expect(v).toMatchObject({ code: "IND", phone: null, address: null, timezone: null, city: null });
  });
});
