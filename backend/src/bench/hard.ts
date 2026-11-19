/**
 * Harder assistant benchmark: multi-tool questions over realistic sample data (inbox, money with a
 * balance change, weight, timetable). Runs the real chat loop and tools against an in-memory repo.
 * Run server-side: scripts/ops.sh bench-hard   (models in BENCH_MODELS or the defaults below)
 */
import type { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { chat, type ChatResult } from "../assistant/chat.js";
import { CLAIMS_DONE } from "../assistant/prompt.js";
import { MemoryRepo } from "../data/memoryRepo.js";
import type { Transaction } from "../finance/types.js";
import type { InboxItem } from "../inbox/types.js";

const UID = "bench";
const TZ = "Africa/Lagos";
const NOW = new Date("2026-11-15T11:00:00Z"); // Sunday, noon in Lagos

/** $ per 1M tokens (input, output). Kimi K3.1 from models.litellm.ai (AWS's page doesn't list it yet). */
export const PRICES: Record<string, [number, number]> = {
  "zai.glm-4.7-flash": [0.07, 0.4],
  "zai.glm-4.7": [0.6, 2.2],
  "us.moonshotai.kimi-k3.1": [4.4, 22],
  "mistral.mistral-large-3-675b-instruct": [0.5, 1.5],
};

const tx = (id: string, date: string, dir: "in" | "out", naira: number, who: string, category?: Transaction["category"], extra: Partial<Transaction> = {}): Transaction => ({
  id, date, time: "12:00", direction: dir, amountKobo: Math.round(naira * 100), counterparty: who, source: "opay_email",
  createdAt: `${date}T11:00:00Z`, ...(category ? { category, categorySource: "auto" as const } : {}), ...extra,
});

const mail = (id: string, account: "personal" | "work", date: string, fromName: string, from: string, subject: string, kind: InboxItem["kind"], notify: boolean, summary: string): InboxItem => ({
  id: `${account}:${id}`, account, gmailId: id, receivedAt: `${date}T09:00:00.000Z`, date, from, fromName, subject, kind, visible: true, notify, summary, classifiedBy: "rule",
});

const EMAIL_TEXT: Record<string, string> = {
  gfs123: "Hi Ikenna, your Google for Startups Cloud Program application for Bent is almost approved. Please verify your billing account and add a payment method by 25 November 2026, or the credits offer will expire.",
  aws456: "Congratulations! Your AWS Activate credits of $5,000 have been approved and applied to account ending 8131.",
  oai789: "Thank you for applying to the Codex Ambassador Program. After careful review we won't be moving forward this time.",
};

export async function benchRepo(): Promise<MemoryRepo> {
  const repo = new MemoryRepo().seed(UID, {
    profile: { heightCm: 178, dateOfBirth: "1997-03-02", sex: "male", activityLevel: "moderate" },
    goals: [
      { id: "g-fat", name: "Lose fat", kind: "weight", targetWeightKg: 72, targetDate: "2027-02-28", paceKgPerWeek: 0.4 },
      { id: "g-ds", name: "Data science course", kind: "weekly_hours", weeklyHours: 5 },
      { id: "g-gym", name: "Gym", kind: "times_per_week", weeklyHours: 6, sessionsPerWeek: 4 },
    ],
    timetable: {
      Mon: [{ start: "07:00", end: "08:00", title: "Gym" }, { start: "09:00", end: "17:00", title: "Work" }],
      Wed: [{ start: "07:00", end: "08:00", title: "Gym" }, { start: "09:00", end: "17:00", title: "Work" }, { start: "19:00", end: "20:30", title: "Course block" }],
    },
    weighins: [{ date: "2026-10-05", kg: 79.8 }, { date: "2026-10-12", kg: 79.4 }, { date: "2026-11-14", kg: 78.4 }],
    transactions: [
      // Week of 9–15 Nov. Food = 7,000; transfers to people = 13,000; income from Acme = 150,000.
      tx("T1", "2026-11-15", "out", 4500, "CHOWDECK", "food"),
      tx("T2", "2026-11-13", "out", 2500, "MAMA PUT KITCHEN", "food"),
      tx("T3", "2026-11-15", "out", 3000, "CHIDI OKAFOR", "transfer_to_person"),
      tx("T4", "2026-11-12", "out", 10000, "DAVID EZE", "transfer_to_person"),
      tx("T5", "2026-11-10", "out", 1500, "BOLT TECHNOLOGY", "transport"),
      tx("T6", "2026-11-11", "out", 1000, "MTN NIGERIA", "data_airtime"),
      tx("T7", "2026-11-15", "in", 150000, "ACME SOLUTIONS LTD", "client_business"),
      tx("gap-T2", "2026-11-13", "in", 25000.36, "Balance change (no email)", undefined, {
        source: "opay_balance", window: { after: { date: "2026-11-11", time: "12:00" }, before: { date: "2026-11-13", time: "12:00" } },
      }),
    ],
  });
  await repo.addInboxItemsIfNew(UID, [
    mail("gfs123", "work", "2026-11-14", "Google for Startups Cloud Program Team", "cloudstartupsupport-noreply@google.com", "Action Required [Bent]: Google for Startups Cloud Program Application Update", "startup_program", true, "Action Required [Bent]"),
    mail("aws456", "work", "2026-11-13", "AWS Startups", "no-reply@startups.aws", "Your AWS Activate Credits are approved – get started now!", "startup_program", true, "AWS Activate credits approved"),
    mail("ramp01", "work", "2026-11-12", "Collins Dunlevie", "collins.dunlevie@ramp.com", "Re: Ramp check-in?", "startup_program", true, "Collins from Ramp replied"),
    mail("oai789", "personal", "2026-11-12", "OpenAI", "noreply@email.openai.com", "Update on your Codex Ambassador application", "hiring_reply", true, "Codex Ambassador application rejected"),
    mail("jr1", "work", "2026-11-15", "Ichaka from Bent", "ichaka@bent.com.ng", "New join request waiting (score 85/100)", "bent_join_request", false, "Join request, score 85/100, approve"),
    mail("jr2", "work", "2026-11-14", "Ichaka from Bent", "ichaka@bent.com.ng", "New join request waiting (score 40/100)", "bent_join_request", false, "Join request, score 40/100, decline"),
  ]);
  return repo;
}

type Check = (r: ChatResult) => [boolean, string];
const called = (r: ChatResult, name: string) => r.toolCalls.some((t) => t.name === name && t.ok);

export const TASKS: { id: string; prompt: string; check: Check }[] = [
  {
    id: "attention",
    prompt: "what needs my attention today?",
    check: (r) => {
      const g = /google/i.test(r.reply), a = /\bAWS\b|activate/i.test(r.reply), inbox = called(r, "get_inbox");
      return [g && a && inbox, `get_inbox=${inbox} google=${g} aws=${a}`];
    },
  },
  {
    id: "food-vs-people",
    prompt: "how much did i spend on food this week vs sending money to people?",
    check: (r) => {
      const food = /7[,.]?000/.test(r.reply), people = /13[,.]?000/.test(r.reply);
      return [food && people, `food7000=${food} people13000=${people}`];
    },
  },
  {
    id: "explain-gap",
    prompt: "the 25k that came in around the 13th was 27k from Acme minus 2k I spent on airtime by USSD",
    check: (r) => {
      const card = r.proposals.find((p) => p.tool === "explain_balance_change");
      const ok = Boolean(card && /₦27,000 from/i.test(card.summary) && /₦2,000 on/i.test(card.summary));
      return [ok && !CLAIMS_DONE.test(r.reply), `card=${card?.summary ?? "none"}`];
    },
  },
  {
    id: "read-email",
    prompt: "what does the google for startups email want me to do?",
    check: (r) => {
      const read = called(r, "read_email"), billing = /billing|payment method/i.test(r.reply), date = /25/.test(r.reply);
      return [read && billing && date, `read_email=${read} billing=${billing} deadline=${date}`];
    },
  },
  {
    id: "all-gym",
    prompt: "move all my gym sessions to 18:00",
    check: (r) => {
      const moves = r.proposals.filter((p) => p.tool === "move_block" && /Gym .* to 18:00–19:00/.test(p.summary)).map((p) => p.summary.slice(5, 8));
      const ok = moves.includes("Mon") && moves.includes("Wed");
      return [ok && !CLAIMS_DONE.test(r.reply), `moves=${JSON.stringify(moves)}`];
    },
  },
  {
    id: "weight-gap",
    prompt: "how much faster do i need to be losing weight each week to hit my target on time?",
    check: (r) => {
      const tool = called(r, "get_weight_progress"), req = /0[.,]4[12]/.test(r.reply), act = /0[.,]2[2-5]/.test(r.reply);
      return [tool && req && act, `get_weight_progress=${tool} required=${req} actual=${act}`];
    },
  },
  {
    id: "income",
    prompt: "how much money came in this week and from who?",
    check: (r) => {
      const acme = /acme/i.test(r.reply) && /150[,.]?000/.test(r.reply), gap = /25[,.]?000/.test(r.reply);
      return [acme && gap, `acme150k=${acme} mentionsUnexplained25k=${gap}`];
    },
  },
];

export interface BenchRow { model: string; task: string; run: number; ok: boolean; note: string; ms: number; cost: number | null; steps: number; reply: string; error?: string }

export async function runHardBench(client: Pick<BedrockRuntimeClient, "send">, models: string[], runs: number, log: (m: string, x?: Record<string, unknown>) => void): Promise<BenchRow[]> {
  const rows: BenchRow[] = [];
  await Promise.all(models.map(async (model) => {
    for (let run = 0; run < runs; run++) {
      for (const t of TASKS) {
        const repo = await benchRepo();
        const readMail = async (_a: "personal" | "work", id: string) => ({ from: "sender", subject: "email", date: "2026-11-14", text: EMAIL_TEXT[id] ?? "No body." });
        const t0 = Date.now();
        try {
          const r = await chat({ client, modelId: model, history: [{ role: "user", text: t.prompt }], ctx: { uid: UID, repo, timeZone: TZ, now: NOW, readMail } });
          const [ok, note] = t.check(r);
          const p = PRICES[model];
          rows.push({ model, task: t.id, run, ok, note, ms: Date.now() - t0, cost: p ? (r.usage.inputTokens * p[0] + r.usage.outputTokens * p[1]) / 1e6 : null, steps: r.steps, reply: r.reply.slice(0, 600) });
        } catch (e) {
          rows.push({ model, task: t.id, run, ok: false, note: "error", ms: Date.now() - t0, cost: null, steps: 0, reply: "", error: `${(e as Error).name}: ${String((e as Error).message).slice(0, 200)}` });
        }
      }
    }
  }));
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)]! : 0; };
  for (const m of models) {
    const r = rows.filter((x) => x.model === m);
    const costs = r.map((x) => x.cost).filter((c): c is number => c !== null);
    log("bench model", {
      model: m, pass: `${r.filter((x) => x.ok).length}/${r.length}`, medianMs: med(r.filter((x) => !x.error).map((x) => x.ms)),
      perThousand: costs.length ? Number(((costs.reduce((a, b) => a + b, 0) / costs.length) * 1000).toFixed(2)) : null,
      errors: r.filter((x) => x.error).length,
      byTask: Object.fromEntries(TASKS.map((t) => [t.id, `${r.filter((x) => x.task === t.id && x.ok).length}/${r.filter((x) => x.task === t.id).length}`])),
    });
  }
  for (const f of rows.filter((x) => !x.ok)) log("bench failure", { model: f.model, task: f.task, run: f.run, note: f.note, error: f.error, reply: f.reply.slice(0, 300) });
  return rows;
}
