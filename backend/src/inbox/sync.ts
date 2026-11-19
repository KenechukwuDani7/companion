/** Reads new mail from both inboxes, sorts it, and keeps the Jobber spend and digest up to date. */
import type { GmailAccount, GmailClient } from "../finance/gmail.js";
import { todayIn } from "../lib/time.js";
import { addressOf, classifyByRule, fromModel, modelPrompt, nameOf, parseVerdict, type Classified, type MailForInbox } from "./classify.js";
import type { InboxItem, InboxRepo } from "./types.js";
import { withLease } from "../lib/lease.js";

/** First run reads this far back. */
export const FIRST_INBOX_DAYS = 7;
const OVERLAP_S = 86_400;
/** Model calls per run, so a backlog can't run up a bill. The rest default to "other". */
export const MAX_MODEL_CALLS = 40;
/** Ids read from one Gmail search, and new messages read per run (a backlog continues next run). */
const MAX_SEARCH = 3000;
const MAX_NEW_PER_RUN = 300;

export type Judge = (prompt: string) => Promise<string>;

export interface InboxSyncResult { account: GmailAccount; scanned: number; added: number; notify: number; modelCalls: number; addedKinds: Record<string, number>; backlog?: number; reclassified?: number; skipped?: "busy" }

/** Syncs one inbox; if another instance is already syncing it, waits for that run instead of repeating it. */
export async function syncInbox(opts: Parameters<typeof syncInboxNow>[0]): Promise<InboxSyncResult> {
  const r = await withLease(opts.repo, opts.uid, `inbox_${opts.account}`, () => syncInboxNow(opts));
  return "skipped" in r ? { account: opts.account, scanned: 0, added: 0, notify: 0, modelCalls: 0, addedKinds: {}, skipped: "busy" } : r;
}

async function syncInboxNow(opts: {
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
  // All ids in the window (ids are cheap), oldest first, so a backlog is worked through in order and the
  // cursor only moves past mail that was actually read.
  const ids = (await gmail.search(q, MAX_SEARCH)).reverse();
  const existing = await repo.existingInboxIds(uid, ids.map((id) => `${account}:${id}`));
  const fresh = ids.filter((id) => !existing.has(`${account}:${id}`));
  const batch = fresh.slice(0, MAX_NEW_PER_RUN);
  const backlog = fresh.length > batch.length;
  let newest = after;
  let modelCalls = 0;
  const items: InboxItem[] = [];
  const classify = async (mail: MailForInbox): Promise<{ c: Classified; by: InboxItem["classifiedBy"]; retry: boolean }> => {
    const c = classifyByRule(account, mail);
    if (c) return { c, by: "rule", retry: false };
    if (opts.judge && modelCalls < MAX_MODEL_CALLS) {
      modelCalls++;
      let verdict;
      try { verdict = parseVerdict(await opts.judge(modelPrompt(account, mail))); } catch { verdict = undefined; }
      // A failed call is tried again next sync; a valid "other" verdict is final.
      return { c: fromModel(account, mail, verdict), by: verdict ? "model" : "default", retry: !verdict };
    }
    return { c: fromModel(account, mail, undefined), by: "default", retry: Boolean(opts.judge) && !mail.bulk };
  };
  for (const id of batch) {
    const m = await gmail.message(id);
    newest = Math.max(newest, Math.floor(m.internalDate / 1000));
    const mail: MailForInbox = { id, threadId: m.threadId, internalDate: m.internalDate, from: m.from, subject: m.subject, text: m.text, bulk: Boolean(m.bulk), html: m.html };
    const { c, by, retry } = await classify(mail);
    const receivedAt = new Date(m.internalDate).toISOString();
    const date = todayIn(timeZone, new Date(m.internalDate)).date;
    items.push({
      id: `${account}:${id}`, account, gmailId: id, ...(m.threadId ? { threadId: m.threadId } : {}), receivedAt, date,
      from: addressOf(m.from), fromName: nameOf(m.from), subject: m.subject, kind: c.kind, visible: c.visible, notify: c.notify,
      summary: c.summary, ...(c.data ? { data: c.data } : {}), classifiedBy: by, ...(retry ? { retry: true } : {}),
    });
    if (c.kind === "jobber_status" && typeof c.data?.usd === "number") await repo.setJobberSpend(uid, date, c.data.usd, receivedAt);
    if (c.kind === "jobber_digest" && c.data) {
      const cur = await repo.getJobberDigest(uid);
      if (!cur || cur.receivedAt < receivedAt) {
        await repo.setJobberDigest(uid, { date, jobs: Number(c.data.jobs), opportunities: Number(c.data.opportunities), receivedAt, ...(c.data.url ? { url: String(c.data.url) } : {}) });
      }
    }
  }
  // Earlier mail that couldn't be sorted: try again with whatever model allowance is left.
  const retried: InboxItem[] = [];
  if (opts.judge && modelCalls < MAX_MODEL_CALLS) {
    const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
    const pending = (await repo.listInbox(uid, { account, since, limit: 300 })).filter((i) => i.retry && i.classifiedBy === "default").slice(0, MAX_MODEL_CALLS - modelCalls);
    for (const it of pending) {
      const m = await gmail.message(it.gmailId).catch(() => undefined);
      if (!m) { await repo.updateInboxItem(uid, it.id, { retry: undefined }); continue; }
      const { c, by, retry } = await classify({ id: it.gmailId, threadId: m.threadId, internalDate: m.internalDate, from: m.from, subject: m.subject, text: m.text, bulk: Boolean(m.bulk), html: m.html });
      if (retry) continue;
      await repo.updateInboxItem(uid, it.id, { kind: c.kind, visible: c.visible, notify: c.notify, summary: c.summary, data: c.data, classifiedBy: by, retry: undefined });
      if (c.notify && !it.notify) retried.push({ ...it, kind: c.kind, notify: true, summary: c.summary });
    }
  }
  const added = await repo.addInboxItemsIfNew(uid, items);
  // Keep push fields (historyId, watchExpiration) as they are.
  const latest = await repo.getInboxSync(uid, account);
  await repo.setInboxSync(uid, account, { ...latest, syncedThrough: Math.max(newest, latest?.syncedThrough ?? 0), lastRunAt: now.toISOString(), lastAdded: added.length });
  const addedKinds: Record<string, number> = {};
  for (const i of added) addedKinds[i.kind] = (addedKinds[i.kind] ?? 0) + 1;
  const toNotify = [...added.filter((i) => i.notify), ...retried];
  // A failed push must never fail the sync; the item is in the Inbox either way.
  if (toNotify.length && opts.onNotify) await opts.onNotify(toNotify).catch(() => undefined);
  return { account, scanned: ids.length, added: added.length, notify: toNotify.length, modelCalls, addedKinds, ...(backlog ? { backlog: fresh.length - batch.length } : {}), ...(retried.length ? { reclassified: retried.length } : {}) };
}
