/**
 * Voice "think" tool. Sonic does the listening and speaking; questions about the user's data,
 * changes and anything that needs reasoning are handed to the chat model (the same tool loop and
 * Apply cards as typed chat), and Sonic reads the answer out.
 */
import type { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { chat, type ChatTurn } from "../assistant/chat.js";
import { ASSISTANT_NAME } from "../assistant/prompt.js";
import type { Proposal } from "../data/types.js";
import { todayIn } from "../lib/time.js";
import type { ToolContext } from "../tools/registry.js";
import type { SonicTool } from "./sonic.js";
import { DailyLimitError, type Meter } from "../lib/usage.js";
import { speakText } from "./speakable.js";

export const THINK_TOOL: SonicTool = {
  name: "think",
  description:
    "Answers anything about the user's data or a change to it: goals, timetable, meals, weight, money, email, Apply cards, " +
    "and any question that needs facts or reasoning. Returns the answer to say out loud.",
  inputSchema: {
    type: "object",
    properties: {
      request: {
        type: "string",
        description: "The user's request in full, with any details from earlier in the conversation, e.g. \"move the Wednesday gym block to 18:00\", not \"move it\".",
      },
    },
    required: ["request"],
  },
};

/** System prompt for Sonic when the thinking is delegated. */
export function voicePrompt(opts: { timeZone: string; now?: Date; page?: string }): string {
  const { date, weekday } = todayIn(opts.timeZone, opts.now);
  return [
    `Your name is ${ASSISTANT_NAME}. You are the voice assistant inside Ikenna's personal productivity, fitness and money app. If asked your name, say ${ASSISTANT_NAME}.`,
    "Always reply in English.",
    `Today is ${weekday} ${date}. The user's timezone is ${opts.timeZone}.`,
    "For anything about the user's goals, timetable, meals, weight, money, email or a change to them, and for any question that needs facts or reasoning, call the think tool with the full request. Never answer those yourself and never make up numbers, names or emails.",
    "If think says it can't verify something, say exactly that. Never fill the gap with a guess.",
    "Greetings, thanks, \"stop\" and small talk: answer yourself without the tool.",
    "When think returns, say its answer in your own words. Keep every fact and number it gives. If it says a change is ready to approve, say it's on screen to approve. Never say a change is done or saved.",
    ...(opts.page ? [`The user is looking at the ${opts.page} page of the app; include that in the request when they say "this" or "that one".`] : []),
    "You are speaking out loud. Use one or two short sentences, plain words, no lists, no markdown, no emojis.",
    "Say numbers the way a person would: \"one thousand naira\", \"three thousand nine hundred naira\", \"two dollars ninety-six\". Never read out commas, symbols or digits one by one.",
  ].join("\n");
}

/** Keeps the spoken conversation as alternating turns, so follow-ups ("move it to 6") have context. */
export class VoiceHistory {
  private turns: ChatTurn[] = [];
  constructor(private readonly max = 12) {}

  add(role: ChatTurn["role"], text: string): void {
    const t = text.trim();
    if (!t) return;
    const last = this.turns.at(-1);
    if (last?.role === role) last.text = `${last.text} ${t}`;
    else this.turns.push({ role, text: t });
    if (this.turns.length > this.max) this.turns = this.turns.slice(-this.max);
  }

  /** History for the chat model: earlier turns, then one user turn with the user's words and Sonic's request. */
  forRequest(request: string): ChatTurn[] {
    const prior = [...this.turns];
    let words = "";
    while (prior.at(-1)?.role === "user") words = `${prior.pop()!.text} ${words}`.trim();
    const text = words && words.toLowerCase() !== request.trim().toLowerCase()
      ? `${words}\n(The voice assistant understood this as: ${request})`
      : request;
    return [...prior, { role: "user", text }];
  }
}

export interface ThinkDeps {
  client: Pick<BedrockRuntimeClient, "send">;
  modelId: string;
  ctx: Omit<ToolContext, "onProposal" | "source">;
  history: VoiceHistory;
  page?: string;
  onProposal: (p: Proposal) => void;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  meter?: Meter;
}

export async function runThink(input: unknown, d: ThinkDeps): Promise<unknown> {
  const request = typeof (input as { request?: unknown })?.request === "string" ? (input as { request: string }).request.trim() : "";
  if (!request) return { error: "request is required" };
  try {
    await d.meter?.check();
  } catch (err) {
    if (err instanceof DailyLimitError) return { answer: err.message, apply_cards_on_screen: 0 };
    throw err;
  }
  const t0 = Date.now();
  const r = await chat({
    client: d.client, modelId: d.modelId, mode: "voice", page: d.page, onProposal: d.onProposal,
    history: d.history.forRequest(request.slice(0, 2000)), ctx: d.ctx,
  });
  await d.meter?.record("voice_think", d.modelId, r.usage);
  // The request itself isn't logged (it's what the user said).
  d.log("voice think", { chars: request.length, ms: Date.now() - t0, steps: r.steps, tools: r.toolCalls.map((t) => t.name), cards: r.proposals.length, ...r.usage });
  return { answer: speakText(r.reply), apply_cards_on_screen: r.proposals.length };
}
