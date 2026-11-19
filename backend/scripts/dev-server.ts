// Local dev server: real Bedrock (your local AWS credentials), in-memory sample data, auth bypassed.
// Run: eval "$(aws configure export-credentials --format env)"; npx tsx scripts/dev-server.ts
// Never deploy this file; src/index.ts is the production entry point.
import { chatClient } from "../src/aws.js";
import { buildServer } from "../src/server.js";
import { seededRepo, UID } from "../src/test/fixtures.js";
import { MemoryRepo } from "../src/data/memoryRepo.js";
import { createSonicClient } from "../src/voice/sonic.js";
import { mealAnalyzer } from "../src/meals/photo.js";

if (process.env.K_SERVICE) throw new Error("dev-server must not run on Cloud Run");

const region = process.env.AWS_REGION ?? "us-east-1";
const repo = process.env.EMPTY_REPO ? new MemoryRepo() : seededRepo();
const server = buildServer({
  verify: async () => UID,
  repo,
  chatClient: chatClient(region, undefined),
  sonicClient: createSonicClient(region),
  chatModelId: process.env.CHAT_MODEL_ID ?? "us.moonshotai.kimi-k3.1",
  sonicModelId: "amazon.nova-2-sonic-v1:0",
  voiceId: "matthew",
  timeZone: "Africa/Lagos",
  log: (m, x) => console.log(JSON.stringify({ message: m, ...x })),
  // Meal photos: Gemma with NVIDIA_API_KEY set, else the Bedrock fallback; FAKE_MEAL=1 for a fixed answer.
  analyzeMeal: process.env.FAKE_MEAL
    ? async () => ({
        items: [
          { name: "fufu", portion: "1 wrap", grams: 250, kcal: 330, basis: "estimate" as const },
          { name: "egusi soup with spinach and beef", portion: "1 bowl", grams: 300, kcal: 520, basis: "estimate" as const },
        ],
        total_kcal: 850, from_table: 0, model: "gemma" as const,
      })
    : mealAnalyzer({ nvidiaKey: process.env.NVIDIA_API_KEY, bedrock: chatClient(region, undefined) }),
});
const port = Number(process.env.PORT ?? 8787);
server.listen(port, () => console.log(`dev server on http://127.0.0.1:${port} (memory repo, auth bypassed)`));
