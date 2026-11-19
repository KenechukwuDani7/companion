/**
 * OPay transaction email -> Transaction fields.
 *
 * Formats seen in the owner's inbox (May–Nov 2026), sender no-reply@opay-nigeria.com:
 *   "Transfer Successful": Your transfer of ₦X is successful. Your available balance is ₦Y.
 *       Name / Bank / Account Number / Amount / Transaction No. / Transaction Date
 *   "Payment Successful":  Your payment of ₦X is successful. Your available balance is ₦Y.
 *       Transaction No. / Merchant Name / Merchant Order Number / Transaction Date
 * OPay does not email money received; income is worked out from the balance (see inferBalanceGaps).
 * Anything that doesn't match exactly returns null, so nothing wrong is saved.
 */
import type { MailMessage } from "./gmail.js";
import { todayIn } from "../lib/time.js";
import type { Transaction } from "./types.js";

export type ParsedTx = Pick<Transaction, "id" | "date" | "time" | "direction" | "amountKobo" | "counterparty" | "narration" | "balanceAfterKobo">;

/** Gmail search that finds OPay transaction emails. */
export const OPAY_QUERY = 'from:no-reply@opay-nigeria.com subject:("Transfer Successful" OR "Payment Successful")';

const MONTHS: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };

/** "1,230.50" -> 123050 kobo. */
export function toKobo(s: string): number {
  const [whole, frac = ""] = s.replace(/,/g, "").split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

const field = (text: string, label: string) => new RegExp(`^${label}:\\s*\\n\\s*(.+?)\\s*$`, "m").exec(text)?.[1];

export function parseOpayEmail(msg: MailMessage, timeZone: string): ParsedTx | null {
  if (!/@opay-nigeria\.com>?$/i.test(msg.from.trim())) return null;
  const kind = /^Transfer Successful$/i.test(msg.subject.trim()) ? "transfer" : /^Payment Successful$/i.test(msg.subject.trim()) ? "payment" : null;
  if (!kind) return null;
  const t = msg.text;

  const amount = new RegExp(`Your ${kind} of\\s*₦\\s*([\\d,]+\\.\\d{2})\\s*is successful`, "i").exec(t)?.[1];
  const balance = /available balance is\s*₦\s*(-?[\d,]+\.\d{2})/i.exec(t)?.[1];
  const ref = /Transaction No\.:\s*\n\s*(\d{10,40})/i.exec(t)?.[1];
  const counterparty = kind === "transfer" ? field(t, "Name") : field(t, "Merchant Name");
  if (!amount || !ref || !counterparty) return null;

  // "Nov 17th, 2026 17:59:57" is Lagos time, as shown in the app.
  const d = /Transaction Date:\s*\n\s*([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) (\d{2}):(\d{2})(?::\d{2})?/.exec(t);
  const date = d && MONTHS[d[1]!] ? `${d[3]}-${MONTHS[d[1]!]}-${d[2]!.padStart(2, "0")}` : todayIn(timeZone, new Date(msg.internalDate)).date;
  const time = d ? `${d[4]}:${d[5]}` : new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(msg.internalDate));

  let narration: string;
  if (kind === "transfer") {
    const bank = field(t, "Bank");
    const acct = field(t, "Account Number")?.replace(/\D/g, "");
    narration = `Transfer${bank ? ` to ${bank}` : ""}${acct ? ` ****${acct.slice(-4)}` : ""}`;
  } else {
    narration = "Merchant payment";
  }

  return {
    id: ref, date, time, direction: "out", amountKobo: toKobo(amount), counterparty: counterparty.replace(/\s+/g, " "), narration,
    ...(balance ? { balanceAfterKobo: toKobo(balance.replace(/^-/, "")) * (balance.startsWith("-") ? -1 : 1) } : {}),
  };
}

/**
 * Money that moved without an email, worked out from the balance printed in consecutive emails.
 * Between email A (balance a) and the next email B (amount b, balance c): expected c = a - b.
 * c > a - b means money came in (income); c < a - b means money left without an email (airtime, data, fees...).
 * Income and unemailed spending in the same gap cancel out, so these are net amounts per gap.
 */
export interface BalanceGap {
  /** Stable id: derived from the email that closes the gap, so re-running finds the same gaps. */
  id: string;
  direction: "in" | "out";
  amountKobo: number;
  after: { date: string; time?: string }; // previous email
  before: { date: string; time?: string }; // email that revealed it
}

export function inferBalanceGaps(txs: Pick<Transaction, "id" | "date" | "time" | "amountKobo" | "balanceAfterKobo" | "source">[]): BalanceGap[] {
  const emails = txs
    .filter((t) => t.source === "opay_email")
    .sort((a, b) => `${a.date} ${a.time ?? ""} ${a.id}`.localeCompare(`${b.date} ${b.time ?? ""} ${b.id}`));
  const gaps: BalanceGap[] = [];
  let prev: (typeof emails)[number] | undefined;
  // Receipts with no balance printed still moved money: subtract them between the two balances around them.
  let knownDebits = 0;
  for (const cur of emails) {
    if (typeof cur.balanceAfterKobo !== "number") {
      if (prev) knownDebits += cur.amountKobo;
      continue;
    }
    if (!prev) { prev = cur; continue; }
    const diff = cur.balanceAfterKobo - (prev.balanceAfterKobo! - knownDebits - cur.amountKobo);
    const before = prev;
    prev = cur;
    knownDebits = 0;
    if (diff === 0) continue;
    gaps.push({
      id: `gap-${cur.id}`, direction: diff > 0 ? "in" : "out", amountKobo: Math.abs(diff),
      after: { date: before.date, ...(before.time ? { time: before.time } : {}) }, before: { date: cur.date, ...(cur.time ? { time: cur.time } : {}) },
    });
  }
  return gaps;
}
