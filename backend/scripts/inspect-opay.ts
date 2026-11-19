// Saves recent OPay emails as plain text in backend/.private/ (git-ignored) for writing the parser.
// Run: GMAIL_OAUTH_CLIENT=... GMAIL_TOKEN_PERSONAL=... npx tsx scripts/inspect-opay.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { GmailClient, gmailCredsFromEnv } from "../src/finance/gmail.js";

const g = new GmailClient(gmailCredsFromEnv()!);
const ids = await g.search("from:opay after:1793487600", 1000);
console.log("OPay emails since 1 Nov 2026:", ids.length);
const senders = new Map<string, number>();
const subjects = new Map<string, number>();
mkdirSync(".private/opay", { recursive: true });
for (const [i, id] of ids.entries()) {
  const m = await g.message(id);
  const sender = m.from.replace(/^.*</, "").replace(/>.*$/, "");
  senders.set(sender, (senders.get(sender) ?? 0) + 1);
  const subj = m.subject.replace(/\d[\d,.]*/g, "#");
  subjects.set(subj, (subjects.get(subj) ?? 0) + 1);
  if (i < 60) writeFileSync(`.private/opay/${String(i).padStart(3, "0")}-${id}.txt`, `FROM: ${m.from}\nSUBJECT: ${m.subject}\nDATE: ${new Date(m.internalDate).toISOString()}\n\n${m.text}\n`);
}
console.log("senders:", Object.fromEntries(senders));
console.log("subject patterns:", Object.fromEntries([...subjects].sort((a, b) => b[1] - a[1])));
