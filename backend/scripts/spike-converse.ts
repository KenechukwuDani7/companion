// Spike: GLM 4.7 Flash through Bedrock Converse with a tool, using AWS (SigV4) credentials.
// Run: eval "$(aws configure export-credentials --format env)"; npx tsx scripts/spike-converse.ts
import { BedrockRuntimeClient, ConverseCommand, type Message } from "@aws-sdk/client-bedrock-runtime";

const client = new BedrockRuntimeClient({ region: "us-east-1" });
const modelId = process.argv[2] ?? "zai.glm-4.7-flash";

const toolConfig = {
  tools: [{
    toolSpec: {
      name: "get_meals",
      description: "Meals logged on a date, with kcal and the day total.",
      inputSchema: { json: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD" } }, required: ["date"] } },
    },
  }],
};

const messages: Message[] = [{ role: "user", content: [{ text: "How many calories did I eat on 10 November 2026?" }] }];
const system = [{ text: "You are the assistant in the user's fitness app. Use tools to read data. Keep replies short." }];

const t0 = performance.now();
for (let step = 0; step < 4; step++) {
  const r = await client.send(new ConverseCommand({ modelId, messages, system, toolConfig, inferenceConfig: { maxTokens: 1024 } }));
  const out = r.output?.message;
  if (!out) throw new Error("no output message");
  messages.push(out);
  const uses = (out.content ?? []).filter((c) => c.toolUse);
  console.log(`step ${step}: stop=${r.stopReason} ${Math.round(performance.now() - t0)}ms usage=${JSON.stringify(r.usage)}`);
  if (r.stopReason !== "tool_use" || uses.length === 0) {
    console.log("final:", (out.content ?? []).map((c) => c.text ?? "").join("").trim());
    break;
  }
  for (const u of uses) {
    console.log("tool call:", u.toolUse!.name, JSON.stringify(u.toolUse!.input));
    messages.push({ role: "user", content: [{ toolResult: { toolUseId: u.toolUse!.toolUseId!, content: [{ json: { date: "2026-11-10", total_kcal: 2041 } }] } }] });
  }
}
