import { describe, expect, it } from "vitest";
import { isIsoDate, normalizeWeekday, parseHHMM, shiftBlock, todayIn } from "./time.js";

describe("time helpers", () => {
  it("uses the user's timezone for today", () => {
    // 23:30 UTC on the 15th is already the 16th in Lagos
    expect(todayIn("Africa/Lagos", new Date("2026-11-15T23:30:00Z"))).toEqual({ date: "2026-11-16", weekday: "Monday" });
  });

  it("normalizes weekdays", () => {
    expect(normalizeWeekday("wednesday")).toBe("Wed");
    expect(normalizeWeekday("WED")).toBe("Wed");
    expect(normalizeWeekday("someday")).toBeUndefined();
  });

  it("parses and rejects times", () => {
    expect(parseHHMM("6:05")).toBe(365);
    expect(() => parseHHMM("24:00")).toThrow();
    expect(() => parseHHMM("6pm")).toThrow();
  });

  it("keeps block length when moving", () => {
    expect(shiftBlock({ start: "07:00", end: "08:00" }, "18:00")).toEqual({ start: "18:00", end: "19:00" });
    expect(shiftBlock({ start: "19:00", end: "20:30" }, "23:00")).toEqual({ start: "23:00", end: "00:30" });
  });

  it("validates ISO dates", () => {
    expect(isIsoDate("2026-11-10")).toBe(true);
    expect(isIsoDate("10/11/2026")).toBe(false);
  });
});

import { resolveDate } from "./time.js";
describe("resolveDate", () => {
  it("resolves relative words in the user's timezone", () => {
    const late = new Date("2026-11-15T23:30:00Z"); // already the 16th in Lagos
    expect(resolveDate("today", "Africa/Lagos", late)).toBe("2026-11-16");
    expect(resolveDate("Yesterday", "Africa/Lagos", late)).toBe("2026-11-15");
    expect(resolveDate("tomorrow", "Africa/Lagos", late)).toBe("2026-11-17");
    expect(resolveDate("2026-01-02", "Africa/Lagos", late)).toBe("2026-01-02");
  });
});
