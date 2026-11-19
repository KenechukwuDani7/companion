/** First-guess categories from the counterparty name and narration. The user's own tags always win. */
import type { Category, Transaction } from "./types.js";

/** Normalised key for remembering "payments to this name are always X". */
export function counterpartyKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

const OUT_RULES: [RegExp, Category][] = [
  [/\b(mtn|airtel|glo|9mobile|etisalat|smile|spectranet|airtime|data bundle|data plan)\b/i, "data_airtime"],
  [/\b(ikedc|ekedc|aedc|phcn|electric|prepaid meter|dstv|gotv|startimes|showmax|netflix|spotify|lawma|water)\b/i, "bills"],
  [/\b(uber|bolt|indrive|taxify|rida|fuel|petrol|filling station|total energies|mobil|conoil|nnpc|oando|bus|keke|transport)\b/i, "transport"],
  [/\b(chowdeck|glovo|jumia food|heyfood|kfc|chicken republic|dominos|pizza|restaurant|eatery|kitchen|food|mr biggs|tantalizers|sweet sensation|bukka)\b/i, "food"],
  [/\b(jumia|konga|shoprite|spar|supermarket|mall|store|stores|market|pos)\b/i, "shopping"],
];

const IN_RULES: [RegExp, Category][] = [
  [/\b(salary|payroll|wages)\b/i, "salary"],
  [/\b(refund|reversal|reversed|cashback)\b/i, "refund"],
  [/\b(ltd|limited|enterprises|ventures|technologies|solutions|services|inc|llc|plc|stripe|paystack|flutterwave|payoneer|grey|chipper)\b/i, "client_business"],
];

/** Looks like a person's name (2–4 words, letters only), e.g. "CHIDI OKAFOR". */
const PERSON = /^[a-z]+(?: [a-z]+){1,3}$/i;

export function guessCategory(tx: Pick<Transaction, "direction" | "counterparty" | "narration">, memory: Record<string, Category> = {}): Category | undefined {
  const remembered = memory[counterpartyKey(tx.counterparty)];
  if (remembered) return remembered;
  const text = `${tx.counterparty} ${tx.narration ?? ""}`;
  for (const [re, cat] of tx.direction === "out" ? OUT_RULES : IN_RULES) if (re.test(text)) return cat;
  // A plain personal name is a guess, but a useful one; the evening check-in lets the user correct it.
  if (PERSON.test(tx.counterparty.trim())) return tx.direction === "out" ? "transfer_to_person" : "transfer_from_person";
  return undefined;
}
