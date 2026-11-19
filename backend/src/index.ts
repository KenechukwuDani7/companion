import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { awsCredentials, awsIdentity, chatClient } from "./aws.js";
import { makeInternalVerifier, makeVerifier } from "./auth.js";
import { GmailPush } from "./inbox/push.js";
import { loadConfig } from "./config.js";
import { FirestoreRepo } from "./data/firestoreRepo.js";
import { buildServer } from "./server.js";
import { createSonicClient } from "./voice/sonic.js";
import { GmailClient, gmailAccountsFromEnv } from "./finance/gmail.js";
import { bedrockJudge } from "./inbox/judge.js";
import { mealAnalyzer } from "./meals/photo.js";
import { getMessaging } from "firebase-admin/messaging";
import { fcmNotifier } from "./notify/push.js";
import { exaSearch } from "./web/exa.js";
import { jobberClient } from "./jobber/feed.js";
import { meter } from "./lib/usage.js";

/** Structured logs: Cloud Run turns one JSON object per line into a log entry. Never log tokens or audio. */
function log(message: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ severity: "INFO", ...extra, message }));
}

const cfg = loadConfig();
initializeApp();
const credentials = awsCredentials();
const gmailAccounts = gmailAccountsFromEnv();
const gmailCreds = gmailAccounts.personal;
const inboxes = Object.fromEntries(Object.entries(gmailAccounts).map(([a, c]) => [a, new GmailClient(c)]));
const chat = chatClient(cfg.AWS_REGION, credentials);
const repo = new FirestoreRepo(getFirestore());

const usage = cfg.OWNER_UID ? meter(repo, cfg.OWNER_UID, cfg.TIMEZONE, cfg.DAILY_AI_LIMIT_USD, log) : undefined;
// Over the daily cap, inbox sorting falls back to rules (the judge throws, which sync treats as "try again later").
const judge = bedrockJudge(chat, cfg.CHAT_MODEL_ID, async (t) => { await usage?.record("inbox_sort", cfg.CHAT_MODEL_ID, t); });
const meteredJudge: typeof judge = async (prompt) => { await usage?.check(); return judge(prompt); };
const notify = fcmNotifier(() => getMessaging(), repo, log);
const webSearch = cfg.EXA_API_KEY ? exaSearch(cfg.EXA_API_KEY) : undefined;
const jobber = cfg.JOBBER_URL && cfg.JOBBER_TOKEN ? jobberClient(cfg.JOBBER_URL, cfg.JOBBER_TOKEN) : undefined;
const internal = process.env.INVOKER_SA && process.env.PUBLIC_URL && process.env.GMAIL_PUSH_TOPIC && cfg.OWNER_UID && cfg.OWNER_UID !== "pending"
  ? {
      verify: makeInternalVerifier({ serviceAccount: process.env.INVOKER_SA, publicUrl: process.env.PUBLIC_URL }),
      push: new GmailPush({ uid: cfg.OWNER_UID, repo, inboxes, judge: meteredJudge, notify, timeZone: cfg.TIMEZONE, topic: process.env.GMAIL_PUSH_TOPIC, log }),
    }
  : undefined;

const server = buildServer({
  verify: makeVerifier(cfg, getAuth, (code) => console.log(JSON.stringify({ severity: "WARNING", message: "token rejected", code }))),
  repo,
  chatClient: chat,
  sonicClient: createSonicClient(cfg.AWS_REGION, credentials),
  chatModelId: cfg.CHAT_MODEL_ID,
  sonicModelId: cfg.SONIC_MODEL_ID,
  voiceId: cfg.SONIC_VOICE_ID,
  timeZone: cfg.TIMEZONE,
  log,
  gmail: inboxes.personal,
  inboxes,
  judge: meteredJudge,
  analyzeMeal: mealAnalyzer({ nvidiaKey: cfg.NVIDIA_API_KEY, model: cfg.MEAL_MODEL_ID, bedrock: chat, log }),
  notify,
  webSearch,
  jobber,
  internal,
});

server.listen(cfg.PORT, () => {
  log("listening", { port: cfg.PORT, mealPhotos: Boolean(cfg.NVIDIA_API_KEY), webSearch: Boolean(webSearch), jobber: Boolean(cfg.JOBBER_URL && cfg.JOBBER_TOKEN), devAuthBypass: Boolean(cfg.devBypassUid), ownerSet: cfg.OWNER_UID !== undefined && cfg.OWNER_UID !== "pending", gmailLinked: Object.keys(gmailAccounts), pushEnabled: Boolean(internal) });
  void awsIdentity(cfg.AWS_REGION, credentials).then((r) =>
    console.log(JSON.stringify({ severity: r.ok ? "INFO" : "ERROR", message: "aws identity", ...r })),
  );
});

const shutdown = () => {
  log("shutting down");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
