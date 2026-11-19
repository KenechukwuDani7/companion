// Sorts the last 7 days of both inboxes into memory (nothing saved) and prints what would show and notify.
// Run: eval "$(aws configure export-credentials --format env)"; npx tsx scripts/inbox-dry-run.ts
import { execFileSync } from "node:child_process";
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { MemoryRepo } from "../src/data/memoryRepo.js";
import { GmailClient, GMAIL_ACCOUNTS } from "../src/finance/gmail.js";
import { bedrockJudge } from "../src/inbox/judge.js";
import { syncInbox } from "../src/inbox/sync.js";
import { todayCards } from "../src/inbox/today.js";

const g = (a: string[]) => execFileSync("gcloud", [...a, "--project", "ichaka-companion", "--quiet"]).toString().trim();
const c = JSON.parse(g(["secrets", "versions", "access", "latest", "--secret", "gmail-oauth-client"]));
const repo = new MemoryRepo();
const judge = bedrockJudge(new BedrockRuntimeClient({ region: "us-east-1", maxAttempts: 3 }), "zai.glm-4.7-flash");
for (const account of GMAIL_ACCOUNTS) {
  const gmail = new GmailClient({ clientId: c.client_id, clientSecret: c.client_secret, refreshToken: g(["secrets", "versions", "access", "latest", "--secret", `gmail-token-${account}`]) });
  const t0 = Date.now();
  const r = await syncInbox({ uid: "dry", account, repo, gmail, judge, timeZone: "Africa/Lagos" });
  console.log(`${account}: ${JSON.stringify(r)} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
const all = await repo.listInbox("dry", { limit: 1000 });
const by = new Map<string, { n: number; shown: number; notify: number }>();
for (const x of all) { const k = `${x.account}/${x.kind}`; const e = by.get(k) ?? { n: 0, shown: 0, notify: 0 }; e.n++; if (x.visible) e.shown++; if (x.notify) e.notify++; by.set(k, e); }
console.log("\nkind                        total  shown  notify");
for (const [k, e] of [...by].sort()) console.log(`${k.padEnd(28)}${String(e.n).padStart(5)}${String(e.shown).padStart(7)}${String(e.notify).padStart(8)}`);
console.log("\nWOULD NOTIFY:");
for (const x of all.filter((i) => i.notify)) console.log(`  [${x.account}] ${x.kind.padEnd(16)} ${x.date} ${x.fromName.slice(0, 24).padEnd(24)} ${x.summary.slice(0, 90)}`);
console.log("\nMODEL DECIDED (not notifying):");
for (const x of all.filter((i) => i.classifiedBy === "model" && !i.notify).slice(0, 25)) console.log(`  [${x.account}] ${x.kind.padEnd(16)} ${x.fromName.slice(0, 24).padEnd(24)} ${x.subject.slice(0, 70)}`);
console.log("\nTODAY CARDS:", JSON.stringify(await todayCards(repo, "dry", "Africa/Lagos")));
