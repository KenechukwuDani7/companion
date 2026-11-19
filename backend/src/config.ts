import { z } from "zod";

const Env = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  AWS_REGION: z.string().default("us-east-1"),
  CHAT_MODEL_ID: z.string().default("us.moonshotai.kimi-k3.1"),
  SONIC_MODEL_ID: z.string().default("amazon.nova-2-sonic-v1:0"),
  SONIC_VOICE_ID: z.string().default("matthew"),
  /** Firebase Auth UID of the only user allowed to call the API. */
  OWNER_UID: z.string().min(1).optional(),
  TIMEZONE: z.string().default("Africa/Lagos"),
  /** NVIDIA API key for Gemma meal-photo estimates (Secret Manager on Cloud Run). Without it, meal photos ask the user instead. */
  NVIDIA_API_KEY: z.string().min(1).optional(),
  MEAL_MODEL_ID: z.string().default("google/gemma-4-31b-it"),
  /** Exa key for Ichaka's web search (Secret Manager on Cloud Run). Without it, web questions get "can't look that up". */
  EXA_API_KEY: z.string().min(1).optional(),
  /** Estimated AI spend allowed per day (USD, before credits). New assistant requests stop for the day once reached. */
  DAILY_AI_LIMIT_USD: z.coerce.number().positive().default(5),
  /** Read-only Jobber feed (the owner's matched jobs and contacts) on the Jobber Worker. */
  JOBBER_URL: z.string().url().optional(),
  JOBBER_TOKEN: z.string().min(20).optional(),
  /**
   * Local development only: treat every request as this UID without checking a token.
   * Ignored on Cloud Run (K_SERVICE is set there).
   */
  DEV_AUTH_BYPASS_UID: z.string().min(1).optional(),
  K_SERVICE: z.string().optional(),
});

export type Config = z.infer<typeof Env> & { onCloudRun: boolean; devBypassUid: string | undefined };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.parse(env);
  const onCloudRun = Boolean(parsed.K_SERVICE);
  if (onCloudRun && !parsed.OWNER_UID) throw new Error("OWNER_UID must be set on Cloud Run");
  return { ...parsed, onCloudRun, devBypassUid: onCloudRun ? undefined : parsed.DEV_AUTH_BYPASS_UID };
}
