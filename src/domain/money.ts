/**
 * Money is always an integer count of minor units (paise for INR). Rates are
 * integer basis points (1% = 100 bps). No floating point is used for amounts.
 */
export type Minor = number;

export function assertMinor(value: number, label = "amount"): asserts value is Minor {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} must be an integer number of minor units`);
}

/**
 * value * bps / 10000, rounded half-up (away from zero for positive values),
 * using integer arithmetic.
 */
export function applyBps(value: Minor, bps: number): Minor {
  assertMinor(value);
  if (!Number.isInteger(bps) || bps < 0) throw new RangeError("bps must be a non-negative integer");
  const product = BigInt(value) * BigInt(bps);
  const q = product / 10000n;
  const r = product % 10000n;
  return Number(r * 2n >= 10000n ? q + 1n : q);
}

/** Portion of a tax-inclusive amount that is tax: gross * rate / (10000 + rate), half-up. */
export function inclusiveTaxPortion(gross: Minor, bps: number): Minor {
  assertMinor(gross);
  if (bps === 0) return 0;
  const num = BigInt(gross) * BigInt(bps);
  const den = BigInt(10000 + bps);
  const q = num / den;
  return Number((num % den) * 2n >= den ? q + 1n : q);
}

/** Distribute `total` across `weights` proportionally; remainders go to the largest weights first. Sum is exact. */
export function allocate(total: Minor, weights: Minor[]): Minor[] {
  assertMinor(total);
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const raw = weights.map((w) => Math.floor((total * w) / sum));
  let remainder = total - raw.reduce((a, b) => a + b, 0);
  const order = weights.map((w, i) => [w, i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; remainder > 0; k = (k + 1) % order.length, remainder--) raw[order[k][1]] += 1;
  return raw;
}

export function formatMoney(minor: Minor, currency = "INR", locale = "en-IN"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2 }).format(minor / 100);
}

/** Parse a user-entered major-unit string ("149.50") to minor units without float error. */
export function parseMajorToMinor(input: string): Minor | null {
  const m = /^\s*(\d{1,12})(?:\.(\d{1,2}))?\s*$/.exec(input);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}
