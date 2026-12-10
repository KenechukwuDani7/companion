import { describe, expect, it } from "vitest";
import { MemoryRepo } from "../data/memoryRepo.js";
import { GmailHttpError, type MailMessage } from "../finance/gmail.js";
import { TZ, UID } from "../test/fixtures.js";
import { GmailPush, type PushGmail } from "./push.js";

function fakeGmail(address: string, msgs: MailMessage[], opts: { added?: boolean; historyGone?: boolean; changed?: string[]; labels?: Record<string, string[]> } = {}) {
  const calls = { search: 0, history: 0, watch: 0, labels: 0 };
  const g: PushGmail & { calls: typeof calls } = {
    calls,
    address: async () => address,
    search: async () => { calls.search++; return msgs.map((m) => m.id); },
    message: async (id: string) => msgs.find((m) => m.id === id)!,
    historyAdded: async (start: string) => {
      calls.history++;
      if (opts.historyGone) throw new GmailHttpError("gone", 404);
      return { added: Boolean(opts.added), historyId: String(BigInt(start) + 5n), changed: opts.changed ?? [] };
    },
    watch: async () => { calls.watch++; return { historyId: "1000", expiration: "2026-11-25T00:00:00.000Z" }; },
    labels: async (id: string) => { calls.labels++; return opts.labels?.[id] ?? ["INBOX", "UNREAD"]; },
  };
  return g;
}
const opayMail: MailMessage = { id: "o1", internalDate: Date.parse("2026-11-18T10:00:00Z"), from: "OPay <no-reply@opay-nigeria.com>", subject: "Transfer Successful", text: "x" };
const workMail: MailMessage = { id: "w1", internalDate: Date.parse("2026-11-18T10:00:00Z"), from: "AWS <no-reply@startups.aws>", subject: "Your AWS Activate Credits are approved", text: "" };
const make = (inboxes: Record<string, PushGmail>, repo = new MemoryRepo()) =>
  ({ repo, push: new GmailPush({ uid: UID, repo, inboxes: inboxes as never, timeZone: TZ, topic: "projects/p/topics/t", log: () => undefined }) });

describe("GmailPush", () => {
  it("daily renews each watch, syncs, and records the history id", async () => {
    const personal = fakeGmail("me@gmail.com", [opayMail]);
    const work = fakeGmail("me@bent.com.ng", [workMail]);
    const { repo, push } = make({ personal, work });
    const r = (await push.daily()) as any;
    expect(personal.calls.watch + work.calls.watch).toBe(2);
    expect(r.work.inbox.added).toBe(1);
    expect(r.opay).toBeDefined();
    expect(await repo.getInboxSync(UID, "work")).toMatchObject({ historyId: "1000", watchExpiration: "2026-11-25T00:00:00.000Z" });
  });

  it("a notification with no new message costs one history call and no sync", async () => {
    const work = fakeGmail("me@bent.com.ng", [workMail], { added: false });
    const { repo, push } = make({ work });
    await push.daily();
    const searches = work.calls.search;
    expect(await push.onNotification({ emailAddress: "ME@bent.com.ng", historyId: 1002 })).toEqual({ account: "work", newMail: false });
    expect(work.calls.search).toBe(searches);
    expect((await repo.getInboxSync(UID, "work"))?.historyId).toBe("1005");
    expect(await push.onNotification({ emailAddress: "me@bent.com.ng", historyId: 1003 })).toEqual({ account: "work", skipped: "already handled" });
  });

  it("a read or archive checks only the messages Gmail says changed", async () => {
    const other: MailMessage = { ...workMail, id: "w2", subject: "Your AWS Activate Credits are approved (2)" };
    const labels: Record<string, string[]> = {};
    const changed: string[] = [];
    const work = fakeGmail("me@bent.com.ng", [workMail, other], { added: false, changed, labels });
    const { repo, push } = make({ work });
    await push.daily();
    expect((await repo.listInbox(UID, { account: "work" })).filter((i) => !i.doneAt)).toHaveLength(2);
    // A notification about some other message: no label reads at all.
    work.calls.labels = 0;
    await push.onNotification({ emailAddress: "me@bent.com.ng", historyId: 1001 });
    expect(work.calls.labels).toBe(0);
    // w1 is archived: only w1 is read back, and it leaves "Needs you".
    labels.w1 = ["UNREAD"];
    changed.push("w1");
    expect(await push.onNotification({ emailAddress: "me@bent.com.ng", historyId: 1010 })).toMatchObject({ newMail: false, markedDone: 1 });
    expect(work.calls.labels).toBe(1);
    expect((await repo.listInbox(UID, { account: "work" })).filter((i) => !i.doneAt).map((i) => i.gmailId)).toEqual(["w2"]);
  });

  it("new mail triggers a sync; OPay is synced only when an OPay email arrived", async () => {
    const personal = fakeGmail("me@gmail.com", [opayMail], { added: true });
    const { repo, push } = make({ personal });
    await repo.setInboxSync(UID, "personal", { syncedThrough: 0, lastRunAt: "", lastAdded: 0, historyId: "1000" });
    const r = (await push.onNotification({ emailAddress: "me@gmail.com", historyId: "1010" })) as any;
    expect(r).toMatchObject({ account: "personal", newMail: true, inbox: { added: 1, addedKinds: { opay: 1 } } });
    expect(r.opay).toBeDefined();
    expect((await repo.getInboxSync(UID, "personal"))?.historyId).toBe("1010");
  });

  it("falls back to a full sync when Gmail's history is too old, and ignores unknown inboxes", async () => {
    const work = fakeGmail("me@bent.com.ng", [workMail], { historyGone: true });
    const { repo, push } = make({ work });
    await repo.setInboxSync(UID, "work", { syncedThrough: 0, lastRunAt: "", lastAdded: 0, historyId: "5" });
    expect(await push.onNotification({ emailAddress: "me@bent.com.ng", historyId: 9 })).toMatchObject({ newMail: true });
    expect(await push.onNotification({ emailAddress: "stranger@x.com", historyId: 1 })).toEqual({ ignored: "unknown inbox" });
    expect(await push.onNotification({})).toEqual({ ignored: "bad notification" });
  });
});

describe("GmailPush ordering", () => {
  it("a push that arrives during daily waits, then finds the mail already handled", async () => {
    const work = fakeGmail("me@bent.com.ng", [workMail], { added: false });
    const { push } = make({ work });
    const [daily, pushed] = await Promise.all([push.daily(), push.onNotification({ emailAddress: "me@bent.com.ng", historyId: 999 })]);
    expect((daily as any).work.inbox.added).toBe(1);
    expect(pushed).toEqual({ account: "work", skipped: "already handled" });
    expect(work.calls.search).toBe(1);
  });
});
