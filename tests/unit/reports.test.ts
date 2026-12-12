import { describe, expect, it } from "vitest";
import { csvCell, daysInRange, hourLabel, isIsoDate, localToday, parseRange, pct, presetRange, rupees, toCsv } from "@/domain/reports/reports";

describe("report ranges", () => {
  it("presets", () => {
    expect(presetRange("today", "2026-03-15")).toEqual({ from: "2026-03-15", to: "2026-03-15" });
    expect(presetRange("yesterday", "2026-03-01")).toEqual({ from: "2026-02-28", to: "2026-02-28" });
    expect(presetRange("7d", "2026-03-15")).toEqual({ from: "2026-03-09", to: "2026-03-15" });
    expect(presetRange("month", "2026-03-15")).toEqual({ from: "2026-03-01", to: "2026-03-15" });
    expect(presetRange("last_month", "2026-03-15")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(presetRange("last_month", "2026-01-10")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });
  it("custom range, falls back on bad input", () => {
    expect(parseRange({ from: "2026-01-01", to: "2026-01-31" }, "2026-03-15")).toEqual({ from: "2026-01-01", to: "2026-01-31", preset: "custom" });
    expect(parseRange({ from: "2026-02-30", to: "2026-03-01" }, "2026-03-15").preset).toBe("7d");
    expect(parseRange({ from: "2026-03-10", to: "2026-03-01" }, "2026-03-15").preset).toBe("7d");
    expect(parseRange({ from: "2024-01-01", to: "2026-03-01" }, "2026-03-15").preset).toBe("7d");
    expect(parseRange({ preset: "30d" }, "2026-03-15")).toEqual({ from: "2026-02-14", to: "2026-03-15", preset: "30d" });
    expect(parseRange({ preset: "__proto__" }, "2026-03-15").preset).toBe("7d");
    expect(daysInRange({ from: "2026-03-09", to: "2026-03-15" })).toBe(7);
    expect(isIsoDate("2026-13-01")).toBe(false);
  });
  it("local today follows the time zone", () => {
    const now = new Date("2026-03-15T20:00:00Z");
    expect(localToday(now, "Asia/Kolkata")).toBe("2026-03-16");
    expect(localToday(now, "UTC")).toBe("2026-03-15");
  });
});

describe("formatting", () => {
  it("hours, percentages, rupees", () => {
    expect(hourLabel(0)).toBe("12am");
    expect(hourLabel(13)).toBe("1pm");
    expect(pct(1, 4)).toBe("25.0%");
    expect(pct(1, 0)).toBe("—");
    expect(rupees(12345)).toBe("123.45");
  });
  it("csv quoting and formula neutralising", () => {
    expect(csvCell('Tea, "special"')).toBe('"Tea, ""special"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(null)).toBe("");
    expect(toCsv(["a", "b"], [[1, "x"]])).toBe("a,b\r\n1,x\r\n");
  });
});

describe("parseRange rejections", () => {
  it("flags too-long and invalid custom ranges", () => {
    expect(parseRange({ from: "2020-01-01", to: "2026-12-01" }, "2026-12-12").rejected).toBe("too_long");
    expect(parseRange({ from: "2026-12-10", to: "2026-12-01" }, "2026-12-12").rejected).toBe("invalid");
    expect(parseRange({ from: "2026-12-01", to: "2026-12-10" }, "2026-12-12").rejected).toBeUndefined();
    expect(parseRange({ preset: "30d" }, "2026-12-12").rejected).toBeUndefined();
  });
});
