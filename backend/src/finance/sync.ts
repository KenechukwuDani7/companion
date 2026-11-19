/**
 * Imports new OPay transaction emails, then rebuilds "balance changes": money that moved without an email
 * (money received, USSD payments, airtime and data), worked out from the balance printed in each email.
 * Safe to run any time: emails are keyed by OPay's reference, balance changes by the email that revealed them.
 */
import { counterpartyKey, guessCategory } from "./categorize.js";
import type { GmailClient, MailMessage } from "./gmail.js";
import { inferBalanceGaps, OPAY_QUERY, parseOpayEmail, type ParsedTx } from "./opayParser.js";
import type { FinanceRepo, Transaction } from "./types.js";

/** First sync starts here (00:00 on 1 Nov 2026 in Lagos, UTC+1). */
export const FIRST_SYNC_EPOCH = Date.parse("2026-10-31T23:00:00Z") / 1000;
export const FIRST_SYNC_DATE = "2026-11-01";
/** Re-read a day of overlap each time so late-arriving emails are not missed; duplicates are skipped. */
const OVERLAP_S = 86_400;
/** Money in below this is treated as OPay interest. */
export const INTEREST_MAX_KOBO = 2_000; // ₦20
export const BALANCE_CHANGE_NAME = "Balance change (no email)";

export interface SyncResult {
  scanned: number;
  imported: number;
  unparsed: number;
  unparsedIds: string[];
  balanceChanges: { added: number; updated: number; removed: number };
}

type Gmail = Pick<GmailClient, "search" | "message">;

export async function syncOpay(opts: {
  uid: string; repo: FinanceRepo; gmail: Gmail; timeZone: string; now?: Date;
  parse?: (m: MailMessage, tz: string) => ParsedTx | null;
}): Promise<SyncResult> {
  const { uid, repo, gmail, timeZone } = opts;
  const parse = opts.parse ?? parseOpayEmail;
  const now = (opts.now ?? new Date()).toISOString();
  const state = await repo.getFinanceSync(uid);
  const after = Math.max(FIRST_SYNC_EPOCH, (state?.syncedThrough ?? FIRST_SYNC_EPOCH) - OVERLAP_S);
  const ids = await gmail.search(`${OPAY_QUERY} after:${Math.floor(after)}`, 1000);
  // First run: also import the last email before the start, so the first balance change can be worked out.
  if (!state) ids.push(...(await gmail.search(`${OPAY_QUERY} before:${Math.floor(FIRST_SYNC_EPOCH)}`, 1)));

  const memory = await repo.getCategoryMemory(uid);
  const txs: Transaction[] = [];
  const unparsedIds: string[] = [];
  let newest = after;
  for (const id of ids) {
    const msg = await gmail.message(id);
    newest = Math.max(newest, Math.floor(msg.internalDate / 1000));
    const p = parse(msg, timeZone);
    if (!p) { unparsedIds.push(id); continue; }
    const category = guessCategory(p, memory);
    txs.push({ ...p, source: "opay_email", gmailMessageId: id, createdAt: now, ...(category ? { category, categorySource: "auto" as const } : {}) });
  }
  const imported = await repo.addTransactionsIfNew(uid, txs);
  const balanceChanges = await reconcileBalanceChanges(repo, uid, now);
  await repo.setFinanceSync(uid, { syncedThrough: newest, lastRunAt: now, lastImported: imported, lastUnparsed: unparsedIds.length });
  return { scanned: ids.length, imported, unparsed: unparsedIds.length, unparsedIds: unparsedIds.slice(0, 20), balanceChanges };
}

/** Is this balance change fixed by the user (tagged or split)? Then sync never changes it. */
const userOwned = (t: Transaction) => t.categorySource === "user" || Boolean(t.split);

export async function reconcileBalanceChanges(repo: FinanceRepo, uid: string, now: string) {
  const emails = await repo.listTransactionsBySource(uid, "opay_email", "2000-01-01");
  const gaps = inferBalanceGaps(emails).filter((g) => g.before.date >= FIRST_SYNC_DATE);
  const existing = new Map(
    (await repo.listTransactionsBySource(uid, "opay_balance", "2000-01-01")).filter((t) => !t.splitFrom).map((t) => [t.id, t]),
  );
  let added = 0, updated = 0, removed = 0;
  for (const g of gaps) {
    const e = existing.get(g.id);
    existing.delete(g.id);
    if (e && (userOwned(e) || (e.amountKobo === g.amountKobo && e.direction === g.direction))) continue;
    const interest = g.direction === "in" && g.amountKobo < INTEREST_MAX_KOBO;
    await repo.putTransaction(uid, {
      id: g.id, date: g.before.date, ...(g.before.time ? { time: g.before.time } : {}), direction: g.direction, amountKobo: g.amountKobo,
      counterparty: interest ? "OPay interest" : BALANCE_CHANGE_NAME, source: "opay_balance", window: { after: g.after, before: g.before },
      createdAt: e?.createdAt ?? now, ...(interest ? { category: "interest" as const, categorySource: "auto" as const } : {}),
    });
    if (e) updated++; else added++;
  }
  // Balance changes that no longer exist (a late email filled the gap), unless the user already explained them.
  for (const e of existing.values()) {
    if (userOwned(e)) continue;
    await repo.deleteTransaction(uid, e.id);
    removed++;
  }
  return { added, updated, removed };
}

/** User tags an emailed transaction: save it and remember the name for next time. */
export async function tagTransaction(repo: FinanceRepo, uid: string, id: string, category: Transaction["category"] & string): Promise<boolean> {
  const tx = await repo.getTransaction(uid, id);
  if (!tx) return false;
  await repo.setTransactionCategory(uid, id, category, "user");
  if (tx.source === "opay_email") await repo.rememberCategory(uid, counterpartyKey(tx.counterparty), category);
  return true;
}
