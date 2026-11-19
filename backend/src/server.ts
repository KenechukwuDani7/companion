/**
 * HTTP + WebSocket server.
 *
 *   GET  /health                       no auth; the app calls it on open to wake the instance
 *   POST /v1/chat                       {messages:[{role,text}], attachments?:[{kind:"image",mime,data}|{kind:"pdf",name,data}]} -> {reply, proposals, ...}
 *   GET  /v1/proposals?status=pending   Apply cards
 *   POST /v1/proposals/:id/apply
 *   POST /v1/proposals/:id/dismiss
 *   POST /v1/finance/sync               import new OPay emails
 *   GET  /v1/finance/summary?from=&to=  totals (default today)
 *   POST /v1/finance/transactions/:id/category  {category}  tag from the app (the tap is the approval)
 *   POST /v1/finance/transactions/:id/explain   {parts:[{direction, amount_naira, counterparty, category, date?}]}  explain a balance change
 *   POST /v1/sync                       read new mail in both inboxes (and OPay); the app calls it on open
 *   GET  /v1/inbox?account=&kind=&include_done=1   sorted mail, newest first
 *   POST /v1/inbox/:id/done             {done: true|false}
 *   GET  /v1/today/cards                Jobber AI spend, jobs to apply for, open counts
 *   GET  /v1/weight                     weigh-ins, progress, profile, calorie target
 *   POST /v1/weighins                   {kg, date?, note?}
 *   POST /v1/weight/target              {target_kg, target_date?, pace_kg_per_week?}
 *   POST /v1/profile                    {height_cm?, date_of_birth?, sex?, activity_level?}
 *   GET  /v1/meals?date=                meals, total, calorie target
 *   POST /v1/meals                      {slot, food, kcal, date?}     DELETE /v1/meals/:id
 *   POST /v1/meals/photo                {image:{kind:"image",mime,data}} -> Gemma's estimate (saves nothing)
 *   GET  /v1/goals                      goals with this week's progress, running timer
 *   POST /v1/goals                      {name, kind, weekly_hours?, sessions_per_week?}
 *   POST /v1/goals/:id {patch}   DELETE /v1/goals/:id   POST /v1/goals/:id/timer (start)   POST /v1/goals/:id/check
 *   POST /v1/timer/stop
 *   POST /v1/schedule/extract           {pdf?:{name,data} | text?} -> {items, dropped} (reads a timetable; saves nothing)
 *   POST /v1/schedule                   {items, replace_source?}     GET /v1/schedule?from=&to=
 *   POST /v1/schedule/:id/done          {done}
 *   WS   /v1/voice                      see voice/relay.ts
 *   POST /internal/gmail-push           Pub/Sub push (Google-signed token from the invoker service account)
 *   POST /internal/daily                Cloud Scheduler: renew Gmail watches, catch-up sync
 *
 * Every /v1 route needs "Authorization: Bearer <Firebase ID token>" from the owner.
 */
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { WebSocketServer } from "ws";
import { z } from "zod";
import type { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { chat } from "./assistant/chat.js";
import { AuthError, bearer, type Verifier } from "./auth.js";
import type { ProposalStatus, Repo } from "./data/types.js";
import { applyProposal, dismissProposal } from "./tools/registry.js";
import { handleVoiceSocket } from "./voice/relay.js";
import type { InternalVerifier } from "./auth.js";
import type { GmailPush } from "./inbox/push.js";
import { GmailAuthError, type GmailClient } from "./finance/gmail.js";
import { summarize } from "./finance/summary.js";
import { syncOpay, tagTransaction } from "./finance/sync.js";
import { applyExplanation, ExplainError, LedgerConflictError, planExplanation, type Part } from "./finance/explain.js";
import { INCOME_CATEGORIES, SPEND_CATEGORIES } from "./finance/types.js";
import { isIsoDate, resolveDate, todayIn } from "./lib/time.js";
import { dayView, goalsView, mealsView, weightView } from "./lib/views.js";
import { GMAIL_ACCOUNTS, type GmailAccount } from "./finance/gmail.js";
import { syncInbox, type Judge } from "./inbox/sync.js";
import { todayCards } from "./inbox/today.js";
import { refreshReadState } from "./inbox/readState.js";
import { needsAction, type InboxKind } from "./inbox/types.js";
import { AttachmentError, AttachmentInput, MAX_ATTACHMENTS, prepareAttachments, readPdf } from "./assistant/attachments.js";
import { extractSchedule } from "./schedule/extract.js";
import type { MealAnalyzer } from "./meals/photo.js";
import type { Notifier } from "./notify/push.js";
import type { WebSearch } from "./web/exa.js";
import type { JobberClient } from "./jobber/feed.js";
import { DailyLimitError, type Meter } from "./lib/usage.js";

export interface ServerDeps {
  verify: Verifier;
  repo: Repo;
  chatClient: Pick<BedrockRuntimeClient, "send">;
  sonicClient: BedrockRuntimeClient;
  chatModelId: string;
  sonicModelId: string;
  voiceId: string;
  timeZone: string;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  /** Undefined until Gmail is linked. */
  gmail?: Pick<GmailClient, "search" | "message">;
  /** Every linked inbox. */
  inboxes?: Partial<Record<GmailAccount, Pick<GmailClient, "search" | "message" | "labels" | "attachment">>>;
  judge?: Judge;
  /** Gemma meal-photo estimates; absent without an NVIDIA key. */
  analyzeMeal?: MealAnalyzer;
  /** Phone notifications (FCM). */
  notify?: Notifier;
  /** Web search (Exa); absent without a key. */
  webSearch?: WebSearch;
  /** Read-only Jobber feed; absent if not configured. */
  jobber?: JobberClient;
  /** AI spend ledger and daily cap; absent in tests. */
  meter?: Meter;
  /** Push and daily routes; off unless configured. */
  internal?: { verify: InternalVerifier; push: GmailPush };
}

const MAX_BODY = 64 * 1024;
/** /v1/chat carries photos and PDFs as base64 (Cloud Run allows 32 MB). */
const MAX_CHAT_BODY = 24 * 1024 * 1024;

/** Reads one email, including the text of any PDFs attached to it (e.g. OPay account statements). */
function mailReader(deps: ServerDeps) {
  return async (account: "personal" | "work", gmailId: string) => {
    const g = deps.inboxes?.[account];
    if (!g) throw new Error(`${account} inbox not linked`);
    const m = await g.message(gmailId);
    const pdfs = (m.attachments ?? []).filter((a) => a.mimeType === "application/pdf" || /\.pdf$/i.test(a.filename)).slice(0, 3);
    const attachments: { filename: string; pages?: number; text?: string; error?: string }[] = [];
    for (const a of pdfs) {
      try {
        if (a.size > 10 * 1024 * 1024) throw new AttachmentError("over 10 MB");
        const pdf = await readPdf(a.filename, await g.attachment(gmailId, a.attachmentId));
        attachments.push(pdf.text ? { filename: a.filename, pages: pdf.pages, text: pdf.text.slice(0, 30_000) } : { filename: a.filename, pages: pdf.pages, error: "no text layer (scanned)" });
      } catch (err) {
        attachments.push({ filename: a.filename, error: err instanceof AttachmentError ? err.message : "couldn't open it" });
      }
    }
    const others = (m.attachments ?? []).filter((a) => !pdfs.includes(a)).map((a) => a.filename);
    return {
      from: m.from, subject: m.subject, date: new Date(m.internalDate).toISOString(), text: m.text,
      ...(attachments.length ? { attachments } : {}), ...(others.length ? { other_attachments_not_read: others } : {}),
    };
  };
}

const ChatBody = z.object({
  // Text may be empty only when the message is just attachments (checked in the route).
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).min(1).max(40),
  context: z.string().max(60).regex(/^[A-Za-z0-9 _-]*$/).optional(),
  /** Photos and PDFs for the last (user) message. */
  attachments: z.array(AttachmentInput).max(MAX_ATTACHMENTS).optional(),
});

const isoDay = z.string().refine(isIsoDate, "expected YYYY-MM-DD");
const WeighInBody = z.object({ kg: z.number().min(25).max(350), date: isoDay.optional(), note: z.string().max(300).optional() });
const TargetBody = z.object({ target_kg: z.number().min(25).max(350), target_date: isoDay.optional(), pace_kg_per_week: z.number().min(0.1).max(1).optional() });
const ProfileBody = z.object({
  height_cm: z.number().min(100).max(250).optional(), date_of_birth: isoDay.optional(), sex: z.enum(["male", "female"]).optional(),
  activity_level: z.enum(["sedentary", "light", "moderate", "active", "very_active"]).optional(),
});
const MealBody = z.object({
  slot: z.enum(["breakfast", "lunch", "dinner", "snack"]), food: z.string().trim().min(1).max(200), kcal: z.number().min(0).max(6000),
  date: z.string().refine((s) => isIsoDate(s) || ["today", "yesterday"].includes(s), "expected YYYY-MM-DD, today or yesterday").optional(),
});
const GoalBody = z.object({
  name: z.string().trim().min(1).max(60), kind: z.enum(["weekly_hours", "times_per_week", "daily"]),
  weekly_hours: z.number().min(0.5).max(80).optional(), sessions_per_week: z.number().int().min(1).max(21).optional(),
});
const GoalPatch = z.object({ name: z.string().trim().min(1).max(60).optional(), weekly_hours: z.number().min(0.5).max(80).optional(), sessions_per_week: z.number().int().min(1).max(21).optional() });

const ExtractBody = z.object({
  pdf: z.object({ name: z.string().min(1).max(200), data: z.string().min(1) }).optional(),
  text: z.string().max(100_000).optional(),
  source: z.string().regex(/^[a-z0-9_-]{1,30}$/).default("devcareer"),
});
const ScheduleSave = z.object({
  items: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9-]{1,80}$/), date: isoDay, time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    kind: z.enum(["session", "event", "deadline"]), title: z.string().min(1).max(120), detail: z.string().max(600).optional(),
    tentative: z.boolean().optional(), source: z.string().regex(/^[a-z0-9_-]{1,30}$/),
  })).min(1).max(400),
  /** Remove everything previously imported from this source first (a fresh import of a new timetable). */
  replace_source: z.string().regex(/^[a-z0-9_-]{1,30}$/).optional(),
});

/** Stops the running goal timer and logs its time. Returns the minutes logged (0 if none ran). */
async function stopTimer(repo: Repo, uid: string, timeZone: string): Promise<number> {
  const t = await repo.getTimer(uid);
  if (!t) return 0;
  const end = new Date();
  // A timer left running for more than 12 hours was forgotten; cap it rather than log a whole day.
  const minutes = Math.min(12 * 60, Math.max(0, Math.round((end.getTime() - Date.parse(t.start)) / 60_000)));
  if (minutes > 0) {
    await repo.addTimeLog(uid, { goalId: t.goalId, date: todayIn(timeZone, new Date(t.start)).date, start: t.start, end: end.toISOString(), minutes, kind: "timer" });
  }
  await repo.setTimer(uid, null);
  return minutes;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
  res.end(s);
}

async function readJson(req: IncomingMessage, limit = MAX_BODY): Promise<unknown> {
  if (!(req.headers["content-type"] ?? "").includes("application/json")) throw new HttpError(415, "expected application/json");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, "body too large");
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

export function buildServer(deps: ServerDeps): Server {
  const routes = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://local");
    const path = url.pathname;

    if (req.method === "GET" && path === "/health") return json(res, 200, { ok: true });
    if (path.startsWith("/internal/")) {
      if (!deps.internal || req.method !== "POST") throw new HttpError(404, "not found");
      await deps.internal.verify(req.headers.authorization, path);
      if (path === "/internal/gmail-push") {
        const body = (await readJson(req)) as { message?: { data?: string; messageId?: string } };
        let data: { emailAddress?: string; historyId?: string | number } = {};
        try { data = JSON.parse(Buffer.from(body.message?.data ?? "", "base64").toString("utf8")); } catch { /* ignored below */ }
        const t0 = Date.now();
        try {
          const r = await deps.internal.push.onNotification(data);
          deps.log("gmail push", { ms: Date.now() - t0, result: r });
        } catch (err) {
          // Acknowledge anyway so Pub/Sub doesn't retry in a loop; the daily catch-up covers misses.
          deps.log("gmail push failed", { severity: "ERROR", detail: err instanceof Error ? err.message : String(err) });
        }
        res.writeHead(204);
        return res.end();
      }
      if (path === "/internal/daily") {
        const t0 = Date.now();
        const r = await deps.internal.push.daily();
        deps.log("daily", { ms: Date.now() - t0, result: r });
        return json(res, 200, r);
      }
      throw new HttpError(404, "not found");
    }
    if (!path.startsWith("/v1/")) throw new HttpError(404, "not found");

    const uid = await deps.verify(bearer(req.headers.authorization));

    if (req.method === "POST" && path === "/v1/chat") {
      const body = ChatBody.safeParse(await readJson(req, MAX_CHAT_BODY));
      if (!body.success) throw new HttpError(400, body.error.issues.map((i) => i.message).join("; "));
      const { messages, attachments = [] } = body.data;
      if (messages.at(-1)!.role !== "user") throw new HttpError(400, "the last message must be from the user");
      if (!messages.at(-1)!.text.trim() && !attachments.length) throw new HttpError(400, "empty message");
      let prepared;
      try {
        prepared = attachments.length ? await prepareAttachments(attachments) : undefined;
      } catch (err) {
        if (err instanceof AttachmentError) throw new HttpError(400, err.message);
        throw err;
      }
      await deps.meter?.check();
      const t0 = Date.now();
      const result = await chat({
        client: deps.chatClient, modelId: deps.chatModelId, history: messages, page: body.data.context, attachments: prepared,
        ctx: { uid, repo: deps.repo, timeZone: deps.timeZone, readMail: mailReader(deps), analyzeMeal: deps.analyzeMeal, webSearch: deps.webSearch, jobber: deps.jobber },
      });
      await deps.meter?.record("chat", deps.chatModelId, result.usage);
      deps.log("chat", {
        ms: Date.now() - t0, steps: result.steps, tools: result.toolCalls.map((t) => t.name), usage: result.usage,
        ...(attachments.length ? { attachments: attachments.map((a) => a.kind) } : {}),
      });
      return json(res, 200, result);
    }

    if (req.method === "GET" && path === "/v1/proposals") {
      const status = url.searchParams.get("status") as ProposalStatus | null;
      if (status && !["pending", "applying", "applied", "dismissed", "failed"].includes(status)) throw new HttpError(400, "bad status");
      return json(res, 200, { proposals: await deps.repo.listProposals(uid, status ?? undefined) });
    }

    if (req.method === "POST" && path === "/v1/sync") {
      const t0 = Date.now();
      const out: Record<string, unknown> = {};
      // Each inbox on its own: one failing (e.g. needs re-linking) doesn't stop the other.
      await Promise.all(GMAIL_ACCOUNTS.map(async (account) => {
        const gmail = deps.inboxes?.[account];
        if (!gmail) { out[account] = { error: "not linked" }; return; }
        try {
          const r = await syncInbox({ uid, account, repo: deps.repo, gmail, judge: deps.judge, timeZone: deps.timeZone, onNotify: deps.notify ? (items) => deps.notify!(uid, items) : undefined });
          out[account] = { ...r, readState: await refreshReadState({ uid, account, repo: deps.repo, gmail }) };
        } catch (err) {
          out[account] = { error: err instanceof GmailAuthError ? "access expired: re-link this inbox" : "sync failed" };
          deps.log("inbox sync failed", { severity: "ERROR", account, detail: err instanceof Error ? err.message : String(err) });
        }
      }));
      if (deps.gmail) {
        try { out.opay = await syncOpay({ uid, repo: deps.repo, gmail: deps.gmail, timeZone: deps.timeZone }); }
        catch (err) { out.opay = { error: "sync failed" }; deps.log("opay sync failed", { severity: "ERROR", detail: err instanceof Error ? err.message : String(err) }); }
      }
      deps.log("sync", { ms: Date.now() - t0, result: out });
      return json(res, 200, out);
    }

    if (req.method === "GET" && path === "/v1/inbox") {
      const account = url.searchParams.get("account") as GmailAccount | null;
      if (account && !(GMAIL_ACCOUNTS as readonly string[]).includes(account)) throw new HttpError(400, "bad account");
      const kinds = url.searchParams.get("kind")?.split(",").filter(Boolean) as InboxKind[] | undefined;
      const items = await deps.repo.listInbox(uid, { ...(account ? { account } : {}), ...(kinds?.length ? { kinds } : {}), visibleOnly: true, limit: 200 });
      const shown = url.searchParams.get("include_done") ? items : items.filter((i) => !i.doneAt);
      return json(res, 200, { items: shown.map((i) => ({ ...i, needs_action: needsAction(i) })) });
    }

    // Opened from the app: mail that needs action is only marked read; anything else is done.
    const openedM = /^\/v1\/inbox\/((?:personal|work):[A-Za-z0-9]{6,40})\/opened$/.exec(path);
    if (req.method === "POST" && openedM) {
      const item = (await deps.repo.listInbox(uid, { limit: 500 })).find((i) => i.id === openedM[1]);
      if (!item) return json(res, 404, { error: "not found" });
      if (needsAction(item)) { await deps.repo.updateInboxItem(uid, item.id, { readAt: new Date().toISOString() }); return json(res, 200, { done: false }); }
      await deps.repo.markInboxDone(uid, item.id, true);
      return json(res, 200, { done: true });
    }

    const doneM = /^\/v1\/inbox\/((?:personal|work):[A-Za-z0-9]{6,40})\/done$/.exec(path);
    if (req.method === "POST" && doneM) {
      const body = (await readJson(req)) as { done?: unknown };
      if (typeof body.done !== "boolean") throw new HttpError(400, "done must be true or false");
      return (await deps.repo.markInboxDone(uid, doneM[1]!, body.done)) ? json(res, 200, { ok: true }) : json(res, 404, { error: "not found" });
    }

    if (req.method === "GET" && path === "/v1/today/cards") {
      const today = todayIn(deps.timeZone).date;
      const [cards, schedule, tasks] = await Promise.all([
        todayCards(deps.repo, uid, deps.timeZone), deps.repo.listSchedule(uid, today, today), deps.repo.listTasks(uid, today, today),
      ]);
      // Jobber's own running total for today (UTC day) beats the morning email's frozen figure.
      const feed = deps.jobber ? await deps.jobber().catch(() => undefined) : undefined;
      return json(res, 200, {
        ...cards, schedule_today: schedule, tasks_today: tasks,
        ...(feed ? {
          jobber_ai_spend: { usd: feed.ai_spend.today_usd, date: feed.ai_spend.utc_day, live: true },
          jobber_open_jobs: feed.jobs.length,
        } : {}),
      });
    }

    if (req.method === "POST" && path === "/v1/finance/sync") {
      if (!deps.gmail) return json(res, 503, { error: "Gmail is not linked yet" });
      try {
        const t0 = Date.now();
        const r = await syncOpay({ uid, repo: deps.repo, gmail: deps.gmail, timeZone: deps.timeZone });
        deps.log("finance sync", { ms: Date.now() - t0, scanned: r.scanned, imported: r.imported, unparsed: r.unparsed });
        return json(res, 200, r);
      } catch (err) {
        if (err instanceof GmailAuthError) return json(res, 503, { error: err.message });
        throw err;
      }
    }

    if (req.method === "GET" && path === "/v1/finance/summary") {
      const from = resolveDate(url.searchParams.get("from") ?? "today", deps.timeZone);
      const to = url.searchParams.get("to") ? resolveDate(url.searchParams.get("to")!, deps.timeZone) : from;
      if (!isIsoDate(from) || !isIsoDate(to) || to < from) throw new HttpError(400, "bad from/to");
      const sync = await deps.repo.getFinanceSync(uid);
      return json(res, 200, { ...summarize(await deps.repo.listTransactions(uid, from, to), from, to, 500), opay_last_synced: sync?.lastRunAt ?? null });
    }

    const tagM = /^\/v1\/finance\/transactions\/([A-Za-z0-9_.:-]{1,80})\/category$/.exec(path);
    if (req.method === "POST" && tagM) {
      const body = (await readJson(req)) as { category?: unknown };
      const tx = await deps.repo.getTransaction(uid, tagM[1]!);
      if (!tx) throw new HttpError(404, "transaction not found");
      if (tx.source === "opay_balance" && !tx.splitFrom) throw new HttpError(409, "this is a balance change; use /explain");
      const allowed: readonly string[] = tx.direction === "out" ? SPEND_CATEGORIES : INCOME_CATEGORIES;
      if (typeof body.category !== "string" || !allowed.includes(body.category)) throw new HttpError(400, `category must be one of: ${allowed.join(", ")}`);
      await tagTransaction(deps.repo, uid, tx.id, body.category as never);
      return json(res, 200, { ok: true });
    }

    const exM = /^\/v1\/finance\/transactions\/([A-Za-z0-9_.:-]{1,80})\/explain$/.exec(path);
    if (req.method === "POST" && exM) {
      const body = (await readJson(req)) as { parts?: unknown };
      if (!Array.isArray(body.parts) || body.parts.length === 0 || body.parts.length > 10) throw new HttpError(400, "parts must be a list of 1 to 10 items");
      const parts: Part[] = body.parts.map((p: any) => {
        if (!p || (p.direction !== "in" && p.direction !== "out") || typeof p.amount_naira !== "number" || !(p.amount_naira > 0) ||
            typeof p.counterparty !== "string" || !p.counterparty.trim() || typeof p.category !== "string" || (p.date !== undefined && !isIsoDate(p.date))) {
          throw new HttpError(400, "each part needs direction, amount_naira > 0, counterparty, category, optional date YYYY-MM-DD");
        }
        return { direction: p.direction, amountKobo: Math.round(p.amount_naira * 100), counterparty: p.counterparty.slice(0, 100), category: p.category, ...(p.date ? { date: p.date } : {}) };
      });
      try {
        const plan = await planExplanation(deps.repo, uid, exM[1]!, parts);
        await applyExplanation(deps.repo, uid, plan, new Date().toISOString());
        return json(res, 200, { ok: true, summary: plan.summary });
      } catch (err) {
        if (err instanceof ExplainError) throw new HttpError(422, err.message);
        if (err instanceof LedgerConflictError) throw new HttpError(409, err.message);
        throw err;
      }
    }

    // ---------- Move / Weight, Meals, Goals pages (a tap in the app is the approval) ----------
    const tz = deps.timeZone;
    const parse = <S extends z.ZodType>(schema: S, body: unknown): z.infer<S> => {
      const r = schema.safeParse(body);
      if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
      return r.data;
    };

    if (req.method === "GET" && path === "/v1/weight") return json(res, 200, await weightView(deps.repo, uid, tz));

    if (req.method === "POST" && path === "/v1/weighins") {
      const b = parse(WeighInBody, await readJson(req));
      const date = b.date ?? todayIn(tz).date;
      await deps.repo.addWeighIn(uid, { date, kg: Math.round(b.kg * 10) / 10, ...(b.note?.trim() ? { note: b.note.trim() } : {}) });
      return json(res, 200, await weightView(deps.repo, uid, tz));
    }

    if (req.method === "POST" && path === "/v1/weight/target") {
      const b = parse(TargetBody, await readJson(req));
      // Set by pace or by date, not both: the app works out the other one.
      if (b.target_date && b.pace_kg_per_week) throw new HttpError(400, "set the target by pace or by date, not both");
      const patch = { targetWeightKg: b.target_kg, targetDate: b.target_date, paceKgPerWeek: b.pace_kg_per_week };
      const existing = (await deps.repo.listGoals(uid)).find((g) => g.kind === "weight");
      if (existing) await deps.repo.updateGoal(uid, existing.id, patch);
      else await deps.repo.addGoal(uid, { name: "Weight", kind: "weight", targetWeightKg: b.target_kg, ...(b.target_date ? { targetDate: b.target_date } : {}), ...(b.pace_kg_per_week ? { paceKgPerWeek: b.pace_kg_per_week } : {}) });
      return json(res, 200, await weightView(deps.repo, uid, tz));
    }

    if (req.method === "POST" && path === "/v1/profile") {
      const b = parse(ProfileBody, await readJson(req));
      await deps.repo.setProfile(uid, {
        ...(b.height_cm ? { heightCm: b.height_cm } : {}), ...(b.date_of_birth ? { dateOfBirth: b.date_of_birth } : {}),
        ...(b.sex ? { sex: b.sex } : {}), ...(b.activity_level ? { activityLevel: b.activity_level } : {}),
      });
      return json(res, 200, await weightView(deps.repo, uid, tz));
    }

    if (req.method === "GET" && path === "/v1/meals") {
      const date = resolveDate(url.searchParams.get("date") ?? "today", tz);
      if (!isIsoDate(date)) throw new HttpError(400, "bad date");
      return json(res, 200, await mealsView(deps.repo, uid, tz, date));
    }

    if (req.method === "POST" && path === "/v1/meals") {
      const b = parse(MealBody, await readJson(req));
      const now = new Date();
      const date = b.date ? resolveDate(b.date, tz) : todayIn(tz, now).date;
      const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
      await deps.repo.addMeal(uid, { date, slot: b.slot, food: b.food.trim(), kcal: Math.round(b.kcal), time });
      return json(res, 200, await mealsView(deps.repo, uid, tz, date));
    }

    const mealM = /^\/v1\/meals\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (req.method === "DELETE" && mealM) {
      return (await deps.repo.deleteMeal(uid, mealM[1]!)) ? json(res, 200, { ok: true }) : json(res, 404, { error: "not found" });
    }

    // Snap meal: Gemma's estimate only. Nothing is saved until the app posts /v1/meals.
    if (req.method === "POST" && path === "/v1/meals/photo") {
      if (!deps.analyzeMeal) return json(res, 503, { error: "The food photo service isn't set up." });
      const b = parse(z.object({ image: AttachmentInput }), await readJson(req, MAX_CHAT_BODY));
      if (b.image.kind !== "image") throw new HttpError(400, "image must be a photo");
      const { photos } = await prepareAttachments([b.image]);
      const t0 = Date.now();
      try {
        const estimate = await deps.analyzeMeal(photos[0]!);
        deps.log("meal photo", { ms: Date.now() - t0, items: estimate.items.length, kcal: estimate.total_kcal });
        return json(res, 200, estimate);
      } catch (err) {
        deps.log("meal photo failed", { severity: "WARNING", ms: Date.now() - t0, detail: err instanceof Error ? err.message : String(err) });
        return json(res, 502, { error: err instanceof Error ? `${err.message[0]!.toUpperCase()}${err.message.slice(1)}.` : "The food photo service failed." });
      }
    }

    if (req.method === "GET" && path === "/v1/goals") return json(res, 200, await goalsView(deps.repo, uid, tz));

    if (req.method === "POST" && path === "/v1/goals") {
      const b = parse(GoalBody, await readJson(req));
      await deps.repo.addGoal(uid, {
        name: b.name.trim(), kind: b.kind,
        ...(b.kind === "weekly_hours" ? { weeklyHours: b.weekly_hours ?? 1 } : {}),
        ...(b.kind === "times_per_week" ? { sessionsPerWeek: b.sessions_per_week ?? 1 } : {}),
      });
      return json(res, 200, await goalsView(deps.repo, uid, tz));
    }

    const goalM = /^\/v1\/goals\/([A-Za-z0-9_-]{1,64})(?:\/(timer|check))?$/.exec(path);
    if (goalM) {
      const [, goalId, action] = goalM as unknown as [string, string, string | undefined];
      const goal = (await deps.repo.listGoals(uid)).find((g) => g.id === goalId);
      if (!goal) throw new HttpError(404, "goal not found");
      if (req.method === "DELETE" && !action) {
        if ((await deps.repo.getTimer(uid))?.goalId === goalId) await deps.repo.setTimer(uid, null);
        await deps.repo.deleteGoal(uid, goalId);
        return json(res, 200, await goalsView(deps.repo, uid, tz));
      }
      if (req.method === "POST" && !action) {
        const b = parse(GoalPatch, await readJson(req));
        await deps.repo.updateGoal(uid, goalId, {
          ...(b.name ? { name: b.name.trim() } : {}), ...(b.weekly_hours ? { weeklyHours: b.weekly_hours } : {}),
          ...(b.sessions_per_week ? { sessionsPerWeek: b.sessions_per_week } : {}),
        });
        return json(res, 200, await goalsView(deps.repo, uid, tz));
      }
      if (req.method === "POST" && action === "timer") {
        // Starting a timer stops (and logs) whichever one was running.
        await stopTimer(deps.repo, uid, tz);
        await deps.repo.setTimer(uid, { goalId, start: new Date().toISOString() });
        return json(res, 200, await goalsView(deps.repo, uid, tz));
      }
      if (req.method === "POST" && action === "check") {
        const now = new Date();
        await deps.repo.addTimeLog(uid, { goalId, date: todayIn(tz, now).date, start: now.toISOString(), end: now.toISOString(), minutes: 0, kind: "check" });
        return json(res, 200, await goalsView(deps.repo, uid, tz));
      }
    }

    // ---------- imported timetable (DevCareer) ----------

    // Read a PDF or pasted text into dated items for the app to show as a checklist. Saves nothing.
    if (req.method === "POST" && path === "/v1/schedule/extract") {
      const b = parse(ExtractBody, await readJson(req, MAX_CHAT_BODY));
      let text = b.text?.trim() ?? "";
      if (b.pdf) {
        try {
          const pdf = await readPdf(b.pdf.name, new Uint8Array(Buffer.from(b.pdf.data, "base64")));
          if (!pdf.text) throw new HttpError(422, `${b.pdf.name} has no text layer (probably scanned). Paste the text instead.`);
          text = pdf.text;
        } catch (err) {
          if (err instanceof AttachmentError) throw new HttpError(400, err.message);
          throw err;
        }
      }
      if (text.length < 20) throw new HttpError(400, "send a PDF or paste the timetable text");
      await deps.meter?.check();
      const t0 = Date.now();
      try {
        const r = await extractSchedule({ client: deps.chatClient, modelId: deps.chatModelId, text, today: todayIn(tz).date, source: b.source });
        await deps.meter?.record("schedule_import", deps.chatModelId, r.usage);
        deps.log("schedule extract", { ms: Date.now() - t0, items: r.items.length, dropped: r.dropped.length, usage: r.usage });
        return json(res, 200, { items: r.items, dropped: r.dropped });
      } catch (err) {
        deps.log("schedule extract failed", { severity: "WARNING", ms: Date.now() - t0, detail: err instanceof Error ? err.message : String(err) });
        return json(res, 502, { error: "Couldn't read the timetable. Try again, or paste the text." });
      }
    }

    if (req.method === "POST" && path === "/v1/schedule") {
      const b = parse(ScheduleSave, await readJson(req, 2 * 1024 * 1024));
      if (b.replace_source) {
        if (b.items.some((i) => i.source !== b.replace_source)) throw new HttpError(400, "every item must come from replace_source");
        return json(res, 200, await deps.repo.replaceScheduleSource(uid, b.replace_source, b.items));
      }
      await deps.repo.putScheduleItems(uid, b.items);
      return json(res, 200, { saved: b.items.length, removed: 0 });
    }

    if (req.method === "GET" && path === "/v1/schedule") {
      const from = url.searchParams.get("from") ?? "2000-01-01";
      const to = url.searchParams.get("to") ?? "2100-01-01";
      if (!isIsoDate(from) || !isIsoDate(to)) throw new HttpError(400, "bad from/to");
      return json(res, 200, { today: todayIn(tz).date, items: await deps.repo.listSchedule(uid, from, to) });
    }

    const schM = /^\/v1\/schedule\/([A-Za-z0-9-]{1,80})\/done$/.exec(path);
    if (req.method === "POST" && schM) {
      const body = (await readJson(req)) as { done?: unknown };
      if (typeof body.done !== "boolean") throw new HttpError(400, "done must be true or false");
      return (await deps.repo.setScheduleDone(uid, schM[1]!, body.done)) ? json(res, 200, { ok: true }) : json(res, 404, { error: "not found" });
    }

    if (req.method === "GET" && path === "/v1/usage") {
      return deps.meter ? json(res, 200, await deps.meter.today()) : json(res, 503, { error: "usage tracking is off" });
    }

    // ---------- Jobber (read-only) ----------
    if (req.method === "GET" && path === "/v1/jobber") {
      if (!deps.jobber) return json(res, 503, { error: "Jobber isn't linked yet." });
      const feed = await deps.jobber().catch(() => undefined);
      if (!feed) return json(res, 502, { error: "Couldn't reach Jobber right now." });
      return json(res, 200, {
        generated_at: feed.generated_at, ai_spend: feed.ai_spend,
        // Your own Jobber account only; the cold email page is its own list.
        jobs: feed.jobs,
        contacts: feed.contacts,
      });
    }

    // ---------- tasks, end of day, drafts, devices ----------

    if (req.method === "GET" && path === "/v1/tasks") {
      const from = resolveDate(url.searchParams.get("from") ?? "today", tz);
      const to = resolveDate(url.searchParams.get("to") ?? from, tz);
      if (!isIsoDate(from) || !isIsoDate(to)) throw new HttpError(400, "bad from/to");
      return json(res, 200, { items: await deps.repo.listTasks(uid, from, to) });
    }
    if (req.method === "POST" && path === "/v1/tasks") {
      const b = parse(z.object({ title: z.string().trim().min(1).max(120), date: z.string().optional() }), await readJson(req));
      const date = resolveDate(b.date ?? "tomorrow", tz);
      if (!isIsoDate(date)) throw new HttpError(400, "bad date");
      const id = await deps.repo.addTask(uid, { date, title: b.title, createdAt: new Date().toISOString() });
      return json(res, 200, { id });
    }
    const taskM = /^\/v1\/tasks\/([A-Za-z0-9_-]{1,64})(\/done)?$/.exec(path);
    if (taskM && req.method === "POST" && taskM[2]) {
      const body = (await readJson(req)) as { done?: unknown };
      if (typeof body.done !== "boolean") throw new HttpError(400, "done must be true or false");
      return (await deps.repo.setTaskDone(uid, taskM[1]!, body.done)) ? json(res, 200, { ok: true }) : json(res, 404, { error: "not found" });
    }
    if (taskM && req.method === "DELETE" && !taskM[2]) {
      return (await deps.repo.deleteTask(uid, taskM[1]!)) ? json(res, 200, { ok: true }) : json(res, 404, { error: "not found" });
    }

    // End-of-day check-in: everything about one day in one call.
    if (req.method === "GET" && path === "/v1/day") {
      return json(res, 200, await dayView(deps.repo, uid, tz));
    }

    if (req.method === "GET" && path === "/v1/drafts") {
      const today = todayIn(tz).date;
      const shift = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      return json(res, 200, { today, items: await deps.repo.listDrafts(uid, url.searchParams.get("from") ?? shift(-14), url.searchParams.get("to") ?? shift(60)) });
    }
    if (req.method === "POST" && path === "/v1/drafts") {
      const b = parse(z.object({ text: z.string().trim().min(1).max(2000), date: isoDay.optional() }), await readJson(req));
      return json(res, 200, { id: await deps.repo.addDraft(uid, { text: b.text, date: b.date ?? todayIn(tz).date, createdAt: new Date().toISOString() }) });
    }
    const draftM = /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (draftM && req.method === "POST") {
      const b = parse(z.object({ text: z.string().trim().min(1).max(2000).optional(), date: isoDay.optional(), posted: z.boolean().optional() }), await readJson(req));
      return (await deps.repo.updateDraft(uid, draftM[1]!, b)) ? json(res, 200, { ok: true }) : json(res, 404, { error: "not found" });
    }
    if (draftM && req.method === "DELETE") {
      return (await deps.repo.deleteDraft(uid, draftM[1]!)) ? json(res, 200, { ok: true }) : json(res, 404, { error: "not found" });
    }

    // Draft ideas from the web: Ichaka writes, the user picks and edits.
    if (req.method === "POST" && path === "/v1/drafts/suggest") {
      const b = parse(z.object({ topic: z.string().trim().min(2).max(300) }), await readJson(req));
      await deps.meter?.check();
      const result = await chat({
        client: deps.chatClient, modelId: deps.chatModelId, page: "Content",
        history: [{ role: "user", text: `Write 3 different X post drafts (each under 280 characters, no hashtags unless natural) about: ${b.topic}. If it needs current facts, use web_search first and only use facts from the results. Reply with ONLY JSON: {"drafts":["...","...","..."]}. Do not save them.` }],
        ctx: { uid, repo: deps.repo, timeZone: tz, webSearch: deps.webSearch },
      });
      await deps.meter?.record("draft_ideas", deps.chatModelId, result.usage);
      const j = result.reply.slice(result.reply.indexOf("{"), result.reply.lastIndexOf("}") + 1);
      let drafts: string[] = [];
      try { drafts = (JSON.parse(j).drafts as unknown[]).filter((d): d is string => typeof d === "string" && d.trim().length > 0).slice(0, 3); } catch { /* below */ }
      if (!drafts.length) throw new HttpError(502, "Couldn't write drafts. Try again.");
      return json(res, 200, { drafts, searched: result.toolCalls.some((t) => t.name === "web_search") });
    }

    if (req.method === "POST" && path === "/v1/steps") {
      const b = parse(z.object({ days: z.array(z.object({ date: isoDay, steps: z.number().int().min(0).max(150_000) })).min(1).max(40) }), await readJson(req));
      await deps.repo.putSteps(uid, b.days);
      return json(res, 200, { saved: b.days.length });
    }

    if (req.method === "POST" && path === "/v1/devices") {
      const b = parse(z.object({ token: z.string().min(20).max(4096) }), await readJson(req));
      await deps.repo.putDevice(uid, { token: b.token, platform: "android", updatedAt: new Date().toISOString() });
      return json(res, 200, { ok: true });
    }

    if (req.method === "POST" && path === "/v1/timer/stop") {
      const logged = await stopTimer(deps.repo, uid, tz);
      return json(res, 200, { ...(await goalsView(deps.repo, uid, tz)), logged_minutes: logged });
    }

    const m = /^\/v1\/proposals\/([A-Za-z0-9_-]{1,64})\/(apply|dismiss)$/.exec(path);
    if (req.method === "POST" && m) {
      const [, id, action] = m as unknown as [string, string, string];
      if (action === "apply") {
        const r = await applyProposal(id, { uid, repo: deps.repo, timeZone: deps.timeZone });
        return r.ok ? json(res, 200, { proposal: r.proposal }) : json(res, r.status, { error: r.error, ...(r.current ? { status: r.current } : {}) });
      }
      if (await dismissProposal(id, { uid, repo: deps.repo })) return json(res, 200, { ok: true });
      const cur = await deps.repo.getProposal(uid, id);
      return json(res, 409, { error: "proposal is not pending", ...(cur ? { status: cur.status } : {}) });
    }

    throw new HttpError(404, "not found");
  };

  const server = createServer((req, res) => {
    routes(req, res).catch((err: unknown) => {
      if (err instanceof AuthError) return json(res, err.status, { error: err.message });
      if (err instanceof HttpError) return json(res, err.status, { error: err.message });
      if (err instanceof DailyLimitError) return json(res, 429, { error: err.message });
      deps.log("unhandled error", { severity: "ERROR", path: req.url, detail: err instanceof Error ? err.message : String(err) });
      if (!res.headersSent) json(res, 500, { error: "internal error" });
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (new URL(req.url ?? "/", "http://local").pathname !== "/v1/voice") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) =>
      handleVoiceSocket(ws, {
        verify: deps.verify, repo: deps.repo, sonicClient: deps.sonicClient, timeZone: deps.timeZone,
        voiceId: deps.voiceId, modelId: deps.sonicModelId, log: deps.log, readMail: mailReader(deps),
        chatClient: deps.chatClient, chatModelId: deps.chatModelId, webSearch: deps.webSearch, jobber: deps.jobber, meter: deps.meter,
      }),
    );
  });

  return server;
}
