/** Typed chat: a Bedrock Converse tool loop over the shared tools. */
import {
  ConverseCommand,
  type BedrockRuntimeClient,
  type ContentBlock,
  type Message,
  type Tool,
  type ToolResultContentBlock,
} from "@aws-sdk/client-bedrock-runtime";
import type { Proposal } from "../data/types.js";
import { runTool, TOOL_SPECS, type ToolContext } from "../tools/registry.js";
import { CLAIMS_DONE, stripReasoning, systemPrompt } from "./prompt.js";
import type { PreparedAttachments } from "./attachments.js";

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

export interface ChatResult {
  reply: string;
  proposals: Proposal[];
  toolCalls: { name: string; input: unknown; ok: boolean }[];
  usage: { inputTokens: number; outputTokens: number };
  steps: number;
}

export const MAX_STEPS = 8;
const MAX_HISTORY = 20;

/**
 * Replies that point the user at an Apply card. Only phrases about the app's Apply step, so data that
 * merely contains "apply" or "approve" (jobs to apply for, join requests to approve) doesn't trip it.
 */
export const MENTIONS_APPROVAL =
  /\btap(ping)? (the )?apply\b|\bapply (button|card)s?\b|\bready (for you )?to (approve|apply)\b|\bapprove (it|this|that|them|these|the changes?)\b|\bpropos(e|ed|ing) (to )?(log|mov|updat|chang|tag|add|set|record|explain)|\bproposed (changes?|updates?|moves?|meals?|logs?|entr(y|ies)|edits?)\b/i;
const NO_CARD_CORRECTION =
  "[app check] Your reply mentions changes to approve, but no write tool was called, so there is nothing to Apply. " +
  "If the user asked for changes, call the write tools now. Otherwise reply again without mentioning Apply or approval.";

export const NO_CARD_REPLY = "Sorry, I didn't manage to set that change up. Please ask again.";

const REWORD_CORRECTION =
  "[app check] Nothing has been saved yet: each change only exists as an Apply card. Rewrite your reply in one or two " +
  "sentences saying the change is ready to approve. Do not say it is done, logged, saved, moved or updated. Do not call tools.";

/** Used when the model still claims a change is done: plain text built from the Apply cards. */
export function readyReply(proposals: Proposal[]): string {
  return `Ready to approve: ${proposals.map((p) => p.summary).join("; ")}. Tap Apply to save.`;
}

const TOOLS: Tool[] = TOOL_SPECS.map((t) => ({
  toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.inputSchema as any } },
}));

export async function chat(opts: {
  client: Pick<BedrockRuntimeClient, "send">;
  modelId: string;
  history: ChatTurn[];
  ctx: Omit<ToolContext, "onProposal" | "source">;
  /** Which app page is open (e.g. "Money"). */
  page?: string;
  /** "voice" when answering for the voice assistant: spoken-style replies, cards marked as voice. */
  mode?: "chat" | "voice";
  /** Called as each Apply card is created (voice shows them on the phone straight away). */
  onProposal?: (p: Proposal) => void;
  /** Photos and PDFs attached to the latest user message. */
  attachments?: PreparedAttachments;
}): Promise<ChatResult> {
  const mode = opts.mode ?? "chat";
  const proposals: Proposal[] = [];
  const toolCalls: ChatResult["toolCalls"] = [];
  const ctx: ToolContext = {
    ...opts.ctx, source: mode, photos: opts.attachments?.photos,
    onProposal: (p) => { proposals.push(p); opts.onProposal?.(p); },
  };
  const usage = { inputTokens: 0, outputTokens: 0 };

  let corrected = false;
  let rewording = false;

  const turns = opts.history.slice(-MAX_HISTORY);
  while (turns.length && turns[0]!.role !== "user") turns.shift(); // Converse must start with a user turn
  if (!turns.length || turns.at(-1)!.role !== "user") throw new Error("history must end with a user message");
  // Converse rejects empty text blocks; an earlier message may have been only a photo.
  const messages: Message[] = turns.map((t) => ({ role: t.role, content: [{ text: t.text.trim() || "[attachment]" }] }));
  const extra = opts.attachments?.blocks ?? [];
  if (extra.length) {
    const last = messages.at(-1)!;
    last.content = [...(turns.at(-1)!.text.trim() ? last.content! : []), ...extra];
  }

  for (let step = 1; step <= MAX_STEPS; step++) {
    const r = await opts.client.send(
      new ConverseCommand({
        modelId: opts.modelId,
        system: [{ text: systemPrompt({ timeZone: ctx.timeZone, mode, now: ctx.now, page: opts.page }) }],
        messages,
        toolConfig: { tools: TOOLS },
        inferenceConfig: { maxTokens: 2048 },
      }),
    );
    usage.inputTokens += r.usage?.inputTokens ?? 0;
    usage.outputTokens += r.usage?.outputTokens ?? 0;
    const out = r.output?.message;
    if (!out) throw new Error("model returned no message");
    // Bedrock rejects the next request if an echoed tool name has odd characters; runTool reports it as unknown.
    for (const c of out.content ?? []) if (c.toolUse && !/^[a-zA-Z0-9_-]+$/.test(c.toolUse.name ?? "")) c.toolUse.name = "invalid_tool_name";
    messages.push(out);

    const uses = (out.content ?? []).filter((c): c is ContentBlock.ToolUseMember => Boolean(c.toolUse));
    if (rewording) {
      // Only a rewording was asked for. Never run tools here (it could create duplicate cards).
      const reply = stripReasoning((out.content ?? []).map((c) => c.text ?? "").join(""));
      const usable = uses.length === 0 && reply && !CLAIMS_DONE.test(reply);
      return { reply: usable ? reply : readyReply(proposals), proposals, toolCalls, usage, steps: step };
    }
    if (r.stopReason !== "tool_use" || uses.length === 0) {
      const reply = stripReasoning((out.content ?? []).map((c) => c.text ?? "").join(""));
      // Guard: Apply cards exist, but the reply says the change already happened.
      if (proposals.length > 0 && CLAIMS_DONE.test(reply)) {
        if (corrected || step >= MAX_STEPS) return { reply: readyReply(proposals), proposals, toolCalls, usage, steps: step };
        corrected = true;
        rewording = true;
        messages.push({ role: "user", content: [{ text: REWORD_CORRECTION }] });
        continue;
      }
      // Guard: the reply talks about approving changes, but no write tool ran, so there is no Apply card.
      if (!corrected && proposals.length === 0 && MENTIONS_APPROVAL.test(reply) && step < MAX_STEPS) {
        corrected = true;
        messages.push({ role: "user", content: [{ text: NO_CARD_CORRECTION }] });
        continue;
      }
      // Still no card after the correction: don't tell the user there is something to Apply.
      if (corrected && proposals.length === 0 && MENTIONS_APPROVAL.test(reply)) {
        return { reply: NO_CARD_REPLY, proposals, toolCalls, usage, steps: step };
      }
      return { reply, proposals, toolCalls, usage, steps: step };
    }

    const results: ContentBlock[] = [];
    for (const u of uses) {
      const { name, input, toolUseId } = u.toolUse;
      const result = await runTool(name!, input, ctx);
      const ok = !(result && typeof result === "object" && "error" in result);
      toolCalls.push({ name: name!, input, ok });
      const content: ToolResultContentBlock[] = [{ json: (Array.isArray(result) ? { items: result } : result) as any }];
      results.push({ toolResult: { toolUseId: toolUseId!, content, status: ok ? "success" : "error" } });
    }
    messages.push({ role: "user", content: results });
  }
  return {
    reply: "Sorry, that took too many steps. Try asking in a simpler way.",
    proposals, toolCalls, usage, steps: MAX_STEPS,
  };
}
