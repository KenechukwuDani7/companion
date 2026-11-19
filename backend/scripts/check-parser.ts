// Parses every OPay transaction email since a date and reports how many parse, plus the balance gaps.
// Run: GMAIL_OAUTH_CLIENT=... GMAIL_TOKEN_PERSONAL=... npx tsx scripts/check-parser.ts [after-epoch]
import { GmailClient, gmailCredsFromEnv } from "../src/finance/gmail.js";
import { inferBalanceGaps, OPAY_QUERY, parseOpayEmail } from "../src/finance/opayParser.js";
import { naira, type Transaction } from "../src/finance/types.js";

const after = process.argv[2] ?? "1777593600"; // 1 May 2026
const g = new GmailClient(gmailCredsFromEnv()!);
const ids = await g.search(`${OPAY_QUERY} after:${after}`, 2000);
const parsed: Transaction[] = [];
const failed: string[] = [];
const refs = new Set<string>();
let dupes = 0;
let timeMismatch = 0;
for (const id of ids) {
  const m = await g.message(id);
  const p = parseOpayEmail(m, "Africa/Lagos");
  if (!p) { failed.push(`${id} ${m.subject}`); continue; }
  if (refs.has(p.id)) dupes++;
  refs.add(p.id);
  // Email arrival time vs the printed transaction time (minutes)
  const local = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(m.internalDate)).replace(",", "");
  if (Math.abs(Date.parse(`${local.replace(" ", "T")}:00Z`) - Date.parse(`${p.date}T${p.time}:00Z`)) > 10 * 60_000) timeMismatch++;
  parsed.push({ ...p, source: "opay_email", createdAt: "" });
}
console.log(`emails: ${ids.length}  parsed: ${parsed.length}  failed: ${failed.length}  duplicate refs: ${dupes}  time >10min off: ${timeMismatch}`);
for (const f of failed.slice(0, 10)) console.log("  FAILED", f);
const noBal = parsed.filter((p) => p.balanceAfterKobo === undefined).length;
console.log(`missing balance: ${noBal}`);
const months = new Map<string, { out: number; n: number }>();
for (const p of parsed) { const k = p.date.slice(0, 7); const e = months.get(k) ?? { out: 0, n: 0 }; e.out += p.amountKobo; e.n++; months.set(k, e); }
console.log("emailed spending by month:", [...months].sort().map(([k, v]) => `${k} ${naira(v.out)} (${v.n})`).join(" | "));
const gaps = inferBalanceGaps(parsed);
const inG = gaps.filter((x) => x.direction === "in"), outG = gaps.filter((x) => x.direction === "out");
console.log(`balance gaps: ${gaps.length}  in: ${inG.length} totalling ${naira(inG.reduce((s, x) => s + x.amountKobo, 0))}  out (no email): ${outG.length} totalling ${naira(outG.reduce((s, x) => s + x.amountKobo, 0))}`);
const nov = gaps.filter((x) => x.before.date >= "2026-11-01");
for (const x of nov) console.log(`  ${x.direction === "in" ? "IN " : "OUT"} ${naira(x.amountKobo).padStart(11)}  between ${x.after.date} ${x.after.time} and ${x.before.date} ${x.before.time}`);
const top = [...new Map(parsed.map((p) => [p.counterparty, 0])).keys()];
console.log(`distinct counterparties: ${top.length}`);
