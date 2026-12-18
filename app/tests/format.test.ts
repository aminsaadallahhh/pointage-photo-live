import { describe, expect, it } from "vitest";
import { addDays, decimalHours, fmtMinutes, localToIso, monthRange, todayIn, weekRange, shiftMonth } from "../src/lib/format";

describe("format", () => {
  it("formats minutes", () => {
    expect(fmtMinutes(0)).toBe("0 h 00");
    expect(fmtMinutes(485)).toBe("8 h 05");
    expect(fmtMinutes(-30)).toBe("-0 h 30");
    expect(fmtMinutes(30, { sign: true })).toBe("+0 h 30");
    expect(fmtMinutes(null)).toBe("–");
  });
  it("exports decimal hours with a French comma", () => {
    expect(decimalHours(450)).toBe("7,50");
    expect(decimalHours(0)).toBe("0,00");
  });
  it("handles month and week ranges", () => {
    expect(monthRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(weekRange("2026-12-17")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
  });
  it("converts Paris wall-clock time to UTC across DST", () => {
    expect(localToIso("2026-12-07", "08:00", "Europe/Paris")).toBe("2026-12-07T07:00:00.000Z");
    expect(localToIso("2026-07-07", "08:00", "Europe/Paris")).toBe("2026-07-07T06:00:00.000Z");
    expect(localToIso("2026-10-25", "06:00", "Europe/Paris")).toBe("2026-10-25T05:00:00.000Z");
    expect(localToIso("2026-03-29", "06:00", "Europe/Paris")).toBe("2026-03-29T04:00:00.000Z");
  });
  it("gives today's date in the company time zone, not UTC", () => {
    expect(todayIn("Europe/Paris", new Date("2026-12-17T23:30:00Z"))).toBe("2026-12-18");
    expect(todayIn("Europe/Paris", new Date("2026-12-17T22:30:00Z"))).toBe("2026-12-17");
  });
});
