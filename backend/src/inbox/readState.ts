/**
 * Keep "Needs you" honest without hiding work:
 * - mail that needs action (hiring replies, startup-program actions, Bent applications) is only completed when
 *   it's archived in Gmail; reading it just marks it read;
 * - other visible mail is completed once read or archived.
 * Checks open items from the last 30 days (one cheap Gmail call each), or only the messages Gmail's history
 * says were read, archived or moved (gmailIds), which is what a push notification uses.
 */
import type { GmailAccount, GmailClient } from "../finance/gmail.js";
import { needsAction, type InboxRepo } from "./types.js";

export async function refreshReadState(opts: {
  uid: string; account: GmailAccount; repo: InboxRepo; gmail: Pick<GmailClient, "labels">; now?: Date; gmailIds?: string[];
}): Promise<{ checked: number; done: number; read: number }> {
  if (opts.gmailIds && !opts.gmailIds.length) return { checked: 0, done: 0, read: 0 };
  const only = opts.gmailIds ? new Set(opts.gmailIds) : undefined;
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const open = (await opts.repo.listInbox(opts.uid, { account: opts.account, visibleOnly: true, since, limit: 300 }))
    .filter((i) => !i.doneAt && (!only || only.has(i.gmailId)) && (i.notify || ["hiring_reply", "startup_program", "bent_application"].includes(i.kind)));
  let done = 0, read = 0;
  for (const it of open) {
    const labels = await opts.gmail.labels(it.gmailId);
    const archived = !labels.includes("INBOX");
    const isRead = !labels.includes("UNREAD");
    if (archived || (isRead && !needsAction(it))) {
      await opts.repo.markInboxDone(opts.uid, it.id, true);
      done++;
    } else if (isRead && !it.readAt) {
      await opts.repo.updateInboxItem(opts.uid, it.id, { readAt: now.toISOString() });
      read++;
    }
  }
  return { checked: open.length, done, read };
}
