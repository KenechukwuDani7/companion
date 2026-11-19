/** Regression tests for the 19 Nov 2026 audit (Apply cards, timetable re-import). */
import { describe, expect, it } from "vitest";
import { MemoryRepo } from "../data/memoryRepo.js";
import { NOW, seededRepo, TZ, UID } from "../test/fixtures.js";
import { applyProposal, runTool, type ToolContext } from "./registry.js";

describe("audit 5: Apply only reports success after the change is saved", () => {
  const propose = async (repo: MemoryRepo) => {
    const ctx: ToolContext = { uid: UID, repo, timeZone: TZ, now: NOW, source: "chat" };
    const r = (await runTool("log_meal", { slot: "lunch", food: "eba", kcal: 700 }, ctx)) as { proposal_id: string };
    return r.proposal_id;
  };
  it("a second Apply while the first is writing gets 'still applying', and only one meal is saved", async () => {
    const repo = seededRepo();
    const id = await propose(repo);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = repo.addMeal.bind(repo);
    repo.addMeal = async (u, m) => { await gate; return real(u, m); };
    const first = applyProposal(id, { uid: UID, repo, timeZone: TZ, now: NOW });
    await new Promise((r) => setTimeout(r, 5));
    expect((await repo.getProposal(UID, id))!.status).toBe("applying");
    const second = await applyProposal(id, { uid: UID, repo, timeZone: TZ, now: NOW });
    expect(second).toMatchObject({ ok: false, status: 409, current: "applying" });
    release();
    expect((await first).ok).toBe(true);
    expect((await repo.getProposal(UID, id))!.status).toBe("applied");
    expect((await repo.listMeals(UID, "2026-11-15")).filter((m) => m.food === "eba")).toHaveLength(1);
  });
  it("a failed write marks the card failed, never applied", async () => {
    const repo = seededRepo();
    const id = await propose(repo);
    repo.addMeal = async () => { throw new Error("disk full"); };
    expect(await applyProposal(id, { uid: UID, repo, timeZone: TZ, now: NOW })).toMatchObject({ ok: false, current: "failed" });
    expect((await repo.getProposal(UID, id))!.status).toBe("failed");
  });
});

describe("audit 4: timetable re-import", () => {
  const item = (id: string, title = "Session") => ({ id, date: id.slice(0, 10), time: "09:00", kind: "session" as const, title, source: "devcareer" });
  it("keeps ticks, drops removed items, and never empties the timetable", async () => {
    const repo = new MemoryRepo();
    await repo.replaceScheduleSource(UID, "devcareer", [item("2026-11-20-a"), item("2026-11-23-b")]);
    await repo.setScheduleDone(UID, "2026-11-20-a", true);
    const r = await repo.replaceScheduleSource(UID, "devcareer", [item("2026-11-20-a", "Explore"), item("2026-11-25-c")]);
    expect(r).toEqual({ saved: 2, removed: 1 });
    const all = await repo.listSchedule(UID, "2000-01-01", "2100-01-01");
    expect(all.map((i) => i.id)).toEqual(["2026-11-20-a", "2026-11-25-c"]);
    expect(all[0]).toMatchObject({ title: "Explore", doneAt: expect.any(String) });
  });
});
