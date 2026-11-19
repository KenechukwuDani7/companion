/** The inbox-driven cards on Today. */
import type { GmailAccount } from "../finance/gmail.js";
import { todayIn } from "../lib/time.js";
import type { InboxRepo } from "./types.js";

export interface TodayCards {
  /** Jobber's AI spend so far today, from its latest status email. Not part of Finances. */
  jobber_ai_spend: { usd: number; date: string } | null;
  /** The latest digest: tapping it opens the owner's Jobber page. */
  jobs_to_apply: { count: number; date: string; url?: string } | null;
  /** Open (not done) items from the last 30 days. */
  open: { hiring_replies: number; startup_programs: number; startup_actions: number; bent_join_requests: number; bent_applications: number };
}

export async function todayCards(repo: InboxRepo, uid: string, timeZone: string, now = new Date()): Promise<TodayCards> {
  const today = todayIn(timeZone, now).date;
  const spend = (await repo.getJobberSpend(uid, today, today))[0];
  const digest = await repo.getJobberDigest(uid);
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const open = (await repo.listInbox(uid, { visibleOnly: true, since, limit: 250, kinds: ["hiring_reply", "startup_program", "bent_join_request", "bent_application"] }))
    .filter((x) => !x.doneAt);
  const n = (k: string, acct?: GmailAccount) => open.filter((x) => x.kind === k && (!acct || x.account === acct)).length;
  return {
    jobber_ai_spend: spend ? { usd: spend.usd, date: today } : null,
    jobs_to_apply: digest ? { count: digest.jobs + digest.opportunities, date: digest.date, ...(digest.url ? { url: digest.url } : {}) } : null,
    open: {
      hiring_replies: n("hiring_reply", "personal"),
      startup_programs: n("startup_program", "work"),
      startup_actions: open.filter((x) => x.kind === "startup_program" && x.data?.actionOrDecision).length,
      bent_join_requests: n("bent_join_request", "work"),
      bent_applications: n("bent_application", "work"),
    },
  };
}
