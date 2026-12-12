/**
 * Wall-clock helpers for a branch's time zone. Availability windows and
 * business hours are stored as local times, so "now" must be converted to the
 * branch's zone before comparing.
 */
export type LocalNow = {
  weekday: number;   // 0 = Sunday … 6 = Saturday (matches the database)
  date: string;      // YYYY-MM-DD
  minutes: number;   // minutes since local midnight
};

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localNow(now: Date, timeZone: string): LocalNow {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now);
  } catch {
    return localNow(now, "Asia/Kolkata");
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    weekday: WEEKDAY[get("weekday")] ?? 0,
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

/** "07:30" or "07:30:00" → 450. Returns null for null/invalid. */
export function toMinutes(t: string | null | undefined): number | null {
  if (!t) return null;
  const m = /^(\d{2}):(\d{2})/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Is `minutes` inside [start, end)? A window whose end is not after its start
 * runs past midnight (22:00–02:00). Equal start and end means the whole day.
 */
export function inTimeWindow(minutes: number, start: number, end: number): boolean {
  if (start === end) return true;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

export function previousWeekday(weekday: number): number {
  return (weekday + 6) % 7;
}
