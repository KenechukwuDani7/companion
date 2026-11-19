// Spike: Sonic voice session in TypeScript, typed question that needs a tool, spoken answer.
// Run: eval "$(aws configure export-credentials --format env)"; npx tsx scripts/spike-sonic.ts
import { writeFileSync } from "node:fs";
import { createSonicClient, SonicSession, INPUT_SAMPLE_RATE, OUTPUT_SAMPLE_RATE } from "../src/voice/sonic.js";

const client = createSonicClient("us-east-1");
const audio: Buffer[] = [];
let tStart = 0;
let tFirstAudio = 0;

const session = new SonicSession({
  client,
  systemPrompt:
    "You are the voice assistant in the user's personal fitness app. Today is Sunday 2026-11-15. " +
    "Use tools to read the user's data. Reply in one or two short sentences.",
  tools: [{
    name: "get_meals",
    description: "Meals logged on a date, with kcal and the day total.",
    inputSchema: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD" } }, required: ["date"] },
  }],
  runTool: async (name, input) => {
    console.log(`  tool ${name}(${JSON.stringify(input)})`);
    return { date: "2026-11-10", meals: [{ slot: "lunch", food: "jollof rice with chicken", kcal: 689 }], total_kcal: 2041 };
  },
  onEvent: (e) => {
    if (e.type === "audio") { if (!tFirstAudio) tFirstAudio = performance.now(); audio.push(e.pcm); }
    else if (e.type === "transcript" && (e.stage === "FINAL" || e.role === "USER")) console.log(`  ${e.role}: ${e.text}`);
    else if (e.type !== "usage") console.log("  event:", e.type, e.type === "error" ? e.message : "");
  },
});

const silence = Buffer.alloc((INPUT_SAMPLE_RATE / 10) * 2); // 100 ms
await session.start();
const mic = setInterval(() => session.sendAudio(silence), 100); // keep the mic open like a phone would
await new Promise((r) => setTimeout(r, 500));
tStart = performance.now();
session.sendText("How many calories did I eat on 10 November?");

await new Promise((r) => setTimeout(r, 20_000));
clearInterval(mic);
await session.close();

const pcm = Buffer.concat(audio);
console.log(`first audio after question: ${tFirstAudio ? ((tFirstAudio - tStart) / 1000).toFixed(2) : "none"} s, reply audio ${(pcm.length / 2 / OUTPUT_SAMPLE_RATE).toFixed(1)} s`);
const header = Buffer.alloc(44);
header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVEfmt ", 8);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(OUTPUT_SAMPLE_RATE, 24);
header.writeUInt32LE(OUTPUT_SAMPLE_RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
writeFileSync("/tmp/spike-sonic-reply.wav", Buffer.concat([header, pcm]));
