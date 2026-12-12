import type { Minor } from "@/domain/money";
import { inTimeWindow, previousWeekday, toMinutes, type LocalNow } from "./clock";

/**
 * Builds the customer-facing menu for one branch at one moment from catalogue
 * rows the server loaded. Pure: no I/O, so it is unit-tested and used both to
 * render the menu and to re-validate a cart at checkout.
 */

export type FoodType = "veg" | "non_veg" | "egg" | "vegan";

export type RawCatalogue = {
  categories: { id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; image_path?: string | null }[];
  products: {
    id: string; category_id: string; name: string; description: string | null; image_path: string | null;
    base_price_minor: number; food_type: FoodType; is_available: boolean; is_featured: boolean;
    tax_setting_id: string | null; kitchen_station_id: string | null; sort_order: number;
  }[];
  variants: { id: string; product_id: string; name: string; price_minor: number; is_default: boolean; sort_order: number }[];
  productAddons: { product_id: string; addon_group_id: string; sort_order: number }[];
  addonGroups: { id: string; name: string; min_select: number; max_select: number }[];
  addons: { id: string; group_id: string; name: string; price_minor: number; food_type: FoodType; sort_order: number }[];
  overrides: { product_id: string; price_override_minor: number | null; is_listed: boolean; is_available: boolean }[];
  availability: {
    product_id: string | null; category_id: string | null; weekdays: number[];
    start_time: string | null; end_time: string | null; start_date: string | null; end_date: string | null;
  }[];
  taxes: { id: string; rate_bps: number; is_default: boolean }[];
  hours: { weekday: number; opens_at: string | null; closes_at: string | null; is_closed: boolean }[];
};

export type MenuAddon = { id: string; name: string; price: Minor; foodType: FoodType };
export type MenuAddonGroup = { id: string; name: string; min: number; max: number; addons: MenuAddon[] };
export type MenuVariant = { id: string; name: string; price: Minor; isDefault: boolean };
export type Unavailable = "sold_out" | "not_now";

export type MenuProduct = {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  imagePath: string | null;
  foodType: FoodType;
  featured: boolean;
  price: Minor;                 // price without a size, or the lowest size price
  variants: MenuVariant[];
  addonGroups: MenuAddonGroup[];
  taxRateBps: number;
  kitchenStationId: string | null;
  unavailable: Unavailable | null;
};

export type MenuCategory = { id: string; name: string; description: string | null; imagePath: string | null; products: MenuProduct[] };

export type Menu = { open: boolean; categories: MenuCategory[]; products: Map<string, MenuProduct> };

type Window = RawCatalogue["availability"][number];

export function windowMatches(w: Window, now: LocalNow): boolean {
  if (!w.weekdays.includes(now.weekday)) return false;
  if (w.start_date && now.date < w.start_date) return false;
  if (w.end_date && now.date > w.end_date) return false;
  const start = toMinutes(w.start_time);
  const end = toMinutes(w.end_time);
  if (start === null || end === null) return true;
  return inTimeWindow(now.minutes, start, end);
}

/**
 * Open when no hours are configured. Otherwise open if a slot today covers
 * now, or yesterday's slot runs past midnight into now.
 */
export function isOpen(hours: RawCatalogue["hours"], now: LocalNow): boolean {
  if (hours.length === 0) return true;
  const yesterday = previousWeekday(now.weekday);
  return hours.some((h) => {
    if (h.is_closed) return false;
    const open = toMinutes(h.opens_at);
    const close = toMinutes(h.closes_at);
    if (open === null || close === null) return false;
    if (h.weekday === now.weekday) {
      return open < close ? now.minutes >= open && now.minutes < close : now.minutes >= open;
    }
    return h.weekday === yesterday && close <= open && now.minutes < close;
  });
}

export function buildMenu(raw: RawCatalogue, now: LocalNow): Menu {
  const byOrder = <T extends { sort_order: number; name: string }>(a: T, b: T) => a.sort_order - b.sort_order || a.name.localeCompare(b.name);

  const override = new Map(raw.overrides.map((o) => [o.product_id, o]));
  const defaultTax = raw.taxes.find((t) => t.is_default)?.rate_bps ?? 0;
  const taxRate = new Map(raw.taxes.map((t) => [t.id, t.rate_bps]));

  const windowsFor = (key: "product_id" | "category_id", id: string) => raw.availability.filter((w) => w[key] === id);
  const allowedNow = (windows: Window[]) => windows.length === 0 || windows.some((w) => windowMatches(w, now));

  const groups = new Map(raw.addonGroups.map((g) => [g.id, g]));
  const addonsByGroup = new Map<string, MenuAddon[]>();
  for (const a of [...raw.addons].sort(byOrder)) {
    const list = addonsByGroup.get(a.group_id) ?? [];
    list.push({ id: a.id, name: a.name, price: a.price_minor, foodType: a.food_type });
    addonsByGroup.set(a.group_id, list);
  }

  const categories = new Map(raw.categories.map((c) => [c.id, c]));
  const products = new Map<string, MenuProduct>();

  for (const p of raw.products) {
    const category = categories.get(p.category_id);
    if (!category) continue;                              // category hidden or archived
    if (category.parent_id && !categories.has(category.parent_id)) continue;
    const o = override.get(p.id);
    if (o && !o.is_listed) continue;                      // not on this branch's menu

    // A branch price replaces the base price; sizes move by the same amount.
    const delta = o?.price_override_minor != null ? o.price_override_minor - p.base_price_minor : 0;
    const variants = raw.variants.filter((v) => v.product_id === p.id).sort(byOrder)
      .map((v) => ({ id: v.id, name: v.name, price: Math.max(0, v.price_minor + delta), isDefault: v.is_default }));

    const addonGroups: MenuAddonGroup[] = raw.productAddons.filter((pa) => pa.product_id === p.id)
      .sort((a, b) => a.sort_order - b.sort_order)
      .flatMap((pa) => {
        const g = groups.get(pa.addon_group_id);
        if (!g) return [];
        const addons = addonsByGroup.get(g.id) ?? [];
        return [{ id: g.id, name: g.name, min: g.min_select, max: Math.min(g.max_select, Math.max(addons.length, 1)), addons }];
      });
    const missingChoices = addonGroups.some((g) => g.addons.length < g.min);

    const soldOut = !p.is_available || (o ? !o.is_available : false) || missingChoices;
    const notNow = !allowedNow(windowsFor("product_id", p.id)) || !allowedNow(windowsFor("category_id", p.category_id))
      || (category.parent_id ? !allowedNow(windowsFor("category_id", category.parent_id)) : false);

    products.set(p.id, {
      id: p.id,
      categoryId: p.category_id,
      name: p.name,
      description: p.description,
      imagePath: p.image_path,
      foodType: p.food_type,
      featured: p.is_featured,
      price: variants.length ? Math.min(...variants.map((v) => v.price)) : Math.max(0, p.base_price_minor + delta),
      variants,
      addonGroups: addonGroups.filter((g) => g.addons.length > 0),
      taxRateBps: p.tax_setting_id ? (taxRate.get(p.tax_setting_id) ?? defaultTax) : defaultTax,
      kitchenStationId: p.kitchen_station_id,
      unavailable: soldOut ? "sold_out" : notNow ? "not_now" : null,
    });
  }

  // Parents first, each followed by its sub-categories; empty ones are dropped.
  const top = raw.categories.filter((c) => !c.parent_id).sort(byOrder);
  const ordered = top.flatMap((c) => [c, ...raw.categories.filter((s) => s.parent_id === c.id).sort(byOrder)]);
  const productOrder = new Map(raw.products.map((p) => [p.id, p]));
  const menuCategories: MenuCategory[] = ordered.map((c) => ({
    id: c.id,
    name: c.parent_id ? `${categories.get(c.parent_id)?.name ?? ""} · ${c.name}` : c.name,
    description: c.description,
    imagePath: c.image_path ?? null,
    products: [...products.values()].filter((p) => p.categoryId === c.id)
      .sort((a, b) => byOrder(productOrder.get(a.id)!, productOrder.get(b.id)!)),
  })).filter((c) => c.products.length > 0);

  return { open: isOpen(raw.hours, now), categories: menuCategories, products };
}
