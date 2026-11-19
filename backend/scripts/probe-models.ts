// Which Bedrock chat models can this account call through Converse with tools?
// Run: eval "$(aws configure export-credentials --format env)"; npx tsx scripts/probe-models.ts
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

const client = new BedrockRuntimeClient({ region: "us-east-1", maxAttempts: 1 });
const models = process.argv.slice(2).length ? process.argv.slice(2) : [
  "zai.glm-4.7-flash", "zai.glm-4.7", "zai.glm-5", "us.zai.glm-5.3",
  "deepseek.v3.2", "minimax.minimax-m2.5", "moonshotai.kimi-k2.5", "us.moonshotai.kimi-k3.1",
  "qwen.qwen3-next-80b-a3b", "openai.gpt-oss-120b-1:0", "us.amazon.nova-2-lite-v1:0",
  "us.anthropic.claude-haiku-4-5-20251001-v1:0", "us.anthropic.claude-haiku-5-5",
  "us.openai.gpt-5.6-luna", "us.openai.gpt-6-luna", "us.xai.grok-4.7",
];
const toolConfig = { tools: [{ toolSpec: { name: "get_goals", description: "List the user's goals.", inputSchema: { json: { type: "object", properties: {} } } } }] };

await Promise.all(models.map(async (modelId) => {
  const t0 = performance.now();
  try {
    const r = await client.send(new ConverseCommand({
      modelId, toolConfig, inferenceConfig: { maxTokens: 300 },
      messages: [{ role: "user", content: [{ text: "What are my goals?" }] }],
    }));
    const used = (r.output?.message?.content ?? []).some((c) => c.toolUse);
    console.log(`OK    ${modelId.padEnd(46)} ${Math.round(performance.now() - t0)} ms  stop=${r.stopReason} toolUse=${used}`);
  } catch (e: any) {
    console.log(`FAIL  ${modelId.padEnd(46)} ${e.name}: ${String(e.message).slice(0, 110)}`);
  }
}));
