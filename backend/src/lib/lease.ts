/**
 * One sync per source at a time across every server instance: waits up to waitMs for another run to
 * finish, then runs (or reports "busy"; the daily job catches anything left).
 */
import type { InboxRepo } from "../inbox/types.js";

export async function withLease<T>(repo: Pick<InboxRepo, "tryLease" | "releaseLease">, uid: string, key: string, run: () => Promise<T>, opts: { leaseMs?: number; waitMs?: number } = {}): Promise<T | { skipped: "busy" }> {
  const leaseMs = opts.leaseMs ?? 5 * 60_000;
  const deadline = Date.now() + (opts.waitMs ?? 45_000);
  while (!(await repo.tryLease(uid, key, leaseMs))) {
    if (Date.now() > deadline) return { skipped: "busy" };
    await new Promise((r) => setTimeout(r, 1500));
  }
  try {
    return await run();
  } finally {
    await repo.releaseLease(uid, key).catch(() => undefined);
  }
}
