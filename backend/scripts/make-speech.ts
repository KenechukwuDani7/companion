// Makes a test "user speech" WAV by having Sonic read a line aloud.
// Run: eval "$(aws configure export-credentials --format env)"; npx tsx scripts/make-speech.ts "<text>" scripts/fixtures/out.wav
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createSonicClient, INPUT_SAMPLE_RATE, OUTPUT_SAMPLE_RATE, SonicSession } from "../src/voice/sonic.js";

const [text, out] = process.argv.slice(2);
if (!text || !out) throw new Error('usage: make-speech.ts "<text>" <out.wav>');
const audio: Buffer[] = [];
let turnEnded = false;
const session = new SonicSession({
  client: createSonicClient("us-east-1"),
  systemPrompt: "You are a text-to-speech reader. Read the user's message aloud exactly as written. Say nothing else.",
  tools: [],
  runTool: async () => ({}),
  onEvent: (e) => { if (e.type === "audio") audio.push(e.pcm); if (e.type === "turn_end" && audio.length) turnEnded = true; },
});
await session.start();
const mic = setInterval(() => session.sendAudio(Buffer.alloc((INPUT_SAMPLE_RATE / 10) * 2)), 100);
await new Promise((r) => setTimeout(r, 400));
session.sendText(text);
for (let i = 0; i < 200 && !turnEnded; i++) await new Promise((r) => setTimeout(r, 100));
clearInterval(mic);
await session.close();
const pcm = Buffer.concat(audio);
const h = Buffer.alloc(44);
h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
h.writeUInt16LE(1, 22); h.writeUInt32LE(OUTPUT_SAMPLE_RATE, 24); h.writeUInt32LE(OUTPUT_SAMPLE_RATE * 2, 28); h.writeUInt16LE(2, 32);
h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.concat([h, pcm]));
console.log(`wrote ${out}: ${(pcm.length / 2 / OUTPUT_SAMPLE_RATE).toFixed(1)} s`);
