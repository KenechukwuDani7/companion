/**
 * One-off tasks, run as the Cloud Run job `companion-ops` with the same service account and AWS role as the API.
 * Run from a laptop with only a Google login:  scripts/ops.sh <task>
 *
 *   inbox-dry-run   sort the last 7 days of both inboxes in memory and print a summary (saves nothing)
 *   sync            read new mail in both inboxes and OPay into Firestore (same as POST /v1/sync)
 *   bench-hard [models] [runs]   harder assistant benchmark on sample data (models comma-separated)
 */
import { PRICES, runHardBench } from "./bench/hard.js";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { awsCredentials, awsIdentity, chatClient } from "./aws.js";
import { FirestoreRepo } from "./data/firestoreRepo.js";
import { MemoryRepo } from "./data/memoryRepo.js";
import type { Repo } from "./data/types.js";
import { GmailClient, gmailAccountsFromEnv, GMAIL_ACCOUNTS } from "./finance/gmail.js";
import { syncOpay } from "./finance/sync.js";
import { bedrockJudge } from "./inbox/judge.js";
import { syncInbox } from "./inbox/sync.js";
import { todayCards } from "./inbox/today.js";

const out = (message: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ severity: "INFO", ...extra, message }));

const task = process.argv[2] ?? "help";
const region = process.env.AWS_REGION ?? "us-east-1";
const tz = process.env.TIMEZONE ?? "Africa/Lagos";
const uid = process.env.OWNER_UID;
if (!uid || uid === "pending") throw new Error("OWNER_UID not set");

const credentials = awsCredentials();
out("ops start", { task, aws: await awsIdentity(region, credentials) });
const judge = bedrockJudge(chatClient(region, credentials), process.env.CHAT_MODEL_ID ?? "us.moonshotai.kimi-k3.1");
const inboxes = Object.fromEntries(Object.entries(gmailAccountsFromEnv()).map(([a, c]) => [a, new GmailClient(c)]));

async function syncAll(repo: Repo, opay: boolean) {
  for (const account of GMAIL_ACCOUNTS) {
    const gmail = inboxes[account];
    if (!gmail) { out("inbox not linked", { account }); continue; }
    const t0 = Date.now();
    out("inbox synced", { result: await syncInbox({ uid: uid!, account, repo, gmail, judge, timeZone: tz }), seconds: Math.round((Date.now() - t0) / 1000) });
  }
  if (opay && inboxes.personal) out("opay synced", { result: await syncOpay({ uid: uid!, repo, gmail: inboxes.personal, timeZone: tz }) });
}

async function summary(repo: Repo) {
  const all = await repo.listInbox(uid!, { limit: 2000 });
  const kinds: Record<string, { total: number; shown: number; notify: number; model: number; failed: number }> = {};
  for (const x of all) {
    const k = (kinds[`${x.account}/${x.kind}`] ??= { total: 0, shown: 0, notify: 0, model: 0, failed: 0 });
    k.total++; if (x.visible) k.shown++; if (x.notify) k.notify++;
    if (x.classifiedBy === "model") k.model++; if (x.classifiedBy === "default") k.failed++;
  }
  out("by kind", { kinds });
  out("would notify", { items: all.filter((i) => i.notify).map((i) => `[${i.account}] ${i.kind} ${i.date} ${i.fromName}: ${i.summary}`) });
  out("model decided", { items: all.filter((i) => i.classifiedBy === "model").map((i) => `[${i.account}] ${i.kind} ${i.fromName}: ${i.subject}`).slice(0, 60) });
  out("today cards", { cards: await todayCards(repo, uid!, tz) });
}

if (task === "inbox-dry-run") {
  const repo = new MemoryRepo();
  await syncAll(repo, false);
  await summary(repo);
} else if (task === "sync") {
  initializeApp();
  const repo = new FirestoreRepo(getFirestore());
  await syncAll(repo, true);
  await summary(repo);
} else if (task === "bench-hard") {
  const models = (process.argv[3] ?? Object.keys(PRICES).join(",")).split(",").filter(Boolean);
  const runs = Number(process.argv[4] ?? 4);
  await runHardBench(chatClient(region, credentials), models, runs, out);
} else {
  out("tasks: inbox-dry-run | sync | bench-hard");
}
out("ops done", { task });
