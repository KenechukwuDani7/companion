import { describe, expect, it } from "vitest";
import { MemoryRepo } from "../data/memoryRepo.js";
import { NOW, TZ, UID } from "../test/fixtures.js";
import { applyProposal, runTool, type ToolContext } from "../tools/registry.js";
import { counterpartyKey, guessCategory } from "./categorize.js";
import { htmlToText, type MailMessage } from "./gmail.js";
import { summarize } from "./summary.js";
import { FIRST_SYNC_EPOCH, syncOpay, tagTransaction } from "./sync.js";
import { OPAY_QUERY } from "./opayParser.js";
import type { Transaction } from "./types.js";

const tx = (p: Partial<Transaction>): Transaction => ({
  id: p.id ?? Math.random().toString(36).slice(2), date: "2026-11-15", direction: "out", amountKobo: 100_000, counterparty: "X",
  source: "opay_email", createdAt: NOW.toISOString(), ...p,
});

describe("categorize", () => {
  it("guesses from names and remembers the user's tags", () => {
    expect(guessCategory({ direction: "out", counterparty: "MTN NIGERIA" })).toBe("data_airtime");
    expect(guessCategory({ direction: "out", counterparty: "BOLT TECHNOLOGY" })).toBe("transport");
    expect(guessCategory({ direction: "out", counterparty: "CHIDI OKAFOR" })).toBe("transfer_to_person");
    expect(guessCategory({ direction: "in", counterparty: "ACME SOLUTIONS LTD" })).toBe("client_business");
    expect(guessCategory({ direction: "in", counterparty: "Chidi Okafor" })).toBe("transfer_from_person");
    expect(guessCategory({ direction: "out", counterparty: "XYZ 0123" })).toBeUndefined();
    expect(guessCategory({ direction: "out", counterparty: "CHIDI OKAFOR" }, { [counterpartyKey("Chidi  Okafor")]: "food" })).toBe("food");
  });
});

describe("summarize", () => {
  it("totals exactly in kobo and groups spending and income", () => {
    const s = summarize([
      tx({ amountKobo: 450_050, category: "food", time: "13:00" }),
      tx({ amountKobo: 120_000, category: "food", time: "09:00" }),
      tx({ amountKobo: 300_000, time: "18:00" }),
      tx({ direction: "in", amountKobo: 5_000_000, counterparty: "ACME LTD", category: "client_business" }),
    ], "2026-11-15", "2026-11-15");
    expect(s.spent).toBe("₦8,700.5");
    expect(s.received).toBe("₦50,000");
    expect(s.net).toBe("₦41,299.5");
    expect(s.spending_by_category).toEqual([{ category: "food", total: "₦5,700.5", count: 2 }, { category: "uncategorized", total: "₦3,000", count: 1 }]);
    expect(s.income_by_source[0]).toMatchObject({ source: "ACME LTD", total: "₦50,000" });
    expect(s.uncategorized).toHaveLength(1);
    expect(s.transactions.map((t) => t.time)).toEqual([undefined, "09:00", "13:00", "18:00"]);
  });
});

describe("htmlToText", () => {
  it("keeps line breaks and decodes the naira sign", () => {
    expect(htmlToText("<p>Amount</p><p>&#8358;5,000.00</p><style>x{}</style>")).toBe("Amount\n₦5,000.00");
  });
});

function fakeGmail(msgs: MailMessage[]) {
  const queries: string[] = [];
  return {
    queries,
    // "before:" is the first-run anchor search; these fakes have nothing before the start.
    search: async (q: string) => { queries.push(q); return q.includes("before:") ? [] : msgs.map((m) => m.id); },
    message: async (id: string) => msgs.find((m) => m.id === id)!,
  };
}
const mail = (id: string, ms: number): MailMessage => ({ id, internalDate: ms, from: "OPay <no-reply@opay.example>", subject: "Transaction", text: `ref ${id}` });

describe("syncOpay", () => {
  it("imports parsed emails once, counts unparsed ones, and moves the window forward", async () => {
    const repo = new MemoryRepo();
    const msgs = [mail("a", Date.parse("2026-11-15T10:00:00Z")), mail("b", Date.parse("2026-11-15T12:00:00Z")), mail("junk", Date.parse("2026-11-15T13:00:00Z"))];
    // Stand-in parser for the test; the real one is written from real emails.
    const parse = (m: MailMessage) => m.id === "junk" ? null : { id: `REF-${m.id}`, date: "2026-11-15", direction: "out" as const, amountKobo: 250_000, counterparty: "MTN NIGERIA" };
    {
      const gmail = fakeGmail(msgs);
      const first = await syncOpay({ uid: UID, repo, gmail, timeZone: TZ, now: NOW, parse });
      expect(first).toMatchObject({ scanned: 3, imported: 2, unparsed: 1, unparsedIds: ["junk"] });
      expect(gmail.queries[0]).toBe(`${OPAY_QUERY} after:${FIRST_SYNC_EPOCH}`);
      const again = await syncOpay({ uid: UID, repo, gmail, timeZone: TZ, now: NOW, parse });
      expect(again.imported).toBe(0); // no duplicates
      expect(gmail.queries[1]).toBe(`${OPAY_QUERY} before:${FIRST_SYNC_EPOCH}`); // first-run anchor
      const after = Number(gmail.queries[2]!.split("after:")[1]);
      expect(after).toBe(Math.floor(Date.parse("2026-11-15T13:00:00Z") / 1000) - 86_400);
      const saved = await repo.listTransactions(UID, "2026-11-15", "2026-11-15");
      expect(saved.map((t) => [t.id, t.category, t.categorySource])).toEqual([["REF-a", "data_airtime", "auto"], ["REF-b", "data_airtime", "auto"]]);
    }
  });

  it("emails that don't parse are not saved", async () => {
    const repo = new MemoryRepo();
    const r = await syncOpay({ uid: UID, repo, gmail: fakeGmail([mail("x", Date.now())]), timeZone: TZ, now: NOW });
    expect(r).toMatchObject({ imported: 0, unparsed: 1 });
  });
});

describe("finance tools", () => {
  const seed = () => new MemoryRepo().seed(UID, {
    transactions: [
      tx({ id: "T1", counterparty: "CHIDI OKAFOR", amountKobo: 300_000 }),
      tx({ id: "T2", direction: "in", counterparty: "ACME LTD", amountKobo: 5_000_000, category: "client_business" }),
    ],
  });
  const ctx = (repo: MemoryRepo): ToolContext => ({ uid: UID, repo, timeZone: TZ, source: "chat", now: NOW });

  it("get_finances returns totals for today", async () => {
    const r = (await runTool("get_finances", { from: "today" }, ctx(seed()))) as any;
    expect(r).toMatchObject({ from: "2026-11-15", to: "2026-11-15", spent: "₦3,000", received: "₦50,000", opay_last_synced: "never" });
    expect(r.uncategorized.map((t: any) => t.id)).toEqual(["T1"]);
  });

  it("tag_transaction proposes, then applying saves it and remembers the name", async () => {
    const repo = seed();
    const r = (await runTool("tag_transaction", { transaction_id: "T1", category: "transport" }, ctx(repo))) as any;
    expect(r.summary).toBe("Mark ₦3,000 to CHIDI OKAFOR on 2026-11-15 as transport");
    expect((await repo.getTransaction(UID, "T1"))?.category).toBeUndefined();
    await applyProposal(r.proposal_id, ctx(repo));
    expect(await repo.getTransaction(UID, "T1")).toMatchObject({ category: "transport", categorySource: "user" });
    expect(await repo.getCategoryMemory(UID)).toEqual({ "chidi okafor": "transport" });
  });

  it("rejects a spending category on income, and unknown ids", async () => {
    expect(await runTool("tag_transaction", { transaction_id: "T2", category: "food" }, ctx(seed()))).toMatchObject({ error: expect.stringContaining("For income use one of") });
    expect(await runTool("tag_transaction", { transaction_id: "nope", category: "food" }, ctx(seed()))).toMatchObject({ error: expect.stringContaining("No transaction") });
  });

  it("log_transaction records cash after Apply", async () => {
    const repo = seed();
    const r = (await runTool("log_transaction", { direction: "out", amount_naira: 4000, counterparty: "fuel station", category: "transport", date: "yesterday" }, ctx(repo))) as any;
    expect(r.summary).toBe("Record spent ₦4,000 on fuel station (transport) on 2026-11-14");
    await applyProposal(r.proposal_id, ctx(repo));
    const y = await repo.listTransactions(UID, "2026-11-14", "2026-11-14");
    expect(y).toHaveLength(1);
    expect(y[0]).toMatchObject({ source: "manual", amountKobo: 400_000, category: "transport" });
  });

  it("tagTransaction does not remember names for manual entries", async () => {
    const repo = new MemoryRepo().seed(UID, { transactions: [tx({ id: "M1", source: "manual", counterparty: "Mama Put" })] });
    await tagTransaction(repo, UID, "M1", "food");
    expect(await repo.getCategoryMemory(UID)).toEqual({});
  });
});

import { inferBalanceGaps, parseOpayEmail, toKobo } from "./opayParser.js";

// Same layout as OPay's emails (HTML converted to text), with made-up names and numbers.
const transferEmail = (amount: string, balance: string, ref: string, date: string): MailMessage => ({
  id: `m-${ref}`, internalDate: Date.parse("2026-11-17T16:59:57Z"), from: "OPay <no-reply@opay-nigeria.com>", subject: "Transfer Successful",
  text: `Payment Successful\nDear TEST USER ,\nYour transfer of\n₦${amount}\nis successful.\nYour available balance is\n₦${balance} .\nTransfer Details:\nName:\nJOHN  DOE TEST\nBank:\nOPay\nAccount Number:\n1234567890\nAmount:\n₦${amount}\nTransaction No.:\n${ref}\nTransaction Date:\n${date}\nFor further enquiries, please contact our customer`,
});
const paymentEmail: MailMessage = {
  id: "m-pay", internalDate: Date.parse("2026-11-14T16:29:53Z"), from: "OPay <no-reply@opay-nigeria.com>", subject: "Payment Successful",
  text: "Payment Successful\nDear TEST USER ,\nYour payment of\n₦1,230.50\nis successful.\nYour available balance is\n₦48,869.81 .\nPayment Details:\nTransaction No.:\n261114140300000000000001\nMerchant Name:\nEaseMoni+\nMerchant Order Number:\n261114913000000000000002\nTransaction Date:\nNov 14th, 2026 17:29:53\nFor further",
};

describe("parseOpayEmail", () => {
  it("reads a transfer", () => {
    expect(parseOpayEmail(transferEmail("1,000.00", "32,403.93", "261117010100000000000009", "Nov 17th, 2026 17:59:57"), TZ)).toEqual({
      id: "261117010100000000000009", date: "2026-11-17", time: "17:59", direction: "out", amountKobo: 100_000,
      counterparty: "JOHN DOE TEST", narration: "Transfer to OPay ****7890", balanceAfterKobo: 3_240_393,
    });
  });

  it("reads a merchant payment, with kobo", () => {
    expect(parseOpayEmail(paymentEmail, TZ)).toMatchObject({ id: "261114140300000000000001", date: "2026-11-14", time: "17:29", amountKobo: 123_050, counterparty: "EaseMoni+", balanceAfterKobo: 4_886_981 });
  });

  it("rejects promos, other senders and anything incomplete", () => {
    expect(parseOpayEmail({ ...paymentEmail, subject: "🎁Your next discount could be Waiting!" }, TZ)).toBeNull();
    expect(parseOpayEmail({ ...paymentEmail, from: "Fake <no-reply@opay-nigeria.com.evil.io>" }, TZ)).toBeNull();
    expect(parseOpayEmail({ ...paymentEmail, text: paymentEmail.text.replace(/Transaction No\.:\n\d+/, "") }, TZ)).toBeNull();
  });

  it("parses naira amounts exactly", () => {
    expect([toKobo("0.09"), toKobo("1,230.5"), toKobo("49,690.27"), toKobo("2,000")]).toEqual([9, 123_050, 4_969_027, 200_000]);
  });
});

describe("inferBalanceGaps", () => {
  const t = (id: string, time: string, amount: number, balance: number) =>
    ({ id, date: "2026-11-17", time, amountKobo: amount, balanceAfterKobo: balance, source: "opay_email" as const });
  it("finds money in and unemailed money out between emails", () => {
    const gaps = inferBalanceGaps([
      t("A", "08:00", 100_000, 1_000_000),
      t("B", "09:00", 200_000, 800_000),   // 1,000,000 - 200,000 = 800,000: no gap
      t("C", "12:00", 100_000, 1_200_000), // expected 700,000, got 1,200,000: ₦5,000 came in
      t("D", "18:00", 100_000, 1_090_000), // expected 1,100,000, got 1,090,000: ₦100 left without an email
    ]);
    expect(gaps).toEqual([
      { id: "gap-C", direction: "in", amountKobo: 500_000, after: { date: "2026-11-17", time: "09:00" }, before: { date: "2026-11-17", time: "12:00" } },
      { id: "gap-D", direction: "out", amountKobo: 10_000, after: { date: "2026-11-17", time: "12:00" }, before: { date: "2026-11-17", time: "18:00" } },
    ]);
  });
});

import { applyExplanation, planExplanation } from "./explain.js";
import { reconcileBalanceChanges } from "./sync.js";

describe("balance changes", () => {
  const email = (id: string, date: string, time: string, amount: number, balance: number): Transaction =>
    tx({ id, date, time, amountKobo: amount, balanceAfterKobo: balance, counterparty: "SOMEONE" });
  const seeded = () => new MemoryRepo().seed(UID, { transactions: [
    email("E0", "2026-10-31", "21:00", 100_000, 1_000_000),
    email("E1", "2026-11-02", "12:30", 100_000, 900_000),   // no change
    email("E2", "2026-11-06", "09:43", 100_000, 3_300_036), // +₦25,000.36 came in between 2 and 6 Nov
    email("E3", "2026-11-07", "10:00", 100_000, 3_200_045), // +₦0.09 interest
  ] });

  it("creates balance changes with windows, and files tiny ones as interest", async () => {
    const repo = seeded();
    expect(await reconcileBalanceChanges(repo, UID, NOW.toISOString())).toEqual({ added: 2, updated: 0, removed: 0 });
    const gaps = await repo.listTransactionsBySource(UID, "opay_balance", "2000-01-01");
    expect(gaps.find((g) => g.id === "gap-E2")).toMatchObject({ direction: "in", amountKobo: 2_500_036, date: "2026-11-06", counterparty: "Balance change (no email)", window: { after: { date: "2026-11-02" } } });
    expect(gaps.find((g) => g.id === "gap-E2")?.category).toBeUndefined();
    expect(gaps.find((g) => g.id === "gap-E3")).toMatchObject({ amountKobo: 9, category: "interest", counterparty: "OPay interest" });
    expect(await reconcileBalanceChanges(repo, UID, NOW.toISOString())).toEqual({ added: 0, updated: 0, removed: 0 });
  });

  it("a late email that fills the gap removes or shrinks untagged changes", async () => {
    const repo = seeded();
    await reconcileBalanceChanges(repo, UID, NOW.toISOString());
    // A late email (a ₦1,000 transfer on 4 Nov) shows the money arrived before it: the change moves to the new window.
    await repo.addTransactionsIfNew(UID, [email("E1b", "2026-11-04", "08:00", 100_000, 3_400_036)]);
    expect(await reconcileBalanceChanges(repo, UID, NOW.toISOString())).toEqual({ added: 1, updated: 0, removed: 1 });
    const gaps = await repo.listTransactionsBySource(UID, "opay_balance", "2000-01-01");
    expect(gaps.find((g) => g.id === "gap-E1b")).toMatchObject({ direction: "in", amountKobo: 2_600_036, window: { after: { date: "2026-11-02" }, before: { date: "2026-11-04" } } });
    expect(gaps.find((g) => g.id === "gap-E2")).toBeUndefined();
  });

  it("splits a change into parts that must add up, filing the kobo remainder as interest", async () => {
    const repo = seeded();
    await reconcileBalanceChanges(repo, UID, NOW.toISOString());
    await expect(planExplanation(repo, UID, "gap-E2", [{ direction: "in", amountKobo: 2_000_000, counterparty: "ACME", category: "client_business" }]))
      .rejects.toThrow(/₦5,000.36 is unaccounted for/);
    const plan = await planExplanation(repo, UID, "gap-E2", [
      { direction: "in", amountKobo: 2_700_000, counterparty: "ACME", category: "client_business", date: "2026-11-03" },
      { direction: "out", amountKobo: 200_000, counterparty: "airtime (USSD)", category: "data_airtime" },
    ]);
    expect(plan.summary).toBe("Explain +₦25,000.36 (2026-11-02 to 2026-11-06): ₦27,000 from ACME (client business); ₦2,000 on airtime (USSD) (data airtime); ₦0.36 from OPay interest / rounding (interest)");
    await applyExplanation(repo, UID, plan, NOW.toISOString());
    const s = summarize(await repo.listTransactions(UID, "2026-11-01", "2026-11-30"), "2026-11-01", "2026-11-30");
    expect(s.received).toBe("₦27,000.45"); // 27,000 + 0.36 + 0.09 interest
    expect(s.income_by_source[0]).toMatchObject({ source: "ACME", total: "₦27,000" });
    expect(s.uncategorized.map((u) => u.id)).not.toContain("gap-E2");
    // Re-sync never touches an explained change
    expect(await reconcileBalanceChanges(repo, UID, NOW.toISOString())).toEqual({ added: 0, updated: 0, removed: 0 });
    // Explaining again replaces the old parts
    await applyExplanation(repo, UID, await planExplanation(repo, UID, "gap-E2", [{ direction: "in", amountKobo: 2_500_036, counterparty: "Mum", category: "transfer_from_person" }]), NOW.toISOString());
    const parts = (await repo.listTransactionsBySource(UID, "opay_balance", "2000-01-01")).filter((t) => t.splitFrom === "gap-E2");
    expect(parts.map((p) => p.counterparty)).toEqual(["Mum"]);
  });

  it("rejects dates outside the window and spending categories on money in", async () => {
    const repo = seeded();
    await reconcileBalanceChanges(repo, UID, NOW.toISOString());
    await expect(planExplanation(repo, UID, "gap-E2", [{ direction: "in", amountKobo: 2_500_036, counterparty: "X", category: "client_business", date: "2026-11-09" }])).rejects.toThrow(/outside this balance change/);
    await expect(planExplanation(repo, UID, "gap-E2", [{ direction: "in", amountKobo: 2_500_036, counterparty: "X", category: "food" }])).rejects.toThrow(/For income use one of/);
  });
});

import { gmailAccountsFromEnv } from "./gmail.js";
describe("gmailAccountsFromEnv", () => {
  it("reads each linked inbox, and the old single-token variable as personal", () => {
    const client = JSON.stringify({ client_id: "id", client_secret: "s" });
    expect(Object.keys(gmailAccountsFromEnv({ GMAIL_OAUTH_CLIENT: client, GMAIL_TOKEN_PERSONAL: "p", GMAIL_TOKEN_WORK: "w" }))).toEqual(["personal", "work"]);
    expect(gmailAccountsFromEnv({ GMAIL_OAUTH_CLIENT: client, GMAIL_REFRESH_TOKEN: "old" }).personal?.refreshToken).toBe("old");
    expect(gmailAccountsFromEnv({ GMAIL_TOKEN_WORK: "w" })).toEqual({});
  });
});

import { GmailClient } from "./gmail.js";
describe("GmailClient network retries", () => {
  it("retries a failed connection, then succeeds", async () => {
    let calls = 0;
    const flaky = (async (url: any) => {
      calls++;
      if (calls === 1) throw new TypeError("fetch failed");
      if (String(url).includes("oauth2")) return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
      return new Response(JSON.stringify({ messages: [{ id: "a" }] }));
    }) as typeof fetch;
    const g = new GmailClient({ clientId: "c", clientSecret: "s", refreshToken: "r" }, flaky);
    expect(await g.search("x")).toEqual(["a"]);
    expect(calls).toBe(3); // token (fail, retry) + search
  });
});

describe("GmailClient.historyAdded", () => {
  const client = (pages: unknown[], seen: URL[]) => {
    let i = 0;
    const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input));
      if (url.hostname === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
      seen.push(url);
      return new Response(JSON.stringify(pages[i++]));
    }) as typeof fetch;
    return new GmailClient({ clientId: "c", clientSecret: "s", refreshToken: "r" }, fetchFn);
  };
  it("lists messages whose read or inbox label changed, across pages, and asks for all three change types", async () => {
    const seen: URL[] = [];
    const g = client([
      { historyId: "20", nextPageToken: "p2", history: [
        { labelsRemoved: [{ message: { id: "a" }, labelIds: ["UNREAD"] }] },
        { labelsAdded: [{ message: { id: "b" }, labelIds: ["STARRED"] }] },
      ] },
      { historyId: "21", history: [{ labelsRemoved: [{ message: { id: "c" }, labelIds: ["INBOX"] }] }, { messagesAdded: [{ message: { id: "s", labelIds: ["SENT"] } }] }] },
    ], seen);
    expect(await g.historyAdded("10")).toEqual({ added: false, historyId: "21", changed: ["a", "c"] });
    expect(seen[0]!.searchParams.getAll("historyTypes")).toEqual(["messageAdded", "labelAdded", "labelRemoved"]);
    expect(seen[1]!.searchParams.get("pageToken")).toBe("p2");
  });
  it("reports new inbox mail", async () => {
    const g = client([{ historyId: "30", history: [{ messagesAdded: [{ message: { id: "n", labelIds: ["INBOX", "UNREAD"] } }] }] }], []);
    expect(await g.historyAdded("10")).toMatchObject({ added: true, historyId: "30" });
  });
});
