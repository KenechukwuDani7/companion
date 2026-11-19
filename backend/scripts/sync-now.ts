// Runs the OPay sync from this machine against the real Firestore (same code as POST /v1/finance/sync).
// Uses your gcloud login for Firestore and the Gmail secrets from Secret Manager. Nothing secret is printed.
//   npx tsx scripts/sync-now.ts
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Firestore } from "@google-cloud/firestore";
import { GoogleAuth, OAuth2Client } from "google-auth-library";
import { FirestoreRepo } from "../src/data/firestoreRepo.js";
import { GmailClient } from "../src/finance/gmail.js";
import { summarize } from "../src/finance/summary.js";
import { syncOpay } from "../src/finance/sync.js";

const PROJECT = "ichaka-companion";
const g = (args: string[]) => execFileSync("gcloud", [...args, "--project", PROJECT, "--quiet"]).toString().trim();
const uid = /request\.auth\.uid == "([A-Za-z0-9]+)"/.exec(readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8"))?.[1];
if (!uid) throw new Error("owner UID not found in firestore.rules");

// Firestore with your gcloud user token (no application-default credentials needed).
const oauth = new OAuth2Client();
oauth.setCredentials({ access_token: g(["auth", "print-access-token"]) });
const db = new Firestore({ projectId: PROJECT, auth: new GoogleAuth({ authClient: oauth }) } as never);
const client = JSON.parse(g(["secrets", "versions", "access", "latest", "--secret", "gmail-oauth-client"]));
const gmail = new GmailClient({ clientId: client.client_id, clientSecret: client.client_secret, refreshToken: g(["secrets", "versions", "access", "latest", "--secret", "gmail-token-personal"]) });
const repo = new FirestoreRepo(db);

const t0 = Date.now();
const r = await syncOpay({ uid, repo, gmail, timeZone: "Africa/Lagos" });
console.log(`sync: ${JSON.stringify(r)} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
const s = summarize(await repo.listTransactions(uid, "2026-11-01", "2026-11-30"), "2026-11-01", "2026-11-30");
console.log(`November so far: spent ${s.spent}, received ${s.received}, net ${s.net}`);
console.log("spending by category:", s.spending_by_category.map((c) => `${c.category} ${c.total} (${c.count})`).join(" | "));
console.log("income by source:", s.income_by_source.map((c) => `${c.source} ${c.total} (${c.count})`).join(" | "));
console.log(`waiting to be tagged or explained: ${s.uncategorized.length}`);
for (const u of s.uncategorized.filter((x) => x.window)) console.log(`  ${u.direction === "in" ? "+" : "-"}${u.amount}  ${u.window}`);
