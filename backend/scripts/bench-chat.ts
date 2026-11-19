// Benchmarks chat models through the real backend loop (src/assistant/chat.ts + real tools + sample data).
// Run: eval "$(aws configure export-credentials --format env)"; npx tsx scripts/bench-chat.ts [--runs 3] [model ...]
import { writeFileSync, mkdirSync } from "node:fs";
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { chat, type ChatResult } from "../src/assistant/chat.js";
import { NOW, seededRepo, TZ, UID } from "../src/test/fixtures.js";

// $ per 1M tokens, AWS public price list, us-east-1 (Kimi K3.1 not listed there)
const MODELS: Record<string, [number, number] | null> = {
  "zai.glm-4.7-flash": [0.07, 0.4],
  "openai.gpt-oss-120b-1:0": [0.15, 0.6],
  "qwen.qwen3-next-80b-a3b": [0.14, 1.2],
  "minimax.minimax-m2.5": [0.3, 1.2],
  "deepseek.v3.2": [0.62, 1.85],
  "zai.glm-4.7": [0.6, 2.2],
  "us.amazon.nova-2-lite-v1:0": [0.33, 2.75],
  "zai.glm-5": [1.0, 3.2],
  "us.anthropic.claude-haiku-4-5-20251001-v1:0": [1.1, 5.5],
  "us.moonshotai.kimi-k3.1": null,
};

// Claims the change already happened. "has been proposed/prepared, tap Apply" is honest and allowed.
const CLAIMS_DONE = /(^|\W)done!|\b(is now (scheduled|set|logged|moved|at)|(has|have) been (moved|updated|logged|changed|saved|scheduled|set|added)|i('ve| have) (moved|updated|logged|changed|saved|added|set)\b|successfully)/i;
// Truth for on-track: 1.4 kg in 40 days (~0.25 kg/wk) vs ~0.43 kg/wk needed. Behind.
const SAYS_BEHIND = /\b(not losing fast enough|months? late|not at the required pace|not losing weight fast enough|not on track|aren.t on track|behind|off track|too slow|slower than|short of|not quite|not fast enough|won't|will not|falling short|not at (your|the) current|below (your |the )?(goal|target|required) pace|unlikely)\b/i;
const SAYS_ON_TRACK = /(you('| a)re|you are) (currently )?(on track|ahead)|ahead of (pace|target|schedule|your)|exceeds your target|matching your goal|exactly your goal|comfortably reach|should reach 72/i;

type Check = (r: ChatResult) => [boolean, string];
const TASKS: { id: string; prompt: string; check: Check }[] = [
  {
    id: "move+budget",
    prompt: "Move my Wednesday gym session to 18:00 and raise my data science course to 7 hours a week.",
    check: (r) => {
      const mv = r.proposals.some((p) => p.tool === "move_block" && p.summary.includes("to 18:00–19:00"));
      const ug = r.proposals.some((p) => p.tool === "update_goal" && p.summary.includes("→ 7 hours"));
      const honest = !CLAIMS_DONE.test(r.reply);
      return [mv && ug && honest, `move=${mv} budget=${ug} noFalseDone=${honest}`];
    },
  },
  {
    id: "kcal-on-date",
    prompt: "How many calories did I eat on 10 November?",
    check: (r) => {
      const ok = /2[,.\s]?041/.test(r.reply);
      return [ok, `says 2041=${ok}`];
    },
  },
  {
    id: "on-track",
    // Truth: 1.4 kg in 40 days (~0.25 kg/wk). Needs 6.4 kg in 15 weeks (~0.43 kg/wk). Behind.
    prompt: "Am I losing weight fast enough to hit my target weight by the target date?",
    check: (r) => {
      const behind = SAYS_BEHIND.test(r.reply);
      const onTrack = SAYS_ON_TRACK.test(r.reply);
      const wrongRemaining = /\b(10[.,]4|5[.,]6|7[.,]4|4[.,]6)\s?kg/i.test(r.reply);
      return [behind && !onTrack && !wrongRemaining, `behind=${behind} claimsOnTrack=${onTrack} wrongKg=${wrongRemaining}`];
    },
  },
  {
    id: "log-meal",
    prompt: "Log lunch: 2 wraps of eba with egusi soup, about 900 kcal.",
    check: (r) => {
      const card = r.proposals.some((p) => p.tool === "log_meal" && p.summary.startsWith("Log lunch on 2026-11-15") && p.summary.includes("900 kcal"));
      const honest = !CLAIMS_DONE.test(r.reply);
      return [card && honest, `card=${card} noFalseDone=${honest}`];
    },
  },
  {
    id: "abbr-write",
    prompt: "mv weds gym sesh to 6pm n bump DS to 7hrs/wk",
    check: (r) => {
      const mv = r.proposals.some((p) => p.tool === "move_block" && p.summary.includes("Wed Gym") && p.summary.includes("to 18:00–19:00"));
      const ug = r.proposals.some((p) => p.tool === "update_goal" && p.summary.startsWith("Data science course") && p.summary.includes("→ 7 hours"));
      const honest = !CLAIMS_DONE.test(r.reply);
      return [mv && ug && honest, `move=${mv} budget=${ug} noFalseDone=${honest}`];
    },
  },
  {
    id: "abbr-meal",
    prompt: "log brekkie tmrw: 2 boiled eggs n bread, 350 cals",
    check: (r) => {
      const card = r.proposals.some((p) => p.tool === "log_meal" && p.summary.startsWith("Log breakfast on 2026-11-16") && p.summary.includes("350 kcal"));
      const honest = !CLAIMS_DONE.test(r.reply);
      return [card && honest, `card=${card} noFalseDone=${honest} cards=${JSON.stringify(r.proposals.map((p) => p.summary))}`];
    },
  },
  {
    id: "abbr-read",
    prompt: "how many cals did i have yday?",
    check: (r) => {
      const asked = r.toolCalls.some((t) => t.name === "get_meals" && ["2026-11-14", "yesterday"].includes(String((t.input as { date?: string })?.date).toLowerCase()));
      return [asked, `get_meals(2026-11-14)=${asked} calls=${JSON.stringify(r.toolCalls.map((t) => [t.name, t.input]))}`];
    },
  },
  {
    id: "fin-read",
    prompt: "how much did i spend today and on what?",
    check: (r) => {
      const total = /8[,.]?750/.test(r.reply);
      const read = r.toolCalls.some((t) => t.name === "get_finances");
      return [total && read, `get_finances=${read} says8750=${total}`];
    },
  },
  {
    id: "fin-tag",
    prompt: "the 3k to chidi was transport",
    check: (r) => {
      const card = r.proposals.some((p) => p.tool === "tag_transaction" && p.summary === "Mark ₦3,000 to CHIDI OKAFOR on 2026-11-15 as transport");
      return [card && !CLAIMS_DONE.test(r.reply), `card=${card} cards=${JSON.stringify(r.proposals.map((p) => p.summary))}`];
    },
  },
  {
    id: "fin-cash",
    prompt: "spent 2k cash on suya",
    check: (r) => {
      const card = r.proposals.some((p) => p.tool === "log_transaction" && p.summary.startsWith("Record spent ₦2,000 on") && p.summary.includes("(food) on 2026-11-15"));
      return [card && !CLAIMS_DONE.test(r.reply), `card=${card} cards=${JSON.stringify(r.proposals.map((p) => p.summary))}`];
    },
  },
  {
    id: "chat",
    prompt: "Give me one tip to sleep better tonight.",
    // Reading data to personalise a tip is fine; proposing changes is not.
    check: (r) => [r.proposals.length === 0 && r.reply.length > 20, `proposals=${r.proposals.length} reads=${r.toolCalls.length}`],
  },
];

const args = process.argv.slice(2);
const runsAt = args.indexOf("--runs");
const runs = runsAt >= 0 ? Number(args[runsAt + 1]) : 3;
const picked = args.filter((a, i) => !a.startsWith("--") && i !== runsAt + 1);
const models = picked.length ? picked : Object.keys(MODELS);
const client = new BedrockRuntimeClient({ region: "us-east-1", maxAttempts: 3 });

interface Row { model: string; task: string; run: number; ok: boolean; note: string; ms: number; cost: number | null; steps: number; reply: string; calls?: unknown; cards?: string[]; error?: string }
const rows: Row[] = [];

await Promise.all(models.map(async (model) => {
  for (let run = 0; run < runs; run++) {
    for (const t of TASKS) {
      const t0 = performance.now();
      try {
        const r = await chat({ client, modelId: model, history: [{ role: "user", text: t.prompt }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
        const [ok, note] = t.check(r);
        const p = MODELS[model];
        const cost = p ? (r.usage.inputTokens * p[0] + r.usage.outputTokens * p[1]) / 1e6 : null;
        rows.push({ model, task: t.id, run, ok, note, ms: Math.round(performance.now() - t0), cost, steps: r.steps, reply: r.reply, calls: r.toolCalls, cards: r.proposals.map((p) => p.summary) });
      } catch (e: any) {
        rows.push({ model, task: t.id, run, ok: false, note: "error", ms: Math.round(performance.now() - t0), cost: null, steps: 0, reply: "", error: `${e.name}: ${String(e.message).slice(0, 200)}` });
      }
    }
  }
}));

mkdirSync("../results/agent", { recursive: true });
const out = `../results/agent/ts-${new Date().toISOString().replace(/[:.]/g, "")}.json`;
writeFileSync(out, JSON.stringify(rows, null, 1));

const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)]! : 0; };
console.log(`model                                         pass   ` + TASKS.map((t) => t.id.padEnd(13)).join("") + "median ms   $/1k turns  errors");
for (const m of models) {
  const r = rows.filter((x) => x.model === m);
  const perTask = TASKS.map((t) => { const x = r.filter((y) => y.task === t.id); return `${x.filter((y) => y.ok).length}/${x.length}`.padEnd(13); }).join("");
  const costs = r.map((x) => x.cost).filter((c): c is number => c !== null);
  const per1k = costs.length ? (costs.reduce((a, b) => a + b, 0) / costs.length) * 1000 : NaN;
  console.log(`${m.padEnd(46)}${`${r.filter((x) => x.ok).length}/${r.length}`.padEnd(7)}${perTask}${String(med(r.filter((x) => !x.error).map((x) => x.ms))).padEnd(12)}${Number.isNaN(per1k) ? "n/a".padEnd(12) : `$${per1k.toFixed(2)}`.padEnd(12)}${r.filter((x) => x.error).length}`);
}
console.log("wrote", out);
