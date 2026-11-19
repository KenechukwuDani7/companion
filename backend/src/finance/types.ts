/** Money is stored in kobo (integer) so totals are exact. ₦1 = 100 kobo. */

export const SPEND_CATEGORIES = ["food", "transport", "data_airtime", "bills", "shopping", "family", "transfer_to_person", "other"] as const;
export const INCOME_CATEGORIES = ["salary", "client_business", "transfer_from_person", "refund", "interest", "other"] as const;
export type SpendCategory = (typeof SPEND_CATEGORIES)[number];
export type IncomeCategory = (typeof INCOME_CATEGORIES)[number];
export type Category = SpendCategory | IncomeCategory;

export interface Transaction {
  /** OPay transaction reference for email imports (dedupe key); random for manual entries. */
  id: string;
  date: string; // YYYY-MM-DD, user's timezone
  time?: string; // HH:MM
  direction: "in" | "out";
  amountKobo: number;
  /** Who the money went to (out) or came from (in), as OPay shows it. */
  counterparty: string;
  narration?: string;
  category?: Category;
  categorySource?: "auto" | "user";
  /** opay_balance = worked out from the balance in OPay emails (money that moved without an email). */
  source: "opay_email" | "opay_balance" | "manual";
  /** Balance OPay reported right after this transaction. */
  balanceAfterKobo?: number;
  /** Balance changes only: the window between the two emails, and the parts if the user split it. */
  window?: { after: { date: string; time?: string }; before: { date: string; time?: string } };
  /** Balance changes only: this entry was created from a split of the balance change with this id. */
  splitFrom?: string;
  /** Balance changes only: the user split it into parts (the parts count in totals, this entry doesn't). */
  split?: boolean;
  /** Kept but left out of totals (reimbursed, duplicate, moved to own account...). */
  excluded?: { reason: string; at: string };
  gmailMessageId?: string;
  createdAt: string;
}

export interface FinanceSyncState {
  /** Gmail search lower bound (epoch seconds) for the next sync. */
  syncedThrough: number;
  lastRunAt: string;
  lastImported: number;
  lastUnparsed: number;
  /** Last full rebuild of balance changes. */
  lastReconciledAt?: string;
}

export interface FinanceRepo {
  /** Inserts transactions whose id doesn't exist yet. Returns how many were new. */
  addTransactionsIfNew(uid: string, txs: Transaction[]): Promise<number>;
  listTransactions(uid: string, from: string, to: string): Promise<Transaction[]>;
  getTransaction(uid: string, id: string): Promise<Transaction | null>;
  setTransactionCategory(uid: string, id: string, category: Category, source: "auto" | "user"): Promise<void>;
  getFinanceSync(uid: string): Promise<FinanceSyncState | null>;
  setFinanceSync(uid: string, s: FinanceSyncState): Promise<void>;
  /** Creates or replaces one transaction. */
  putTransaction(uid: string, tx: Transaction): Promise<void>;
  deleteTransaction(uid: string, id: string): Promise<void>;
  /**
   * All-or-nothing ledger change. If `expect` is given, the change only happens while that record still has
   * the expected amount and direction (otherwise LedgerConflictError and nothing is written).
   */
  writeTransactions(uid: string, change: { put?: Transaction[]; delete?: string[]; expect?: { id: string; amountKobo: number; direction: "in" | "out" } }): Promise<void>;
  /** All transactions with this source on or after a date. */
  listTransactionsBySource(uid: string, source: Transaction["source"], from: string): Promise<Transaction[]>;
  /** Saved "this name is always X" rules from the user's own tagging. */
  getCategoryMemory(uid: string): Promise<Record<string, Category>>;
  rememberCategory(uid: string, counterpartyKey: string, category: Category): Promise<void>;
  tryLease(uid: string, key: string, ms: number): Promise<boolean>;
  releaseLease(uid: string, key: string): Promise<void>;
}

/** The record changed since the plan was made (a sync or another edit got there first). */
export class LedgerConflictError extends Error {}

export const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
