import type { Minor } from "@/domain/money";

/**
 * Direct UPI ("pay to the business's own UPI ID"). Builds the standard UPI
 * deep link understood by GPay, PhonePe, Paytm, BHIM and bank apps. No
 * payment provider is involved, so nothing here can confirm that a payment
 * happened: staff confirm it after checking their UPI app or bank SMS.
 */

export const VPA_RE = /^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,64}$/;

export function isValidVpa(vpa: string): boolean {
  return VPA_RE.test(vpa);
}

/** 32625 → "326.25" (UPI amounts are rupees with two decimals). */
export function upiAmount(minor: Minor): string {
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new RangeError("amount must be a positive number of paise");
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
}

/** Keeps payee names and notes to characters every UPI app accepts. */
function clean(text: string, max: number): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 .#-]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function buildUpiUri(p: { vpa: string; payeeName: string; amountMinor: Minor; note: string }): string {
  if (!isValidVpa(p.vpa)) throw new RangeError("invalid UPI ID");
  const params = [
    ["pa", p.vpa.toLowerCase()],
    ["pn", clean(p.payeeName, 50) || "Merchant"],
    ["am", upiAmount(p.amountMinor)],
    ["cu", "INR"],
    ["tn", clean(p.note, 50)],
  ].filter(([, v]) => v !== "");
  return `upi://pay?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}

/** UPI transaction reference (UTR / RRN) as typed by a customer: letters and digits only. */
export const UPI_REFERENCE_RE = /^[A-Za-z0-9]{6,35}$/;
