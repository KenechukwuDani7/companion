// Acts like the phone: streams a WAV file as microphone audio over /v1/voice, prints events,
// saves the spoken reply. Usage: npx tsx scripts/voice-client.ts <file.wav> [ws://127.0.0.1:8787/v1/voice]
import { readFileSync, writeFileSync } from "node:fs";
import { WebSocket } from "ws";

const [wavPath, url = "ws://127.0.0.1:8787/v1/voice"] = process.argv.slice(2);
if (!wavPath) throw new Error("usage: voice-client.ts <file.wav> [url]");

function readWav(path: string): { rate: number; pcm: Int16Array } {
  const b = readFileSync(path);
  const rate = b.readUInt32LE(24);
  const dataAt = b.indexOf("data") + 8;
  const pcm = new Int16Array(b.buffer.slice(b.byteOffset + dataAt, b.byteOffset + b.length));
  return { rate, pcm };
}

function resample(pcm: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return pcm;
  const out = new Int16Array(Math.floor((pcm.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const x = (i * from) / to;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, pcm.length - 1);
    out[i] = Math.round(pcm[i0]! + (pcm[i1]! - pcm[i0]!) * (x - i0));
  }
  return out;
}

const { rate, pcm } = readWav(wavPath);
const mic = Buffer.from(resample(pcm, rate, 16000).buffer);
const reply: Buffer[] = [];
let tSpeechEnd = 0;
let tFirstReplyAudio = 0;

const ws = new WebSocket(url);
ws.on("open", () => ws.send(JSON.stringify({ type: "start", token: "dev" })));
ws.on("message", async (data, isBinary) => {
  if (isBinary) {
    if (tSpeechEnd && !tFirstReplyAudio) tFirstReplyAudio = performance.now();
    reply.push(Buffer.from(data as Buffer));
    return;
  }
  const m = JSON.parse(data.toString());
  if (m.type === "transcript") console.log(`  ${m.role}${m.final ? "" : " (partial)"}: ${m.text}`);
  else if (m.type === "proposal") console.log(`  APPLY CARD: ${m.proposal.summary}  [${m.proposal.tool}]`);
  else console.log("  ", JSON.stringify(m));
  if (m.type === "ready") {
    const chunk = 3200; // 100 ms
    for (let i = 0; i < mic.length; i += chunk) {
      ws.send(mic.subarray(i, i + chunk), { binary: true });
      await new Promise((r) => setTimeout(r, 100));
    }
    tSpeechEnd = performance.now(); // button released; server fills silence from here
  }
  if (m.type === "turn_end" && tFirstReplyAudio) { clearTimeout((globalThis as any).__stop); (globalThis as any).__stop = setTimeout(() => ws.send(JSON.stringify({ type: "stop" })), 5000); }
});
ws.on("close", () => {
  const out = Buffer.concat(reply);
  console.log(`first reply audio ${((tFirstReplyAudio - tSpeechEnd) / 1000).toFixed(2)} s after speech ended; reply ${(out.length / 48000).toFixed(1)} s`);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + out.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22); h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(out.length, 40);
  writeFileSync("/tmp/voice-client-reply.wav", Buffer.concat([h, out]));
});
