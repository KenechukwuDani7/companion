import { describe, expect, it } from "vitest";
import { MemoryRepo } from "../data/memoryRepo.js";
import type { MailMessage } from "../finance/gmail.js";
import { TZ, UID } from "../test/fixtures.js";
import { bentJoinRequest, classifyByRule, fromModel, jobberDigest, jobberSpend, parseVerdict, type MailForInbox } from "./classify.js";
import { syncInbox } from "./sync.js";
import { todayCards } from "./today.js";

const mail = (p: Partial<MailForInbox>): MailForInbox => ({ id: "m1", internalDate: Date.parse("2026-11-18T08:00:00Z"), from: "X <x@example.com>", subject: "Hello", text: "", bulk: false, ...p });
const JOIN_TEXT = "New join request waiting (score 85/100)\nVetting result\nScore\n85/100\nRecommendation\napprove\nFlag codes\nthin_profile, knowledge_gap\nReview join requests\nIf the button does not work, copy this link:\nhttps://admin.bent.example/join/abc\nBent admin alert";

describe("Jobber", () => {
  it("reads the AI spend and the digest, and hides everything else", () => {
    expect(jobberSpend("Jobber · 36 problems · $4.71 today")).toBe(4.71);
    expect(jobberSpend("Jobber · 1 problem · $0 today")).toBe(0);
    expect(jobberDigest("11 jobs + 7 opportunities to apply for · Wed 18 Nov", '<a href="https://jobber.ikennaexcel21.workers.dev/p/abc#job-1">x</a>'))
      .toEqual({ jobs: 11, opportunities: 7, url: "https://jobber.ikennaexcel21.workers.dev/p/abc" });
    expect(jobberDigest("4 jobs to apply for · Thu 12 Nov")).toEqual({ jobs: 4, opportunities: 0 });
    expect(jobberDigest("[Test] 5 jobs to apply for · Tue 20 Oct")).toBeUndefined();
    const alert = classifyByRule("personal", mail({ from: "Jobber <jobber@ichaka.com.ng>", subject: "Jobber VM progress is stale" }));
    expect(alert).toMatchObject({ kind: "jobber_alert", visible: false, notify: false });
    expect(classifyByRule("personal", mail({ from: "Jobber <jobber@ichaka.com.ng>", subject: "Jobber · 62 problems · $2.10 today" })))
      .toMatchObject({ kind: "jobber_status", visible: false, notify: false, data: { usd: 2.1 } });
  });
});

describe("Bent (work inbox, never notifies)", () => {
  it("parses join requests sent by Bent to the owner", () => {
    expect(bentJoinRequest("New join request waiting (score 85/100)", JOIN_TEXT))
      .toEqual({ score: 85, recommendation: "approve", flags: ["thin_profile", "knowledge_gap"], url: "https://admin.bent.example/join/abc" });
    const c = classifyByRule("work", mail({ from: "Ichaka from Bent <ichaka@bent.com.ng>", subject: "New join request waiting (score 85/100)", text: JOIN_TEXT }));
    expect(c).toMatchObject({ kind: "bent_join_request", visible: true, notify: false, summary: "Join request, score 85/100, approve" });
  });

  it("recognises people applying to Bent", () => {
    expect(classifyByRule("work", mail({ from: "Ada <ada@gmail.com>", subject: "Re: Your Bent application" })))
      .toMatchObject({ kind: "bent_application", visible: true, notify: false });
  });

  it("hides Bent's production alerts and bounces", () => {
    expect(classifyByRule("work", mail({ from: "Google Cloud Alerting <alerting-noreply@google.com>", subject: "[ALERT - No severity] p95 request latency above 1 second for 5 minutes" })))
      .toMatchObject({ kind: "noise", visible: false, notify: false });
    expect(classifyByRule("work", mail({ from: "MAILER-DAEMON@eu-west-1.amazonses.com", subject: "Delivery Status Notification (Failure)" }))?.kind).toBe("noise");
  });
});

describe("startup programs (work inbox)", () => {
  it("notifies only for a decision, a request for action, or a person replying", () => {
    expect(classifyByRule("work", mail({ from: "AWS Activate <no-reply@startups.aws>", subject: "Your AWS Activate Credits are approved – get started now!" })))
      .toMatchObject({ kind: "startup_program", notify: true });
    expect(classifyByRule("work", mail({ from: "Google <cloudstartupsupport-noreply@google.com>", subject: "Action Required [Bent]: Google for Startups Cloud Program Application Update" }))?.notify).toBe(true);
    expect(classifyByRule("work", mail({ from: "NVIDIA <inceptionprogram@nvidia.com>", subject: "Welcome to NVIDIA Inception!" }))).toMatchObject({ kind: "startup_program", notify: false });
    expect(classifyByRule("work", mail({ from: "Mark B <mark.b@clowdey.ai>", subject: "Re: AWS Credits for Bent" }))?.notify).toBe(true);
  });
});

describe("bulk mail and the model", () => {
  it("bulk mail is never a hiring reply and never notifies", () => {
    expect(classifyByRule("personal", mail({ from: "LinkedIn <jobs-noreply@linkedin.com>", subject: "Web Developer: Tetramanor Ltd. is hiring", bulk: true })))
      .toMatchObject({ kind: "noise", notify: false });
  });

  it("leaves personal one-to-one mail to the model, which may only pick hiring_reply or other", () => {
    const m = mail({ from: "Jane <jane@acme.example>", subject: "Interview for Frontend Engineer" });
    expect(classifyByRule("personal", m)).toBeUndefined();
    expect(fromModel("personal", m, { kind: "hiring_reply", actionNeeded: true, summary: "Acme invites you to interview" })).toMatchObject({ kind: "hiring_reply", notify: true });
    expect(fromModel("personal", m, { kind: "startup_program", actionNeeded: true, summary: "x" })).toMatchObject({ kind: "other", notify: false });
    expect(fromModel("work", m, { kind: "startup_program", actionNeeded: false, summary: "x" })).toMatchObject({ kind: "startup_program", notify: false });
  });

  it("parses the model's JSON, even with reasoning around it", () => {
    expect(parseVerdict('<think>hmm</think>{"kind":"hiring_reply","action_needed":true,"summary":"Offer from Acme"}')).toEqual({ kind: "hiring_reply", actionNeeded: true, summary: "Offer from Acme" });
    expect(parseVerdict("no json")).toBeUndefined();
  });
});

describe("syncInbox", () => {
  const msgs: MailMessage[] = [
    { id: "a", internalDate: Date.parse("2026-11-18T07:02:00Z"), from: "Jobber <jobber@ichaka.com.ng>", subject: "Jobber · 62 problems · $2.10 today", text: "" },
    { id: "b", internalDate: Date.parse("2026-11-18T18:32:00Z"), from: "Jobber <jobber@ichaka.com.ng>", subject: "Jobber · 36 problems · $4.71 today", text: "" },
    { id: "c", internalDate: Date.parse("2026-11-18T05:38:00Z"), from: "Jobber <jobber@ichaka.com.ng>", subject: "11 jobs + 7 opportunities to apply for · Wed 18 Nov", text: "", html: '<a href="https://jobber.ikennaexcel21.workers.dev/p/abc#j1">x</a>' },
    { id: "d", internalDate: Date.parse("2026-11-18T09:00:00Z"), from: "Jane <jane@acme.example>", subject: "Next steps for your application", text: "Can you do Thursday?" },
  ];
  const gmail = { search: async () => msgs.map((m) => m.id), message: async (id: string) => msgs.find((m) => m.id === id)! };

  it("stores items once, keeps the latest daily spend, the digest link, and uses the model only when needed", async () => {
    const repo = new MemoryRepo();
    const prompts: string[] = [];
    const judge = async (p: string) => { prompts.push(p); return '{"kind":"hiring_reply","action_needed":true,"summary":"Acme asks to schedule an interview"}'; };
    const now = new Date("2026-11-18T20:00:00Z");
    const r = await syncInbox({ uid: UID, account: "personal", repo, gmail, judge, timeZone: TZ, now });
    expect(r).toMatchObject({ scanned: 4, added: 4, notify: 1, modelCalls: 1 });
    expect(prompts[0]).toContain("Next steps for your application");
    const again = await syncInbox({ uid: UID, account: "personal", repo, gmail, judge, timeZone: TZ, now });
    expect(again).toMatchObject({ added: 0, modelCalls: 0 });

    const cards = await todayCards(repo, UID, TZ, now);
    expect(cards.jobber_ai_spend).toEqual({ usd: 4.71, date: "2026-11-18" }); // latest of the day, not the sum
    expect(cards.jobs_to_apply).toEqual({ count: 18, date: "2026-11-18", url: "https://jobber.ikennaexcel21.workers.dev/p/abc" });
    expect(cards.open.hiring_replies).toBe(1);

    const visible = await repo.listInbox(UID, { visibleOnly: true });
    expect(visible.map((v) => v.kind)).toEqual(["hiring_reply"]); // Jobber mail is stored but hidden
    await repo.markInboxDone(UID, visible[0]!.id, true);
    expect((await todayCards(repo, UID, TZ, now)).open.hiring_replies).toBe(0);
  });

  it("without a model, unplaced mail is kept as other and doesn't notify", async () => {
    const repo = new MemoryRepo();
    const r = await syncInbox({ uid: UID, account: "personal", repo, gmail, timeZone: TZ, now: new Date("2026-11-18T20:00:00Z") });
    expect(r).toMatchObject({ added: 4, notify: 0, modelCalls: 0 });
  });
});

import { refreshReadState } from "./readState.js";
describe("refreshReadState", () => {
  it("keeps read mail that needs action open; archived mail and read info mail are done", async () => {
    const repo = new MemoryRepo();
    const base = { account: "work" as const, receivedAt: new Date().toISOString(), date: "2026-11-19", from: "a@startups.aws", fromName: "AWS", subject: "x", kind: "startup_program" as const, visible: true, notify: true, summary: "x", classifiedBy: "rule" as const };
    await repo.addInboxItemsIfNew(UID, [
      { ...base, id: "work:unread1", gmailId: "unread1" },
      { ...base, id: "work:read1", gmailId: "read1" },
      { ...base, id: "work:archived1", gmailId: "archived1" },
      { ...base, id: "work:info1", gmailId: "info1", notify: false, data: { actionOrDecision: false } },
    ]);
    const labels: Record<string, string[]> = { unread1: ["INBOX", "UNREAD"], read1: ["INBOX"], archived1: ["UNREAD"], info1: ["INBOX"] };
    const r = await refreshReadState({ uid: UID, account: "work", repo, gmail: { labels: async (id) => labels[id] ?? [] } });
    expect(r).toEqual({ checked: 4, done: 2, read: 1 });
    const items = await repo.listInbox(UID, {});
    expect(items.filter((i) => !i.doneAt).map((i) => i.id).sort()).toEqual(["work:read1", "work:unread1"]);
    expect(items.find((i) => i.id === "work:read1")?.readAt).toBeDefined();
  });
});

import { runTool } from "../tools/registry.js";
describe("email tools", () => {
  it("get_inbox lists open mail and read_email reads one", async () => {
    const repo = new MemoryRepo();
    await repo.addInboxItemsIfNew(UID, [{ id: "personal:abc123", account: "personal", gmailId: "abc123", receivedAt: new Date().toISOString(), date: "2026-11-19", from: "no-reply@email.openai.com", fromName: "OpenAI", subject: "Update on your Codex Ambassador application", kind: "hiring_reply", visible: true, notify: true, summary: "Rejected", classifiedBy: "model" }]);
    const ctx = { uid: UID, repo, timeZone: TZ, source: "chat" as const, readMail: async () => ({ from: "OpenAI", subject: "Update", date: "2026-11-12", text: "Thanks for applying. See https://x.y/z" }) };
    const list = (await runTool("get_inbox", { search: "codex" }, ctx)) as any;
    expect(list.items.map((i: any) => i.id)).toEqual(["personal:abc123"]);
    expect(await runTool("read_email", { id: "personal:abc123" }, ctx)).toMatchObject({ text: "Thanks for applying. See [link]" });
    expect(await runTool("read_email", { id: "bad" }, ctx)).toMatchObject({ error: expect.stringContaining("get_inbox") });
  });
});

describe("audit 7: sorting failures and backlogs", () => {
  const msg = (n: number, subject = `Question ${n}`) => ({ id: `m${n}`, internalDate: Date.parse("2026-11-18T10:00:00Z") + n * 1000, from: "Pat <pat@acme.com>", subject, text: "Hi, can you help?", threadId: `t${n}` });
  it("retries an email whose model call failed, and notifies when it turns out to need action", async () => {
    const repo = new MemoryRepo();
    const gmail = { search: async () => ["m1"], message: async () => msg(1, "Interview invite") };
    let fail = true;
    const judge = async () => { if (fail) throw new Error("throttled"); return '{"kind":"hiring_reply","action_needed":true,"summary":"Acme wants an interview"}'; };
    const notified: string[] = [];
    const onNotify = async (items: { id: string }[]) => { notified.push(...items.map((i) => i.id)); };
    const now = new Date("2026-11-18T20:00:00Z");
    await syncInbox({ uid: UID, account: "personal", repo, gmail, judge, timeZone: TZ, now, onNotify });
    expect((await repo.listInbox(UID, {}))[0]).toMatchObject({ kind: "other", retry: true });
    fail = false;
    const r = await syncInbox({ uid: UID, account: "personal", repo, gmail, judge, timeZone: TZ, now, onNotify });
    expect(r.reclassified).toBe(1);
    expect((await repo.listInbox(UID, {}))[0]).toMatchObject({ kind: "hiring_reply", notify: true, classifiedBy: "model" });
    expect((await repo.listInbox(UID, {}))[0]?.retry).toBeUndefined();
    expect(notified).toEqual(["personal:m1"]);
  });
  it("works through a backlog oldest first and only moves the cursor past mail it read", async () => {
    const repo = new MemoryRepo();
    const all = Array.from({ length: 450 }, (_, i) => i + 1); // 450 new messages
    const gmail = { search: async () => all.map((n) => `m${n}`).reverse(), message: async (id: string) => msg(Number(id.slice(1))) };
    const now = new Date("2026-11-18T20:00:00Z");
    const first = await syncInbox({ uid: UID, account: "personal", repo, gmail, timeZone: TZ, now });
    expect(first).toMatchObject({ added: 300, backlog: 150 });
    expect((await repo.getInboxSync(UID, "personal"))!.syncedThrough).toBe(Math.floor(msg(300).internalDate / 1000));
    const second = await syncInbox({ uid: UID, account: "personal", repo, gmail, timeZone: TZ, now });
    expect(second.added).toBe(150);
    expect(second.backlog).toBeUndefined();
  });
});
