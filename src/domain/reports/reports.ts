/** Report date ranges, labels and CSV building. Pure functions (unit tested). */

export const RANGE_PRESETS = {
  today: "Today",
  yesterday: "Yesterday",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  month: "This month",
  last_month: "Last month",
} as const;
export type RangePreset = keyof typeof RANGE_PRESETS;
/** `rejected` says why a requested custom range was ignored (the default range is used instead). */
export type DateRange = { from: string; to: string; preset: RangePreset | "custom"; rejected?: "too_long" | "invalid" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !ISO.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Today's date (YYYY-MM-DD) in a time zone. */
export function localToday(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function presetRange(preset: RangePreset, today: string): { from: string; to: string } {
  switch (preset) {
    case "today": return { from: today, to: today };
    case "yesterday": { const y = addDays(today, -1); return { from: y, to: y }; }
    case "7d": return { from: addDays(today, -6), to: today };
    case "30d": return { from: addDays(today, -29), to: today };
    case "month": return { from: `${today.slice(0, 8)}01`, to: today };
    case "last_month": {
      const firstThis = `${today.slice(0, 8)}01`;
      const lastPrev = addDays(firstThis, -1);
      return { from: `${lastPrev.slice(0, 8)}01`, to: lastPrev };
    }
  }
}

/** Reads ?preset= or ?from=&to= (custom). Invalid input falls back to the last 7 days; at most 366 days. */
export function parseRange(sp: { preset?: unknown; from?: unknown; to?: unknown }, today: string): DateRange {
  if (isIsoDate(sp.from) && isIsoDate(sp.to) && sp.from <= sp.to) {
    const days = (Date.parse(sp.to) - Date.parse(sp.from)) / 86_400_000;
    if (days <= 366) return { from: sp.from, to: sp.to, preset: "custom" };
  }
  const asked = sp.from !== undefined || sp.to !== undefined;
  const rejected = !asked ? undefined
    : isIsoDate(sp.from) && isIsoDate(sp.to) && sp.from <= sp.to ? "too_long" as const : "invalid" as const;
  const preset = typeof sp.preset === "string" && Object.prototype.hasOwnProperty.call(RANGE_PRESETS, sp.preset) ? (sp.preset as RangePreset) : "7d";
  return { ...presetRange(preset, today), preset, ...(rejected && { rejected }) };
}

export function daysInRange(r: { from: string; to: string }): number {
  return Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1;
}

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function hourLabel(h: number): string {
  const suffix = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${suffix}`;
}

export const SOURCE_LABEL: Record<string, string> = { qr: "QR orders", pos: "Counter (POS)", online: "Online", api: "API" };
export const ORDER_TYPE_LABEL: Record<string, string> = { dine_in: "Dine-in", takeaway: "Takeaway", delivery: "Delivery", counter: "Counter" };
export const PAYMENT_LABEL: Record<string, string> = {
  cash: "Cash", upi: "UPI", card: "Card", netbanking: "Net banking", wallet: "Wallet", manual: "Manual", other: "Other",
};

/** Percentage of b that a is, 1 decimal ("—" when b is 0). */
export function pct(a: number, b: number): string {
  if (!b) return "—";
  return `${((a / b) * 100).toFixed(1)}%`;
}

/**
 * One CSV cell. Quotes when needed and neutralises spreadsheet formulas
 * (a cell starting with = + - @ tab or CR is prefixed with ').
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "number" ? String(v) : String(v);
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Paise → rupees with 2 decimals, as a plain number string for spreadsheets. */
export function rupees(minor: number): string {
  return (minor / 100).toFixed(2);
}
