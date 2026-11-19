/** Reads new mail from both inboxes, sorts it, and keeps the Jobber spend and digest up to date. */
import type { GmailAccount, GmailClient } from "../finance/gmail.js";
import { todayIn } from "../lib/time.js";
import { addressOf, classifyByRule, fromModel, modelPrompt, nameOf, parseVerdict, type Classified, type MailForInbox } from "./classify.js";
import type { InboxItem, InboxRepo } from "./types.js";

/** First run reads this far back. */
export const FIRST_INBOX_DAYS = 7;
const OVERLAP_S = 86_400;
/** Model calls per run, so a backlog can't run up a bill. The rest default to "other". */
export const MAX_MODEL_CALLS = 40;

export type Judge = (prompt: string) => Promise<string>;

export interface InboxSyncResult { account: GmailAccount; scanned: number; added: number; notify: number; modelCalls: number; addedKinds: Record<string, number> }

export async function syncInbox(opts: {
  uid: string; account: GmailAccount; repo: InboxRepo; gmail: Pick<GmailClient, "search" | "message">;
  judge?: Judge; timeZone: string; now?: Date;
  /** Called with newly added items that should notify the phone. */
  onNotify?: (items: InboxItem[]) => Promise<void>;
}): Promise<InboxSyncResult> {
  const { uid, account, repo, gmail, timeZone } = opts;
  const now = opts.now ?? new Date();
  const state = await repo.getInboxSync(uid, account);
  const start = Math.floor(now.getTime() / 1000) - FIRST_INBOX_DAYS * 86_400;
  const after = state ? Math.max(start - 23 * 86_400, state.syncedThrough - OVERLAP_S) : start;
  // Inbox mail, plus Bent's join-request reports (sent to yourself, so some only sit in Sent).
  const q = `after:${after} -in:spam -in:trash -in:draft (in:inbox OR subject:"New join request waiting")`;
  const ids = await gmail.search(q, 500);
  const existing = await repo.existingInboxIds(uid, ids.map((id) => `${account}:${id}`));
  let newest = after;
  let modelCalls = 0;
  const items: InboxItem[] = [];
  for (const id of ids) {
    if (existing.has(`${account}:${id}`)) continue;
    const m = await gmail.message(id);
    newest = Math.max(newest, Math.floor(m.internalDate / 1000));
    const mail: MailForInbox = { id, threadId: m.threadId, internalDate: m.internalDate, from: m.from, subject: m.subject, text: m.text, bulk: Boolean(m.bulk), html: m.html };
    let c: Classified | undefined = classifyByRule(account, mail);
    let by: InboxItem["classifiedBy"] = "rule";
    if (!c) {
      if (opts.judge && modelCalls < MAX_MODEL_CALLS) {
        modelCalls++;
        let verdict;
        try { verdict = parseVerdict(await opts.judge(modelPrompt(account, mail))); } catch { verdict = undefined; }
        c = fromModel(account, mail, verdict);
        by = verdict ? "model" : "default";
      } else {
        c = fromModel(account, mail, undefined);
        by = "default";
      }
    }
    const receivedAt = new Date(m.internalDate).toISOString();
    const date = todayIn(timeZone, new Date(m.internalDate)).date;
    items.push({
      id: `${account}:${id}`, account, gmailId: id, ...(m.threadId ? { threadId: m.threadId } : {}), receivedAt, date,
      from: addressOf(m.from), fromName: nameOf(m.from), subject: m.subject, kind: c.kind, visible: c.visible, notify: c.notify,
      summary: c.summary, ...(c.data ? { data: c.data } : {}), classifiedBy: by,
    });
    if (c.kind === "jobber_status" && typeof c.data?.usd === "number") await repo.setJobberSpend(uid, date, c.data.usd, receivedAt);
    if (c.kind === "jobber_digest" && c.data) {
      const cur = await repo.getJobberDigest(uid);
      if (!cur || cur.receivedAt < receivedAt) {
        await repo.setJobberDigest(uid, { date, jobs: Number(c.data.jobs), opportunities: Number(c.data.opportunities), receivedAt, ...(c.data.url ? { url: String(c.data.url) } : {}) });
      }
    }
  }
  const added = await repo.addInboxItemsIfNew(uid, items);
  // Keep push fields (historyId, watchExpiration) as they are.
  const latest = await repo.getInboxSync(uid, account);
  await repo.setInboxSync(uid, account, { ...latest, syncedThrough: Math.max(newest, latest?.syncedThrough ?? 0), lastRunAt: now.toISOString(), lastAdded: added.length });
  const addedKinds: Record<string, number> = {};
  for (const i of added) addedKinds[i.kind] = (addedKinds[i.kind] ?? 0) + 1;
  const toNotify = added.filter((i) => i.notify);
  // A failed push must never fail the sync; the item is in the Inbox either way.
  if (toNotify.length && opts.onNotify) await opts.onNotify(toNotify).catch(() => undefined);
  return { account, scanned: ids.length, added: added.length, notify: toNotify.length, modelCalls, addedKinds };
}
