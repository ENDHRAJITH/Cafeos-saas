import { priceOrder, type CatalogueLine, type PricingResult } from "@/domain/pricing/calculate";
import type { Minor } from "@/domain/money";
import type { MenuProduct } from "./menu";

/**
 * A cart line as the browser sends it: identifiers and quantities only.
 * Names, prices and tax rates always come from the menu built on the server.
 */
export type CartLineInput = {
  productId: string;
  variantId: string | null;
  addonIds: string[];
  quantity: number;
  notes?: string | null;
};

export const MAX_LINES = 50;
export const MAX_QTY = 50;
export const MAX_LINE_NOTE = 200;

export type CartProblem = { line: number; productId: string; message: string };

export type PricedCart =
  | { ok: true; lines: (CatalogueLine & { kitchenStationId: string | null })[]; pricing: PricingResult }
  | { ok: false; problems: CartProblem[] };

export type CartSettings = { pricesIncludeTax: boolean; serviceChargeBps: number };

export function lineProblem(product: MenuProduct | undefined, l: CartLineInput): string | null {
  if (!product) return "This item is no longer on the menu.";
  if (product.unavailable === "sold_out") return `${product.name} is sold out.`;
  if (product.unavailable === "not_now") return `${product.name} isn't available right now.`;
  if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > MAX_QTY) return `Choose a quantity from 1 to ${MAX_QTY}.`;
  if ((l.notes ?? "").length > MAX_LINE_NOTE) return `Keep notes under ${MAX_LINE_NOTE} characters.`;

  if (product.variants.length > 0) {
    if (!l.variantId || !product.variants.some((v) => v.id === l.variantId)) return `Choose a size for ${product.name}.`;
  } else if (l.variantId) {
    return `${product.name} has no sizes.`;
  }

  if (new Set(l.addonIds).size !== l.addonIds.length) return "An extra was chosen twice.";
  const groupOf = new Map(product.addonGroups.flatMap((g) => g.addons.map((a) => [a.id, g.id] as const)));
  if (l.addonIds.some((id) => !groupOf.has(id))) return `An extra for ${product.name} is no longer available.`;
  for (const g of product.addonGroups) {
    const n = l.addonIds.filter((id) => groupOf.get(id) === g.id).length;
    if (n < g.min) return g.min === 1 ? `Choose ${g.name.toLowerCase()} for ${product.name}.` : `Choose at least ${g.min} for “${g.name}”.`;
    if (n > g.max) return g.max === 1 ? `Choose only one for “${g.name}”.` : `Choose up to ${g.max} for “${g.name}”.`;
  }
  return null;
}

/** Validates every line against the menu, then prices the whole order. */
/** Discounts already decided (coupon amount from the server quote, points value). */
export type CartPromotions = { couponDiscount?: Minor; loyaltyDiscount?: Minor };

export function priceCart(products: Map<string, MenuProduct>, cart: CartLineInput[], settings: CartSettings, promo: CartPromotions = {}): PricedCart {
  if (cart.length === 0) return { ok: false, problems: [{ line: -1, productId: "", message: "Your cart is empty." }] };
  if (cart.length > MAX_LINES) return { ok: false, problems: [{ line: -1, productId: "", message: `An order can have up to ${MAX_LINES} lines.` }] };

  const problems: CartProblem[] = [];
  const lines: (CatalogueLine & { kitchenStationId: string | null })[] = [];
  cart.forEach((l, i) => {
    const product = products.get(l.productId);
    const problem = lineProblem(product, l);
    if (problem || !product) { problems.push({ line: i, productId: l.productId, message: problem ?? "" }); return; }
    const variant = product.variants.find((v) => v.id === l.variantId) ?? null;
    const addons = product.addonGroups.flatMap((g) => g.addons).filter((a) => l.addonIds.includes(a.id));
    lines.push({
      productId: product.id,
      productName: product.name,
      variantId: variant?.id ?? null,
      variantName: variant?.name ?? null,
      unitPrice: variant?.price ?? product.price,
      taxRateBps: product.taxRateBps,
      quantity: l.quantity,
      addons: addons.map((a) => ({ addonId: a.id, name: a.name, price: a.price, quantity: 1 })),
      notes: l.notes?.trim() || null,
      kitchenStationId: product.kitchenStationId,
    });
  });
  if (problems.length) return { ok: false, problems };

  const pricing = priceOrder({
    lines,
    pricesIncludeTax: settings.pricesIncludeTax,
    serviceChargeBps: settings.serviceChargeBps,
    deliveryCharge: 0,
    coupon: promo.couponDiscount ? { kind: "flat", value: promo.couponDiscount, minOrder: 0 } : null,
    loyaltyDiscount: promo.loyaltyDiscount ?? 0,
    roundToRupee: false,
  });
  return { ok: true, lines, pricing };
}
