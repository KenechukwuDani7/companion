/** The chat model as the inbox classifier, for emails rules can't place. */
import { ConverseCommand, type BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import type { Judge } from "./sync.js";

/** Kimi rejects the temperature field ("This model doesn't support the temperature field"). */
const NO_TEMPERATURE = /moonshotai/;

export function bedrockJudge(client: Pick<BedrockRuntimeClient, "send">, modelId: string): Judge {
  return async (prompt) => {
    const r = await client.send(new ConverseCommand({
      modelId, messages: [{ role: "user", content: [{ text: prompt }] }],
      inferenceConfig: NO_TEMPERATURE.test(modelId) ? { maxTokens: 300 } : { maxTokens: 300, temperature: 0 },
    }));
    return (r.output?.message?.content ?? []).map((c) => c.text ?? "").join("");
  };
}
