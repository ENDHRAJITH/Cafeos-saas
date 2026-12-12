import { describe, expect, it } from "vitest";
import { inTimeWindow, localNow } from "@/domain/ordering/clock";
import { buildMenu, isOpen, type RawCatalogue } from "@/domain/ordering/menu";
import { priceCart } from "@/domain/ordering/cart";

const C1 = "11111111-1111-4111-8111-000000000001";
const P_TEA = "22222222-2222-4222-8222-000000000001";
const P_COFFEE = "22222222-2222-4222-8222-000000000002";
const P_BREAKFAST = "22222222-2222-4222-8222-000000000003";
const V_REG = "33333333-3333-4333-8333-000000000001";
const V_LARGE = "33333333-3333-4333-8333-000000000002";
const G_MILK = "44444444-4444-4444-8444-000000000001";
const A_OAT = "55555555-5555-4555-8555-000000000001";
const A_SOY = "55555555-5555-4555-8555-000000000002";
const TAX5 = "66666666-6666-4666-8666-000000000001";

function catalogue(over: Partial<RawCatalogue> = {}): RawCatalogue {
  return {
    categories: [{ id: C1, parent_id: null, name: "Drinks", description: null, sort_order: 0 }],
    products: [
      { id: P_TEA, category_id: C1, name: "Masala Chai", description: null, image_path: null, base_price_minor: 4000, food_type: "veg",
        is_available: true, is_featured: false, tax_setting_id: null, kitchen_station_id: null, sort_order: 1 },
      { id: P_COFFEE, category_id: C1, name: "Latte", description: null, image_path: null, base_price_minor: 15000, food_type: "veg",
        is_available: true, is_featured: true, tax_setting_id: TAX5, kitchen_station_id: null, sort_order: 0 },
      { id: P_BREAKFAST, category_id: C1, name: "Breakfast Bowl", description: null, image_path: null, base_price_minor: 20000, food_type: "veg",
        is_available: true, is_featured: false, tax_setting_id: null, kitchen_station_id: null, sort_order: 2 },
    ],
    variants: [
      { id: V_REG, product_id: P_COFFEE, name: "Regular", price_minor: 15000, is_default: true, sort_order: 0 },
      { id: V_LARGE, product_id: P_COFFEE, name: "Large", price_minor: 18000, is_default: false, sort_order: 1 },
    ],
    productAddons: [{ product_id: P_COFFEE, addon_group_id: G_MILK, sort_order: 0 }],
    addonGroups: [{ id: G_MILK, name: "Milk", min_select: 0, max_select: 1 }],
    addons: [
      { id: A_OAT, group_id: G_MILK, name: "Oat milk", price_minor: 4000, food_type: "vegan", sort_order: 0 },
      { id: A_SOY, group_id: G_MILK, name: "Soy milk", price_minor: 3000, food_type: "vegan", sort_order: 1 },
    ],
    overrides: [],
    availability: [{ product_id: P_BREAKFAST, category_id: null, weekdays: [0, 1, 2, 3, 4, 5, 6], start_time: "07:00:00",
      end_time: "11:30:00", start_date: null, end_date: null }],
    taxes: [{ id: TAX5, rate_bps: 500, is_default: false }, { id: "x", rate_bps: 1800, is_default: true }],
    hours: [],
    ...over,
  };
}

// Wednesday 2026-12-09, 09:00 and 15:00 in Asia/Kolkata (UTC+5:30)
const MORNING = localNow(new Date("2026-12-09T03:30:00Z"), "Asia/Kolkata");
const AFTERNOON = localNow(new Date("2026-12-09T09:30:00Z"), "Asia/Kolkata");

describe("clock", () => {
  it("converts to the branch's local time", () => {
    expect(MORNING).toEqual({ weekday: 3, date: "2026-12-09", minutes: 9 * 60 });
    expect(localNow(new Date("2026-12-09T20:00:00Z"), "Asia/Kolkata")).toMatchObject({ weekday: 4, date: "2026-12-10", minutes: 90 });
  });
  it("handles windows that pass midnight", () => {
    expect(inTimeWindow(23 * 60, 22 * 60, 2 * 60)).toBe(true);
    expect(inTimeWindow(60, 22 * 60, 2 * 60)).toBe(true);
    expect(inTimeWindow(3 * 60, 22 * 60, 2 * 60)).toBe(false);
  });
});

describe("business hours", () => {
  const wed = (opens: string, closes: string, weekday = 3) => ({ weekday, opens_at: opens, closes_at: closes, is_closed: false });
  it("is open when no hours are set", () => expect(isOpen([], AFTERNOON)).toBe(true));
  it("respects today's slot", () => {
    expect(isOpen([wed("08:00", "12:00")], MORNING)).toBe(true);
    expect(isOpen([wed("08:00", "12:00")], AFTERNOON)).toBe(false);
  });
  it("closed days are closed", () => expect(isOpen([{ weekday: 3, opens_at: null, closes_at: null, is_closed: true }], MORNING)).toBe(false));
  it("yesterday's late slot covers early morning", () => {
    const earlyThu = localNow(new Date("2026-12-09T20:00:00Z"), "Asia/Kolkata"); // Thu 01:30
    expect(isOpen([wed("18:00", "02:00")], earlyThu)).toBe(true);
    expect(isOpen([wed("18:00", "01:00")], earlyThu)).toBe(false);
  });
});

describe("buildMenu", () => {
  it("orders products, applies tax rates and availability windows", () => {
    const m = buildMenu(catalogue(), AFTERNOON);
    expect(m.categories[0].products.map((p) => p.name)).toEqual(["Latte", "Masala Chai", "Breakfast Bowl"]);
    expect(m.products.get(P_COFFEE)!.taxRateBps).toBe(500);
    expect(m.products.get(P_TEA)!.taxRateBps).toBe(1800);
    expect(m.products.get(P_BREAKFAST)!.unavailable).toBe("not_now");
    expect(buildMenu(catalogue(), MORNING).products.get(P_BREAKFAST)!.unavailable).toBeNull();
  });
  it("applies branch overrides: hidden, sold out, and price shifts sizes", () => {
    const m = buildMenu(catalogue({ overrides: [
      { product_id: P_TEA, price_override_minor: null, is_listed: false, is_available: true },
      { product_id: P_COFFEE, price_override_minor: 17000, is_listed: true, is_available: true },
      { product_id: P_BREAKFAST, price_override_minor: null, is_listed: true, is_available: false },
    ] }), MORNING);
    expect(m.products.has(P_TEA)).toBe(false);
    expect(m.products.get(P_COFFEE)!.variants.map((v) => v.price)).toEqual([17000, 20000]);
    expect(m.products.get(P_COFFEE)!.price).toBe(17000);
    expect(m.products.get(P_BREAKFAST)!.unavailable).toBe("sold_out");
  });
  it("drops products of hidden categories and marks required-but-empty choices sold out", () => {
    const m = buildMenu(catalogue({ categories: [] }), MORNING);
    expect(m.categories).toHaveLength(0);
    const m2 = buildMenu(catalogue({ addonGroups: [{ id: G_MILK, name: "Milk", min_select: 1, max_select: 1 }], addons: [] }), MORNING);
    expect(m2.products.get(P_COFFEE)!.unavailable).toBe("sold_out");
  });
});

describe("priceCart", () => {
  const menu = buildMenu(catalogue(), MORNING);
  const settings = { pricesIncludeTax: false, serviceChargeBps: 0 };

  it("prices from the menu, never from the browser", () => {
    const r = priceCart(menu.products, [
      { productId: P_COFFEE, variantId: V_LARGE, addonIds: [A_OAT], quantity: 2 },
      { productId: P_TEA, variantId: null, addonIds: [], quantity: 1, notes: " less sugar " },
    ], settings);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.lines[0]).toMatchObject({ productName: "Latte", variantName: "Large", unitPrice: 18000, taxRateBps: 500 });
    expect(r.lines[1].notes).toBe("less sugar");
    // (18000 + 4000) * 2 = 44000 @5% = 2200 ; 4000 @18% = 720
    expect(r.pricing).toMatchObject({ subtotal: 48000, tax: 2920, total: 50920 });
  });

  it("rejects missing sizes, foreign extras, too many choices, bad quantities and unavailable items", () => {
    const check = (line: Parameters<typeof priceCart>[1][number]) => {
      const r = priceCart(menu.products, [line], settings);
      return r.ok ? null : r.problems[0].message;
    };
    expect(check({ productId: P_COFFEE, variantId: null, addonIds: [], quantity: 1 })).toMatch(/size/);
    expect(check({ productId: P_TEA, variantId: V_REG, addonIds: [], quantity: 1 })).toMatch(/no sizes/);
    expect(check({ productId: P_TEA, variantId: null, addonIds: [A_OAT], quantity: 1 })).toMatch(/no longer available/);
    expect(check({ productId: P_COFFEE, variantId: V_REG, addonIds: [A_OAT, A_SOY], quantity: 1 })).toMatch(/only one/);
    expect(check({ productId: P_COFFEE, variantId: V_REG, addonIds: [A_OAT, A_OAT], quantity: 1 })).toMatch(/twice/);
    expect(check({ productId: P_TEA, variantId: null, addonIds: [], quantity: 0 })).toMatch(/quantity/);
    expect(check({ productId: P_TEA, variantId: null, addonIds: [], quantity: 1.5 })).toMatch(/quantity/);
    expect(check({ productId: "99999999-9999-4999-8999-999999999999", variantId: null, addonIds: [], quantity: 1 })).toMatch(/no longer on the menu/);
    const afternoon = buildMenu(catalogue(), AFTERNOON);
    const r = priceCart(afternoon.products, [{ productId: P_BREAKFAST, variantId: null, addonIds: [], quantity: 1 }], settings);
    expect(r.ok ? null : r.problems[0].message).toMatch(/isn't available right now/);
    expect(priceCart(menu.products, [], settings).ok).toBe(false);
  });

  it("applies service charge and inclusive tax from branch settings", () => {
    const r = priceCart(menu.products, [{ productId: P_TEA, variantId: null, addonIds: [], quantity: 1 }],
      { pricesIncludeTax: true, serviceChargeBps: 1000 });
    expect(r.ok && r.pricing).toMatchObject({ subtotal: 4000, tax: 610, serviceCharge: 400, total: 4400, taxInclusive: true });
  });
});

describe("checkout validation", async () => {
  const { normalisePhone, checkoutSchema } = await import("@/lib/validation/ordering");
  it("normalises Indian mobile numbers and rejects junk", () => {
    expect(normalisePhone("98765 43210")).toBe("+919876543210");
    expect(normalisePhone("098765-43210")).toBe("+919876543210");
    expect(normalisePhone("919876543210")).toBe("+919876543210");
    expect(normalisePhone("+447911123456")).toBe("+447911123456");
    expect(normalisePhone("")).toBeNull();
    expect(normalisePhone("12345")).toBe("invalid");
  });
  it("requires a phone number when a WhatsApp box is ticked and a strong checkout key", () => {
    const base = { idempotencyKey: "0f8fad5b-d9cb-469f-a165-70867728950e", expectedTotal: 4000,
      lines: [{ productId: P_TEA, variantId: null, addonIds: [], quantity: 1 }], customerName: "Ravi", customerPhone: "",
      notes: "", updatesConsent: false, offersConsent: false };
    expect(checkoutSchema.safeParse(base).success).toBe(true);
    expect(checkoutSchema.safeParse({ ...base, updatesConsent: true }).success).toBe(false);
    expect(checkoutSchema.safeParse({ ...base, idempotencyKey: "short" }).success).toBe(false);
    expect(checkoutSchema.safeParse({ ...base, customerName: "  " }).success).toBe(false);
  });
});
