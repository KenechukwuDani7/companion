/**
 * Explaining a balance change: the user says what the money was, optionally split into parts
 * ("27k from the client and 2k airtime by USSD"). Parts must add up to the balance change; a small
 * remainder (up to ₦50) is filed automatically as interest (in) or fees/rounding (out).
 */
import { INCOME_CATEGORIES, LedgerConflictError, naira, SPEND_CATEGORIES, type Category, type FinanceRepo, type Transaction } from "./types.js";
export { LedgerConflictError };

export const REMAINDER_MAX_KOBO = 5_000; // ₦50

export interface Part {
  direction: "in" | "out";
  amountKobo: number;
  counterparty: string;
  category: Category;
  date?: string;
}

export class ExplainError extends Error {}

const signed = (p: { direction: "in" | "out"; amountKobo: number }) => (p.direction === "in" ? p.amountKobo : -p.amountKobo);
const label = (c: string) => c.replace(/_/g, " ");

export interface ExplainPlan { gap: Transaction; parts: Required<Part>[]; summary: string }

/** Validates and works out the final parts (including any remainder). Throws ExplainError. */
export async function planExplanation(repo: FinanceRepo, uid: string, gapId: string, parts: Part[]): Promise<ExplainPlan> {
  const gap = await repo.getTransaction(uid, gapId);
  if (!gap || gap.source !== "opay_balance" || gap.splitFrom) throw new ExplainError(`No balance change with id ${gapId}. Use an id from get_finances.`);
  if (!parts.length) throw new ExplainError("Give at least one part.");
  const lo = gap.window?.after.date ?? gap.date;
  const hi = gap.window?.before.date ?? gap.date;
  const out: Required<Part>[] = parts.map((p) => {
    const allowed: readonly string[] = p.direction === "out" ? SPEND_CATEGORIES : INCOME_CATEGORIES;
    if (!allowed.includes(p.category)) throw new ExplainError(`For ${p.direction === "out" ? "spending" : "income"} use one of: ${allowed.join(", ")}.`);
    const date = p.date ?? gap.date;
    if (date < lo || date > hi) throw new ExplainError(`${date} is outside this balance change (${lo} to ${hi}).`);
    return { ...p, counterparty: p.counterparty.trim(), date };
  });
  const diff = signed(gap) - out.reduce((s, p) => s + signed(p), 0);
  if (Math.abs(diff) > REMAINDER_MAX_KOBO) {
    throw new ExplainError(
      `The parts add up to ${signed(gap) - diff < 0 ? "-" : "+"}${naira(Math.abs(signed(gap) - diff))}, but the balance changed by ` +
      `${signed(gap) < 0 ? "-" : "+"}${naira(gap.amountKobo)}. ${naira(Math.abs(diff))} is unaccounted for.`,
    );
  }
  if (diff !== 0) {
    out.push(diff > 0
      ? { direction: "in", amountKobo: diff, counterparty: "OPay interest / rounding", category: "interest", date: gap.date }
      : { direction: "out", amountKobo: -diff, counterparty: "Fees / rounding", category: "other", date: gap.date });
  }
  const sign = gap.direction === "in" ? "+" : "-";
  const summary = `Explain ${sign}${naira(gap.amountKobo)} (${lo === hi ? lo : `${lo} to ${hi}`}): ` +
    out.map((p) => `${naira(p.amountKobo)} ${p.direction === "in" ? "from" : "on"} ${p.counterparty} (${label(p.category)})`).join("; ");
  return { gap, parts: out, summary };
}

/**
 * Replaces any earlier explanation of this balance change, all at once: if anything fails, or the balance
 * change was altered since the plan was made (a sync, another edit), nothing is written.
 */
export async function applyExplanation(repo: FinanceRepo, uid: string, plan: ExplainPlan, now: string): Promise<void> {
  const oldParts = (await repo.listTransactionsBySource(uid, "opay_balance", "2000-01-01")).filter((t) => t.splitFrom === plan.gap.id);
  const parts: Transaction[] = plan.parts.map((p, i) => ({
    id: `${plan.gap.id}-p${i + 1}`, date: p.date, direction: p.direction, amountKobo: p.amountKobo, counterparty: p.counterparty,
    category: p.category, categorySource: "user", source: "opay_balance", splitFrom: plan.gap.id, createdAt: now,
  }));
  const { category: _c, excluded: _e, ...rest } = plan.gap;
  const keep = new Set(parts.map((p) => p.id));
  await repo.writeTransactions(uid, {
    expect: { id: plan.gap.id, amountKobo: plan.gap.amountKobo, direction: plan.gap.direction },
    delete: oldParts.map((p) => p.id).filter((id) => !keep.has(id)),
    put: [...parts, { ...rest, split: true, categorySource: "user" }],
  });
}
