/**
 * Gmail push: Gmail -> Pub/Sub topic -> POST /internal/gmail-push (Google-signed token) -> here.
 * Gmail notifies on any inbox change (including reads and archives), so each notification first asks Gmail
 * whether any message actually arrived; only then is the inbox synced.
 *
 * daily(): renews both watches (Gmail stops pushing after 7 days) and runs a full catch-up sync,
 * because push delivery isn't guaranteed. Called by the Cloud Scheduler job companion-daily.
 */
import type { GmailAccount, GmailClient } from "../finance/gmail.js";
import { GmailHttpError } from "../finance/gmail.js";
import { syncOpay } from "../finance/sync.js";
import type { Repo } from "../data/types.js";
import { syncInbox, type Judge } from "./sync.js";
import { refreshReadState } from "./readState.js";
import type { Notifier } from "../notify/push.js";

export type PushGmail = Pick<GmailClient, "search" | "message" | "address" | "historyAdded" | "watch" | "labels">;

export interface PushDeps {
  uid: string;
  repo: Repo;
  inboxes: Partial<Record<GmailAccount, PushGmail>>;
  judge?: Judge;
  /** Phone notification for new mail that should notify. */
  notify?: Notifier;
  timeZone: string;
  topic: string;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

const maxId = (a: string | undefined, b: string) => (a && BigInt(a) > BigInt(b) ? a : b);

export class GmailPush {
  private addresses?: Promise<Map<string, GmailAccount>>;
  /** Notifications for one inbox are handled one at a time. */
  private queue = new Map<GmailAccount, Promise<unknown>>();

  constructor(private readonly d: PushDeps) {}

  private async accountFor(email: string): Promise<GmailAccount | undefined> {
    this.addresses ??= (async () => {
      const m = new Map<string, GmailAccount>();
      for (const [a, g] of Object.entries(this.d.inboxes) as [GmailAccount, PushGmail][]) m.set((await g.address()).toLowerCase(), a);
      return m;
    })();
    try {
      return (await this.addresses).get(email.trim().toLowerCase());
    } catch (err) {
      this.addresses = undefined; // try again next time
      throw err;
    }
  }

  async onNotification(data: { emailAddress?: string; historyId?: string | number }): Promise<Record<string, unknown>> {
    if (!data.emailAddress || data.historyId === undefined) return { ignored: "bad notification" };
    const account = await this.accountFor(data.emailAddress);
    if (!account) return { ignored: "unknown inbox" };
    return this.enqueue(account, () => this.check(account, String(data.historyId)));
  }

  /** One job at a time per inbox, shared by push and daily, so they never sync the same mail twice. */
  private enqueue<T>(account: GmailAccount, job: () => Promise<T>): Promise<T> {
    const run = (this.queue.get(account) ?? Promise.resolve()).then(job);
    this.queue.set(account, run.catch(() => undefined));
    return run;
  }

  private async check(account: GmailAccount, notified: string): Promise<Record<string, unknown>> {
    const { uid, repo } = this.d;
    const gmail = this.d.inboxes[account]!;
    const state = await repo.getInboxSync(uid, account);
    if (state?.historyId && BigInt(notified) <= BigInt(state.historyId)) return { account, skipped: "already handled" };
    if (state?.historyId) {
      try {
        const h = await gmail.historyAdded(state.historyId);
        if (!h.added) {
          await repo.setInboxSync(uid, account, { ...state, historyId: maxId(h.historyId, notified) });
          // Probably a read or archive: check just the messages that changed (the daily run checks everything).
          const read = await refreshReadState({ uid, account, repo, gmail, gmailIds: h.changed });
          return { account, newMail: false, ...(read.done ? { markedDone: read.done } : {}) };
        }
      } catch (err) {
        if (!(err instanceof GmailHttpError && err.status === 404)) throw err; // 404: history too old, do a full sync
      }
    }
    const r = await syncInbox({ uid, account, repo, gmail, judge: this.d.judge, timeZone: this.d.timeZone, onNotify: this.d.notify ? (items) => this.d.notify!(uid, items) : undefined });
    const after = await repo.getInboxSync(uid, account);
    await repo.setInboxSync(uid, account, { ...after!, historyId: maxId(after?.historyId, notified) });
    const opay = account === "personal" && r.addedKinds.opay ? await syncOpay({ uid, repo, gmail, timeZone: this.d.timeZone }) : undefined;
    return { account, newMail: true, inbox: r, ...(opay ? { opay } : {}) };
  }

  /** Renew watches and catch up on anything push missed. Each inbox on its own. */
  async daily(): Promise<Record<string, unknown>> {
    const { uid, repo } = this.d;
    const out: Record<string, unknown> = {};
    for (const [account, gmail] of Object.entries(this.d.inboxes) as [GmailAccount, PushGmail][]) {
      try {
        out[account] = await this.enqueue(account, async () => {
          const w = await gmail.watch(this.d.topic);
          const r = await syncInbox({ uid, account, repo, gmail, judge: this.d.judge, timeZone: this.d.timeZone, onNotify: this.d.notify ? (items) => this.d.notify!(uid, items) : undefined });
          const after = await repo.getInboxSync(uid, account);
          // Everything up to the watch's history id is now synced.
          await repo.setInboxSync(uid, account, { ...after!, historyId: maxId(after?.historyId, w.historyId), watchExpiration: w.expiration });
          return { watchUntil: w.expiration, inbox: r, readState: await refreshReadState({ uid, account, repo, gmail }) };
        });
      } catch (err) {
        out[account] = { error: err instanceof Error ? err.message : String(err) };
        this.d.log("daily inbox failed", { severity: "ERROR", account, detail: out[account] });
      }
    }
    const personal = this.d.inboxes.personal;
    if (personal) {
      try { out.opay = await syncOpay({ uid, repo, gmail: personal, timeZone: this.d.timeZone }); }
      catch (err) { out.opay = { error: err instanceof Error ? err.message : String(err) }; }
    }
    return out;
  }
}
