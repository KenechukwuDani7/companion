/**
 * Keep "Needs you" honest: an item is done once its email is read or archived in Gmail.
 * Checks open items from the last 30 days (one cheap Gmail call each).
 */
import type { GmailAccount, GmailClient } from "../finance/gmail.js";
import type { InboxRepo } from "./types.js";

export async function refreshReadState(opts: {
  uid: string; account: GmailAccount; repo: InboxRepo; gmail: Pick<GmailClient, "labels">; now?: Date;
}): Promise<{ checked: number; done: number }> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const open = (await opts.repo.listInbox(opts.uid, { account: opts.account, visibleOnly: true, since, limit: 300 }))
    .filter((i) => !i.doneAt && (i.notify || ["hiring_reply", "startup_program", "bent_application"].includes(i.kind)));
  let done = 0;
  for (const it of open) {
    const labels = await opts.gmail.labels(it.gmailId);
    if (!labels.includes("UNREAD") || !labels.includes("INBOX")) {
      await opts.repo.markInboxDone(opts.uid, it.id, true);
      done++;
    }
  }
  return { checked: open.length, done };
}
