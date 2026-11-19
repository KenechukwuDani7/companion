/** Regression tests for the 19 Nov 2026 audit (money integrity). */
import { describe, expect, it } from "vitest";
import { MemoryRepo } from "../data/memoryRepo.js";
import { NOW, UID } from "../test/fixtures.js";
import { applyExplanation, planExplanation } from "./explain.js";
import { inferBalanceGaps } from "./opayParser.js";
import { summarize } from "./summary.js";
import { reconcileBalanceChanges } from "./sync.js";
import type { Transaction } from "./types.js";

const email = (id: string, date: string, time: string, amount: number, balance?: number): Transaction => ({
  id, date, time, direction: "out", amountKobo: amount, counterparty: "SHOP", source: "opay_email", createdAt: NOW.toISOString(),
  ...(balance !== undefined ? { balanceAfterKobo: balance } : {}),
});
const spent = async (repo: MemoryRepo) => summarize(await repo.listTransactions(UID, "2026-11-01", "2026-11-30"), "2026-11-01", "2026-11-30").spent_kobo;

describe("audit 1: a receipt without a balance", () => {
  it("is counted in the balance chain, so it doesn't create phantom spending", () => {
    const gaps = inferBalanceGaps([
      email("A", "2026-11-02", "08:00", 10_000, 100_000),
      email("B", "2026-11-02", "09:00", 20_000), // no balance printed
      email("C", "2026-11-02", "10:00", 10_000, 60_000),
    ]);
    // 100,000 - 20,000 (B) - 10,000 (C) = 70,000 expected; 60,000 shown => ₦100 really left without an email.
    expect(gaps).toEqual([expect.objectContaining({ id: "gap-C", direction: "out", amountKobo: 10_000 })]);
    const none = inferBalanceGaps([email("A", "2026-11-02", "08:00", 10_000, 100_000), email("B", "2026-11-02", "09:00", 20_000), email("C", "2026-11-02", "10:00", 10_000, 70_000)]);
    expect(none).toEqual([]);
  });
});

describe("audit 2: a late receipt inside an explained balance change", () => {
  it("doesn't count the old explanation as well as the receipt", async () => {
    const repo = new MemoryRepo().seed(UID, { transactions: [email("E0", "2026-11-01", "08:00", 0, 100_000), email("E1", "2026-11-03", "08:00", 0, 60_000)] });
    await reconcileBalanceChanges(repo, UID, NOW.toISOString()); // -₦400 balance change
    await applyExplanation(repo, UID, await planExplanation(repo, UID, "gap-E1", [{ direction: "out", amountKobo: 40_000, counterparty: "market", category: "food" }]), NOW.toISOString());
    expect(await spent(repo)).toBe(40_000);
    // The ₦400 was really an emailed payment that arrived late.
    await repo.addTransactionsIfNew(UID, [email("L1", "2026-11-02", "08:00", 40_000, 60_000)]);
    await reconcileBalanceChanges(repo, UID, NOW.toISOString());
    expect(await spent(repo)).toBe(40_000);
    // The explanation is kept for review, not deleted.
    const s = summarize(await repo.listTransactions(UID, "2026-11-01", "2026-11-30"), "2026-11-01", "2026-11-30");
    expect(s.excluded.map((e) => e.counterparty)).toContain("market");
  });
});

describe("audit 3: a split that can't complete", () => {
  it("writes nothing if the balance change moved since the plan, and never leaves part of a split", async () => {
    const repo = new MemoryRepo().seed(UID, { transactions: [email("E0", "2026-11-01", "08:00", 0, 100_000), email("E1", "2026-11-03", "08:00", 0, 60_000)] });
    await reconcileBalanceChanges(repo, UID, NOW.toISOString());
    const plan = await planExplanation(repo, UID, "gap-E1", [
      { direction: "out", amountKobo: 20_000, counterparty: "a", category: "food" },
      { direction: "out", amountKobo: 20_000, counterparty: "b", category: "food" },
    ]);
    // A late email changes the gap to -₦300 before Apply.
    await repo.addTransactionsIfNew(UID, [email("L1", "2026-11-02", "08:00", 10_000, 90_000)]);
    await reconcileBalanceChanges(repo, UID, NOW.toISOString());
    await expect(applyExplanation(repo, UID, plan, NOW.toISOString())).rejects.toThrow(/changed/);
    expect(await spent(repo)).toBe(40_000); // ₦100 email + ₦300 unexplained
    // A failed write leaves nothing half-done.
    const plan2 = await planExplanation(repo, UID, "gap-E1", [{ direction: "out", amountKobo: 30_000, counterparty: "c", category: "food" }]);
    repo.writeTransactions = async () => { throw new Error("network"); };
    await expect(applyExplanation(repo, UID, plan2, NOW.toISOString())).rejects.toThrow("network");
    expect(await spent(repo)).toBe(40_000);
  });
});
