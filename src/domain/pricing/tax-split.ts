import type { Minor } from "@/domain/money";

export type TaxComponent = { name: string; rate_bps: number };
export type TaxLine = { label: string; amount: Minor };

const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;

/**
 * Splits the tax collected at one rate into its components for the receipt
 * (e.g. GST 5% → CGST 2.5% + SGST 2.5%). The parts always add up to the
 * amount collected: the last component takes any rounding paisa.
 */
export function splitTax(amount: Minor, rateBps: number, components: TaxComponent[]): TaxLine[] {
  const total = components.reduce((s, c) => s + c.rate_bps, 0);
  if (components.length === 0 || total <= 0) return [{ label: `Tax @ ${pct(rateBps)}`, amount }];
  let given = 0;
  return components.map((c, i) => {
    const part = i === components.length - 1 ? amount - given : Math.floor((amount * c.rate_bps) / total);
    given += part;
    return { label: `${c.name} @ ${pct(c.rate_bps)}`, amount: part };
  });
}
