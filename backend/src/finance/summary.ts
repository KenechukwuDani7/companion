/** Daily and range totals, worked out in code. */
import { naira, type Transaction } from "./types.js";

export interface FinanceSummary {
  from: string;
  to: string;
  spent: string;
  received: string;
  net: string;
  spent_kobo: number;
  received_kobo: number;
  /** Spending grouped by what it was for, largest first. */
  spending_by_category: { category: string; total: string; count: number }[];
  /** Income grouped by where it came from, largest first. */
  income_by_source: { source: string; category: string; total: string; count: number }[];
  /** Transactions with no category yet. The evening check-in asks about these. */
  uncategorized: { id: string; date: string; time?: string; direction: "in" | "out"; amount: string; amount_kobo: number; counterparty: string; source: Transaction["source"]; balance_change?: boolean; window?: string }[];
  transactions: { id: string; date: string; time?: string; direction: "in" | "out"; amount: string; counterparty: string; source: Transaction["source"]; category?: string }[];
  /** Kept but left out of every total above. */
  excluded: { id: string; date: string; time?: string; direction: "in" | "out"; amount: string; counterparty: string; source: Transaction["source"]; reason: string }[];
}

function groupBy<T>(xs: T[], key: (x: T) => string) {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
}
const sum = (xs: Transaction[]) => xs.reduce((s, t) => s + t.amountKobo, 0);

export function summarize(all: Transaction[], from: string, to: string, maxListed = 50): FinanceSummary {
  // A split balance change is replaced by its parts; excluded records are listed but not counted.
  const txs = all.filter((t) => !t.split && !t.excluded);
  const excluded = all.filter((t) => !t.split && t.excluded);
  const out = txs.filter((t) => t.direction === "out");
  const inc = txs.filter((t) => t.direction === "in");
  const spent = sum(out);
  const received = sum(inc);
  const byCat = [...groupBy(out, (t) => t.category ?? "uncategorized")]
    .map(([category, xs]) => ({ category, kobo: sum(xs), count: xs.length }))
    .sort((a, b) => b.kobo - a.kobo);
  const bySource = [...groupBy(inc, (t) => t.counterparty)]
    .map(([source, xs]) => ({ source, category: xs[0]!.category ?? "uncategorized", kobo: sum(xs), count: xs.length }))
    .sort((a, b) => b.kobo - a.kobo);
  const sorted = [...txs].sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`));
  const win = (t: Transaction) => t.window ? { window: `between ${t.window.after.date} ${t.window.after.time ?? ""} and ${t.window.before.date} ${t.window.before.time ?? ""}`.replace(/\s+/g, " ").trim() } : {};
  const row = (t: Transaction) => ({
    id: t.id, date: t.date, ...(t.time ? { time: t.time } : {}), direction: t.direction, amount: naira(t.amountKobo), amount_kobo: t.amountKobo,
    counterparty: t.counterparty, source: t.source, ...(t.source === "opay_balance" && !t.splitFrom ? { balance_change: true } : {}), ...win(t),
  });
  return {
    from, to,
    spent: naira(spent), received: naira(received), net: `${received - spent < 0 ? "-" : ""}${naira(Math.abs(received - spent))}`,
    spent_kobo: spent, received_kobo: received,
    spending_by_category: byCat.map(({ category, kobo, count }) => ({ category, total: naira(kobo), count })),
    income_by_source: bySource.map(({ source, category, kobo, count }) => ({ source, category, total: naira(kobo), count })),
    uncategorized: sorted.filter((t) => !t.category).map(row),
    transactions: sorted.slice(-maxListed).map((t) => ({ ...row(t), source: t.source, ...(t.category ? { category: t.category } : {}) })),
    excluded: excluded.map((t) => ({ ...row(t), source: t.source, reason: t.excluded!.reason })),
  };
}
