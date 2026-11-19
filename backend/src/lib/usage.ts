/**
 * AI spend by day, route and model, worked out from token counts and list prices, plus a daily cap.
 * The cap stops new assistant requests for the rest of the (Lagos) day once reached; inbox sorting
 * falls back to rules. It's an estimate before AWS credits, not the bill.
 */
import { todayIn } from "./time.js";

/** $ per 1M tokens (input, output). */
export const PRICES: Record<string, [number, number]> = {
  "us.moonshotai.kimi-k3.1": [4.4, 22],
  "zai.glm-4.7-flash": [0.07, 0.4],
  "us.meta.llama4-maverick-17b-instruct-v1:0": [0.24, 0.97],
};

export type UsageRoute = "chat" | "voice_think" | "inbox_sort" | "schedule_import" | "draft_ideas" | "meal_photo";

export interface UsageRepo {
  addUsage(uid: string, date: string, route: UsageRoute, model: string, tokens: { inputTokens: number; outputTokens: number }, usd: number): Promise<void>;
  /** { total_usd, by_route: { chat: { usd, calls, input_tokens, output_tokens } ... } } for one day. */
  getUsage(uid: string, date: string): Promise<{ total_usd: number; by_route: Record<string, { usd: number; calls: number; input_tokens: number; output_tokens: number }> }>;
}

export function estimateUsd(model: string, t: { inputTokens: number; outputTokens: number }): number {
  const p = PRICES[model];
  return p ? (t.inputTokens * p[0] + t.outputTokens * p[1]) / 1e6 : 0;
}

export class DailyLimitError extends Error {}

export interface Meter {
  record(route: UsageRoute, model: string, tokens: { inputTokens: number; outputTokens: number }): Promise<void>;
  /** Throws DailyLimitError when today's spend has reached the cap. */
  check(): Promise<void>;
  today(): Promise<Awaited<ReturnType<UsageRepo["getUsage"]>> & { limit_usd: number }>;
}

export function meter(repo: UsageRepo, uid: string, timeZone: string, limitUsd: number, log?: (m: string, x?: Record<string, unknown>) => void): Meter {
  const day = () => todayIn(timeZone).date;
  return {
    async record(route, model, tokens) {
      const usd = estimateUsd(model, tokens);
      try {
        await repo.addUsage(uid, day(), route, model, tokens, usd);
      } catch (err) {
        log?.("usage record failed", { severity: "WARNING", detail: err instanceof Error ? err.message : String(err) });
      }
      log?.("ai usage", { route, model, ...tokens, usd: Number(usd.toFixed(5)) });
    },
    async check() {
      const u = await repo.getUsage(uid, day()).catch(() => undefined);
      if (u && u.total_usd >= limitUsd) {
        throw new DailyLimitError(`Today's AI budget ($${limitUsd.toFixed(2)}) is used up, so I'm paused until tomorrow. You can raise DAILY_AI_LIMIT_USD on the server.`);
      }
    },
    async today() {
      return { ...(await repo.getUsage(uid, day())), limit_usd: limitUsd };
    },
  };
}
