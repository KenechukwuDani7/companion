import { describe, expect, it } from "vitest";
import type { Goal } from "../data/types.js";
import { lossPerWeek, weightProgress } from "./weightProgress.js";

const goal: Goal = { id: "g", name: "Lose fat", kind: "weight", targetWeightKg: 72, targetDate: "2027-02-28", paceKgPerWeek: 0.4 };
// Same weigh-ins as the benchmark data: 1.4 kg in 40 days
const weighins = [{ date: "2026-10-05", kg: 79.8 }, { date: "2026-10-12", kg: 79.4 }, { date: "2026-11-14", kg: 78.4 }];

describe("weightProgress", () => {
  it("says behind for the sample data, with the numbers worked out", () => {
    const p = weightProgress(weighins, goal, "2026-11-15");
    expect(p.status).toBe("behind");
    expect(p.remaining_kg).toBe(6.4);
    expect(p.required_pace_kg_per_week).toBeCloseTo(0.42, 2);
    expect(p.actual_pace_kg_per_week).toBeGreaterThan(0.2);
    expect(p.actual_pace_kg_per_week).toBeLessThan(0.3);
    expect(p.projected_date_at_current_pace! > "2027-02-28").toBe(true);
    expect(p.verdict).toMatch(/^Behind: /);
  });

  it("says ahead or on track when the pace is enough", () => {
    const fast = [{ date: "2026-10-04", kg: 81 }, { date: "2026-11-15", kg: 78 }]; // 0.5 kg/wk
    expect(weightProgress(fast, goal, "2026-11-15").status).toBe("ahead");
    const close = [{ date: "2026-10-04", kg: 80.5 }, { date: "2026-11-15", kg: 78.0 }]; // ~0.42 kg/wk vs 0.40 needed
    expect(weightProgress(close, goal, "2026-11-15").status).toBe("on_track");
  });

  it("handles reached, gaining, no target and too little data", () => {
    expect(weightProgress([{ date: "2026-11-01", kg: 73 }, { date: "2026-11-15", kg: 71.9 }], goal, "2026-11-15").status).toBe("reached");
    expect(weightProgress([{ date: "2026-10-01", kg: 78 }, { date: "2026-11-15", kg: 79 }], goal, "2026-11-15").status).toBe("gaining");
    expect(weightProgress(weighins, undefined, "2026-11-15").status).toBe("not_enough_data");
    expect(weightProgress([{ date: "2026-11-14", kg: 78.4 }], goal, "2026-11-15").status).toBe("not_enough_data");
  });

  it("uses a least-squares slope so one odd weigh-in moves it less", () => {
    const noisy = [{ date: "2026-10-01", kg: 80 }, { date: "2026-10-08", kg: 79.6 }, { date: "2026-10-15", kg: 79.2 }, { date: "2026-10-22", kg: 80.4 }];
    expect(lossPerWeek(noisy)).toBeGreaterThan(-0.2); // first-vs-last would say a 0.4 kg gain
  });
});
