import type { Minor } from "@/domain/money";

export type TenderMethod = "cash" | "upi" | "card";
export type TenderLine = { method: TenderMethod; amountMinor: Minor };

/**
 * Checks a split payment at the counter. The amounts recorded must add up to
 * the bill exactly; extra cash handed over is change, not a payment.
 */
export function checkTender(total: Minor, lines: TenderLine[]): { ok: true } | { ok: false; message: string } {
  if (lines.length === 0) return { ok: false, message: "Add a payment." };
  if (lines.length > 4) return { ok: false, message: "Split across at most 4 payments." };
  if (lines.some((l) => !Number.isSafeInteger(l.amountMinor) || l.amountMinor <= 0)) return { ok: false, message: "Each payment must be more than zero." };
  const sum = lines.reduce((s, l) => s + l.amountMinor, 0);
  if (sum < total) return { ok: false, message: "The payments don't cover the bill yet." };
  if (sum > total) return { ok: false, message: "The payments add up to more than the bill." };
  return { ok: true };
}

/** Amount still to collect after the lines entered so far (never negative). */
export function remaining(total: Minor, lines: TenderLine[]): Minor {
  return Math.max(0, total - lines.reduce((s, l) => s + (Number.isSafeInteger(l.amountMinor) ? l.amountMinor : 0), 0));
}

/** Change to hand back for cash: what the customer gave minus the cash part of the bill. Null if they gave too little. */
export function cashChange(cashDue: Minor, handedOver: Minor): Minor | null {
  if (!Number.isSafeInteger(handedOver) || handedOver < cashDue) return null;
  return handedOver - cashDue;
}
