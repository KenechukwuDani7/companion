import { describe, expect, it } from "vitest";
import { runTool } from "../tools/registry.js";
import { benchRepo } from "./hard.js";

// The benchmark's expected answers must match what the tools actually return.
describe("hard bench fixtures", () => {
  it("money totals for the week match the checks", async () => {
    const repo = await benchRepo();
    const ctx = { uid: "bench", repo, timeZone: "Africa/Lagos", source: "chat" as const, now: new Date("2026-11-15T11:00:00Z") };
    const r = (await runTool("get_finances", { from: "2026-11-09", to: "2026-11-15" }, ctx)) as any;
    const cat = Object.fromEntries(r.spending_by_category.map((c: any) => [c.category, c.total]));
    expect(cat.food).toBe("₦7,000");
    expect(cat.transfer_to_person).toBe("₦13,000");
    expect(r.uncategorized.map((u: any) => u.id)).toEqual(["gap-T2"]);
    const w = (await runTool("get_weight_progress", {}, ctx)) as any;
    expect(w.required_pace_kg_per_week).toBeCloseTo(0.42, 2);
    expect((await runTool("get_inbox", { kind: "startup_program" }, ctx)) as any).toMatchObject({ count: 3 });
  });
});
